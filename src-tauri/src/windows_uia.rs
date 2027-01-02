use crate::explanation::{classify_query_type, is_context_sensitive_word, lookup_text, QueryType};
use std::borrow::Cow;
use std::ffi::c_void;
use std::thread;
use std::time::Duration;
use windows::Win32::Foundation::{POINT, RPC_E_CHANGED_MODE};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED, SAFEARRAY,
};
use windows::Win32::System::Ole::{
    SafeArrayDestroy, SafeArrayGetDim, SafeArrayGetElement, SafeArrayGetLBound, SafeArrayGetUBound,
};
use windows::Win32::UI::Accessibility::{
    CUIAutomation8, IUIAutomation, IUIAutomationElement, IUIAutomationTextPattern,
    IUIAutomationTextPattern2, IUIAutomationTextRange, IUIAutomationTreeWalker,
    TextPatternRangeEndpoint_End, TextPatternRangeEndpoint_Start, TextUnit_Character,
    TextUnit_Document, TextUnit_Paragraph, UIA_TextPattern2Id, UIA_TextPatternId,
};
use windows::Win32::UI::WindowsAndMessaging::{GetCursorPos, GetForegroundWindow};

const MAX_SELECTED_TEXT_CHARS: i32 = crate::explanation::MAX_QUERY_TEXT_LEN as i32 + 1;
const MAX_CONTEXT_TEXT_CHARS: i32 = 4096;
const MAX_ANCESTOR_DEPTH: usize = 16;
const MAX_RAW_VIEW_ELEMENTS: usize = 512;
const MAX_RAW_VIEW_DEPTH: usize = 16;
const UIA_CAPTURE_RETRY_DELAYS_MS: [u64; 2] = [30, 65];

#[derive(Clone, Debug)]
pub struct ScreenRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Default)]
pub struct WindowsUiaCapture {
    pub hwnd: usize,
    pub editor: Option<Editor>,
    pub selected_text: Option<String>,
    pub context_text: Option<String>,
    pub minimal_context: Option<String>,
    pub anchor_rect: Option<ScreenRect>,
    pub(crate) had_range: bool,
}

enum TextPatternProvider {
    TextPattern2(IUIAutomationTextPattern2),
    TextPattern(IUIAutomationTextPattern),
}

impl TextPatternProvider {
    unsafe fn selection(
        &self,
    ) -> windows::core::Result<windows::Win32::UI::Accessibility::IUIAutomationTextRangeArray> {
        match self {
            Self::TextPattern2(pattern) => unsafe { pattern.GetSelection() },
            Self::TextPattern(pattern) => unsafe { pattern.GetSelection() },
        }
    }
}

struct ComApartment {
    should_uninitialize: bool,
}

impl ComApartment {
    unsafe fn initialize() -> Result<Self, String> {
        let result = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        if result.is_err() && result != RPC_E_CHANGED_MODE {
            return Err(format!("COM 初始化失败：{result:?}"));
        }

        Ok(Self {
            should_uninitialize: result.is_ok(),
        })
    }
}

impl Drop for ComApartment {
    fn drop(&mut self) {
        if self.should_uninitialize {
            unsafe { CoUninitialize() };
        }
    }
}

struct OwnedSafeArray(*mut SAFEARRAY);

impl Drop for OwnedSafeArray {
    fn drop(&mut self) {
        if !self.0.is_null() {
            let _ = unsafe { SafeArrayDestroy(self.0) };
        }
    }
}

// Retry only missing selections. Some providers never expose a bounding box.
// The caller checks both the foreground HWND and the shortcut generation.
pub fn capture_foreground_with_retry(
    hwnd: usize,
    current: &dyn Fn() -> bool,
) -> Option<WindowsUiaCapture> {
    retry_selection(hwnd, current, thread::sleep, || {
        let mut capture = WindowsUiaCapture::default();
        let _ = unsafe { capture_foreground_inner(&mut capture, current) };
        capture
    })
}

fn retry_selection(
    hwnd: usize,
    current: &dyn Fn() -> bool,
    mut pause: impl FnMut(Duration),
    mut read: impl FnMut() -> WindowsUiaCapture,
) -> Option<WindowsUiaCapture> {
    let mut delays = UIA_CAPTURE_RETRY_DELAYS_MS.into_iter();
    while current() {
        let capture = read();
        if capture.hwnd != hwnd || !current() {
            return None;
        }
        if capture.selected_text.is_some() {
            return Some(capture);
        }
        let Some(delay) = delays.next() else {
            return Some(capture);
        };
        pause(Duration::from_millis(delay));
    }
    None
}

unsafe fn capture_foreground_inner(
    capture: &mut WindowsUiaCapture,
    current: &dyn Fn() -> bool,
) -> Result<(), String> {
    let foreground_window = unsafe { GetForegroundWindow() };
    if foreground_window.0.is_null() {
        return Err("没有可用的前台窗口。".to_string());
    }

    capture.hwnd = foreground_window.0 as usize;
    let _com = unsafe { ComApartment::initialize()? };
    let automation: IUIAutomation = unsafe {
        CoCreateInstance(
            &CUIAutomation8,
            None::<&windows::core::IUnknown>,
            CLSCTX_INPROC_SERVER,
        )
    }
    .map_err(|error| format!("创建 UI Automation 客户端失败：{error}"))?;
    let focused_element = unsafe { automation.GetFocusedElement() }
        .or_else(|_| unsafe { automation.ElementFromHandle(foreground_window) })
        .map_err(|error| format!("无法取得前台焦点元素：{error}"))?;

    if unsafe { focused_element.CurrentIsPassword() }.is_ok_and(|flag| flag.as_bool()) {
        return Ok(());
    }
    // The common case needs neither ancestor walks nor a scan of the whole document.
    if !current() || unsafe { try_candidates(std::slice::from_ref(&focused_element), capture) } {
        return Ok(());
    }
    capture.editor = editor_identity(&focused_element, capture.hwnd);
    let mut candidates = vec![focused_element];
    let root = unsafe { automation.ElementFromHandle(foreground_window) }.ok();
    if let Some(root) = &root {
        push_unique_candidate(&automation, &mut candidates, root.clone());
    }
    let mut cursor = POINT::default();
    use windows::Win32::UI::WindowsAndMessaging::{GetAncestor, WindowFromPoint, GA_ROOT};
    if unsafe { GetCursorPos(&mut cursor) }.is_ok()
        && unsafe { GetAncestor(WindowFromPoint(cursor), GA_ROOT) } == foreground_window
    {
        if let Ok(element) = unsafe { automation.ElementFromPoint(cursor) } {
            push_unique_candidate(&automation, &mut candidates, element);
        }
    }
    if !current() || unsafe { try_candidates(&candidates[1..], capture) } {
        return Ok(());
    }
    if let Ok(walker) = unsafe { automation.RawViewWalker() } {
        let start = candidates.len();
        for element in candidates.clone() {
            if !current() {
                return Ok(());
            }
            unsafe { collect_ancestors(&automation, &walker, &mut candidates, element) };
        }
        if unsafe { try_candidates(&candidates[start..], capture) } || capture.had_range {
            return Ok(());
        }
        if let Some(root) = root {
            // A raw tree is already a traversal, not a candidate set. Check each element
            // as we encounter it and stop at the first selection, with one shared budget.
            let mut remaining = MAX_RAW_VIEW_ELEMENTS.saturating_sub(candidates.len());
            unsafe {
                search_subtree(&walker, root, capture, 0, &mut remaining, current);
            }
        }
    }
    Ok(())
}

// Keep an identity, not the contents of an unselected input. Only native edits
// which can be located again without shifting the user's focus are eligible.
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct Editor {
    hwnd: usize,
    process: i32,
    root: usize,
}

fn editor_identity(element: &IUIAutomationElement, root: usize) -> Option<Editor> {
    use windows::Win32::UI::{
        Accessibility::UIA_EditControlTypeId,
        WindowsAndMessaging::{GetAncestor, GA_ROOT},
    };
    unsafe {
        if element.CurrentControlType().ok()? != UIA_EditControlTypeId
            || element.CurrentIsPassword().ok()?.as_bool()
        {
            return None;
        }
        let hwnd = element.CurrentNativeWindowHandle().ok()?;
        let process = element.CurrentProcessId().ok()?;
        if hwnd.is_invalid()
            || process as u32 == std::process::id()
            || GetAncestor(hwnd, GA_ROOT).0 as usize != root
        {
            return None;
        }
        Some(Editor {
            hwnd: hwnd.0 as usize,
            process,
            root,
        })
    }
}

pub fn read_editor(target: Editor) -> Option<String> {
    use windows::Win32::{
        Foundation::HWND,
        UI::Accessibility::{IUIAutomationValuePattern, UIA_ValuePatternId},
    };
    unsafe {
        let _com = ComApartment::initialize().ok()?;
        let automation: IUIAutomation = CoCreateInstance(
            &CUIAutomation8,
            None::<&windows::core::IUnknown>,
            CLSCTX_INPROC_SERVER,
        )
        .ok()?;
        let element = automation
            .ElementFromHandle(HWND(target.hwnd as *mut c_void))
            .ok()?;
        if editor_identity(&element, target.root)? != target {
            return None;
        }
        let value = element
            .GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
            .ok()?;
        if value.CurrentIsReadOnly().ok()?.as_bool() {
            return None;
        }
        let text = value.CurrentValue().ok()?.to_string();
        (!text.trim().is_empty() && text.chars().count() <= crate::explanation::MAX_QUERY_TEXT_LEN)
            .then_some(text)
    }
}

unsafe fn try_candidates(
    candidates: &[IUIAutomationElement],
    capture: &mut WindowsUiaCapture,
) -> bool {
    candidates.iter().any(|element| {
        text_pattern_from_element(element).is_some_and(|pattern| {
            unsafe { try_capture_selection(&pattern, capture) }.unwrap_or(false)
        })
    })
}

unsafe fn collect_ancestors(
    automation: &IUIAutomation,
    walker: &IUIAutomationTreeWalker,
    candidates: &mut Vec<IUIAutomationElement>,
    mut element: IUIAutomationElement,
) {
    for _ in 1..=MAX_ANCESTOR_DEPTH {
        let Ok(parent) = (unsafe { walker.GetParentElement(&element) }) else {
            break;
        };
        push_unique_candidate(automation, candidates, parent.clone());
        element = parent;
    }
}

unsafe fn search_subtree(
    walker: &IUIAutomationTreeWalker,
    parent: IUIAutomationElement,
    capture: &mut WindowsUiaCapture,
    depth: usize,
    remaining: &mut usize,
    current: &dyn Fn() -> bool,
) -> bool {
    if depth >= MAX_RAW_VIEW_DEPTH || *remaining == 0 || !current() {
        return false;
    }
    let Ok(mut child) = (unsafe { walker.GetFirstChildElement(&parent) }) else {
        return false;
    };
    while *remaining > 0 && current() {
        *remaining -= 1;
        if !unsafe { child.CurrentIsPassword() }.is_ok_and(|flag| flag.as_bool())
            && (unsafe { try_candidates(std::slice::from_ref(&child), capture) }
                || unsafe {
                    search_subtree(
                        walker,
                        child.clone(),
                        capture,
                        depth + 1,
                        remaining,
                        current,
                    )
                })
        {
            return true;
        }
        let Ok(sibling) = (unsafe { walker.GetNextSiblingElement(&child) }) else {
            break;
        };
        child = sibling;
    }
    false
}

fn push_unique_candidate(
    automation: &IUIAutomation,
    candidates: &mut Vec<IUIAutomationElement>,
    element: IUIAutomationElement,
) {
    let duplicate = candidates.iter().any(|candidate| {
        unsafe { automation.CompareElements(candidate, &element) }
            .map(|same| same.as_bool())
            .unwrap_or(false)
    });
    if !duplicate {
        candidates.push(element);
    }
}

fn text_pattern_from_element(element: &IUIAutomationElement) -> Option<TextPatternProvider> {
    unsafe {
        element
            .GetCurrentPatternAs::<IUIAutomationTextPattern2>(UIA_TextPattern2Id)
            .map(TextPatternProvider::TextPattern2)
            .or_else(|_| {
                element
                    .GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId)
                    .map(TextPatternProvider::TextPattern)
            })
            .ok()
    }
}

unsafe fn try_capture_selection(
    pattern: &TextPatternProvider,
    capture: &mut WindowsUiaCapture,
) -> Result<bool, String> {
    let selection = unsafe { pattern.selection() }.map_err(crate::tauri_err)?;
    let selection_count = unsafe { selection.Length() }.map_err(crate::tauri_err)?;
    capture.had_range |= selection_count > 0;
    if selection_count <= 0 {
        return Ok(false);
    }

    let mut selected = String::new();
    let mut rectangles = Vec::new();
    let mut context_text = None;
    let mut minimal_context = None;
    for index in 0..selection_count {
        let range = unsafe { selection.GetElement(index) }
            .map_err(|error| format!("读取第 {index} 个 UIA 选区失败：{error}"))?;
        let raw = raw_text_from_range(&range, MAX_SELECTED_TEXT_CHARS)?;
        let selected_text = raw.trim_matches(ignore_boundary);
        if !selected_text.is_empty() {
            if context_text.is_none() {
                if let Ok(context) = context_from_range(&range, &raw, selection_count == 1) {
                    context_text = context.context_text;
                    minimal_context = context.minimal_context;
                }
            }
            rectangles.extend(text_rectangles(&range, &raw, selected_text));
            if !selected.is_empty() {
                selected.push('\n');
            }
            selected.push_str(selected_text);
        }
    }

    if selected.is_empty() {
        return Ok(false);
    }

    capture.selected_text = Some(selected);
    capture.context_text = context_text;
    capture.minimal_context = minimal_context;
    capture.anchor_rect = union_rectangles(&rectangles);

    Ok(true)
}

fn text_from_range(range: &IUIAutomationTextRange, max_chars: i32) -> Result<String, String> {
    unsafe { range.GetText(max_chars) }
        .map(|value| normalize_text(&value.to_string()))
        .map_err(|error| format!("读取 UIA 文本失败：{error}"))
}

#[derive(Default)]
struct CapturedContext {
    context_text: Option<String>,
    minimal_context: Option<String>,
}

fn context_from_range(
    range: &IUIAutomationTextRange,
    selected: &str,
    has_single_selection: bool,
) -> Result<CapturedContext, String> {
    let query = clean_model_context(selected);
    // 单个完整段落不会使用上下文，省去跨进程克隆、扩展和读取三个 UIA 范围。
    // 多选时这里只看到了其中一段，仍沿用原有的上下文提取流程。
    let use_document_context = match classify_query_type(&query) {
        Ok(QueryType::Paragraph) if has_single_selection => return Ok(CapturedContext::default()),
        Ok(QueryType::Word) => is_context_sensitive_word(&query),
        _ => false,
    };
    let context_range =
        unsafe { range.Clone() }.map_err(|error| format!("复制 UIA 选区失败：{error}"))?;
    if use_document_context {
        if unsafe { context_range.ExpandToEnclosingUnit(TextUnit_Document) }.is_err() {
            unsafe { context_range.ExpandToEnclosingUnit(TextUnit_Paragraph) }
                .map_err(|error| format!("扩展 UIA Document/Paragraph 上下文失败：{error}"))?;
        }
    } else {
        unsafe { context_range.ExpandToEnclosingUnit(TextUnit_Paragraph) }
            .map_err(|error| format!("扩展 UIA Paragraph 上下文失败：{error}"))?;
    }
    let context = text_from_range(&context_range, MAX_CONTEXT_TEXT_CHARS)?;
    if context.is_empty() {
        return Ok(CapturedContext::default());
    }

    let before = prefix_text_from_ranges(&context_range, range).ok();
    let after = suffix_text_from_ranges(&context_range, range).ok();
    let minimal_context = match (before.as_deref(), after.as_deref()) {
        (Some(before), Some(after)) => {
            derive_minimal_context(selected, &context, before, after, has_single_selection)
        }
        _ => fallback_minimal_context(&context, Some(selected)),
    };

    Ok(CapturedContext {
        context_text: Some(context),
        minimal_context,
    })
}

fn raw_text_from_range(range: &IUIAutomationTextRange, max_chars: i32) -> Result<String, String> {
    unsafe { range.GetText(max_chars) }
        .map(|value| value.to_string().replace("\r\n", "\n").replace('\r', "\n"))
        .map_err(|error| format!("读取 UIA 文本失败：{error}"))
}

fn prefix_text_from_ranges(
    context_range: &IUIAutomationTextRange,
    selection_range: &IUIAutomationTextRange,
) -> Result<String, String> {
    let prefix = unsafe { context_range.Clone() }
        .map_err(|error| format!("复制 UIA Paragraph 前缀失败：{error}"))?;
    unsafe {
        prefix.MoveEndpointByRange(
            TextPatternRangeEndpoint_End,
            selection_range,
            TextPatternRangeEndpoint_Start,
        )
    }
    .map_err(|error| format!("定位 UIA 选区前边界失败：{error}"))?;
    raw_text_from_range(&prefix, MAX_CONTEXT_TEXT_CHARS)
}

fn suffix_text_from_ranges(
    context_range: &IUIAutomationTextRange,
    selection_range: &IUIAutomationTextRange,
) -> Result<String, String> {
    let suffix = unsafe { context_range.Clone() }
        .map_err(|error| format!("复制 UIA Paragraph 后缀失败：{error}"))?;
    unsafe {
        suffix.MoveEndpointByRange(
            TextPatternRangeEndpoint_Start,
            selection_range,
            TextPatternRangeEndpoint_End,
        )
    }
    .map_err(|error| format!("定位 UIA 选区后边界失败：{error}"))?;
    raw_text_from_range(&suffix, MAX_CONTEXT_TEXT_CHARS)
}

fn derive_minimal_context(
    selected_text: &str,
    paragraph_text: &str,
    prefix_text: &str,
    suffix_text: &str,
    has_single_selection: bool,
) -> Option<String> {
    // Windows 双击选词经常把词尾空格一起选中。查询时去掉两端空白，
    // 拼回原句时要保留它们，否则相邻的两个词会合并成一个查词目标。
    let selection = normalize_model_context_fragment(selected_text);
    let selected = selection.trim();
    let paragraph = clean_model_context(paragraph_text);
    if paragraph.is_empty() {
        return None;
    }
    let Ok(query_type) = classify_query_type(selected) else {
        return Some(paragraph);
    };
    let exact_position = has_single_selection
        && !selected.is_empty()
        && clean_model_context(&format!("{prefix_text}{selected_text}{suffix_text}")) == paragraph;
    let prefix = normalize_model_context_fragment(prefix_text);

    match query_type {
        QueryType::Paragraph => None,
        QueryType::Sentence => {
            if exact_position {
                reliable_previous_sentence(&prefix)
            } else {
                None
            }
        }
        QueryType::Word | QueryType::Phrase => {
            let suffix = normalize_model_context_fragment(suffix_text);
            if query_type == QueryType::Word && is_context_sensitive_word(selected) {
                return Some(bounded_context_window(
                    &paragraph,
                    &selection,
                    &prefix,
                    &suffix,
                    exact_position,
                ));
            }
            if !exact_position {
                return Some(paragraph);
            }
            let Ok(boundaries) = reliable_sentence_boundaries(&prefix) else {
                return Some(paragraph);
            };
            let prefix_part = &prefix[boundaries.last.unwrap_or(0)..];
            // 若选区已经包含句末标点，不再向右取下一句。词内的点（如 node.js）不算句末。
            let lookup = lookup_text(selected);
            let (_, trailing) = selected.split_once(lookup).unwrap_or_default();
            let suffix_part = if trailing.contains(['。', '！', '？', '.', '!', '?']) {
                ""
            } else {
                let Ok(boundaries) = reliable_sentence_boundaries(&suffix) else {
                    return Some(paragraph);
                };
                &suffix[..boundaries.first.unwrap_or(suffix.len())]
            };
            let sentence = clean_model_context(&format!("{prefix_part}{selection}{suffix_part}"));
            if sentence.contains(selected) {
                Some(sentence)
            } else {
                Some(paragraph)
            }
        }
    }
}

fn bounded_context_window(
    paragraph: &str,
    selected: &str,
    prefix: &str,
    suffix: &str,
    exact_position: bool,
) -> String {
    let max_chars = MAX_CONTEXT_TEXT_CHARS as usize;
    let selected_chars = selected.chars().count();
    if selected_chars >= max_chars {
        return selected.chars().take(max_chars).collect();
    }

    let reconstructed = if exact_position {
        None
    } else {
        Some(clean_model_context(&format!("{prefix}{selected}{suffix}")))
    };
    let source = reconstructed.as_deref().unwrap_or(paragraph);
    let total_chars = source.chars().count();
    if total_chars <= max_chars {
        return source.to_string();
    }

    let prefix_without_leading_whitespace = prefix.trim_start();
    let selection_start = (!prefix_without_leading_whitespace.is_empty()
        && source.starts_with(prefix_without_leading_whitespace))
    .then(|| prefix_without_leading_whitespace.chars().count())
    .or_else(|| {
        source
            .find(selected)
            .map(|index| source[..index].chars().count())
    })
    .unwrap_or(0)
    .min(total_chars.saturating_sub(selected_chars));
    let selection_end = selection_start + selected_chars;
    let remaining = max_chars - selected_chars;
    let desired_before = remaining / 2;
    let before = desired_before.min(selection_start);
    let after = (remaining - before).min(total_chars - selection_end);
    let extra_before = (remaining - before - after).min(selection_start - before);
    let before = before + extra_before;
    let extra_after = (remaining - before - after).min(total_chars - selection_end - after);
    let after = after + extra_after;
    let window_start = selection_start - before;
    let window_end = selection_end + after;
    let start_byte = source
        .char_indices()
        .nth(window_start)
        .map(|(index, _)| index)
        .unwrap_or(source.len());
    let end_byte = source
        .char_indices()
        .nth(window_end)
        .map(|(index, _)| index)
        .unwrap_or(source.len());

    source[start_byte..end_byte].to_string()
}

fn fallback_minimal_context(paragraph_text: &str, selected_text: Option<&str>) -> Option<String> {
    let paragraph = clean_model_context(paragraph_text);
    let query_type = selected_text
        .map(clean_model_context)
        .filter(|selected| !selected.is_empty())
        .and_then(|selected| classify_query_type(&selected).ok());
    match query_type {
        Some(QueryType::Sentence | QueryType::Paragraph) => None,
        _ => (!paragraph.is_empty()).then_some(paragraph),
    }
}

fn clean_model_context(text: &str) -> String {
    normalize_model_context_fragment(text).trim().to_string()
}

fn normalize_model_context_fragment(text: &str) -> Cow<'_, str> {
    // 常见的单行原文可以直接借用，纯空白行按下方的规则折叠为空行。
    if !text.contains(['\r', '\n', '\u{200b}', '\u{fffc}']) {
        return Cow::Borrowed(if text.trim().is_empty() { "" } else { text });
    }
    let normalized = text
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .replace(['\u{200b}', '\u{fffc}'], "");
    let mut lines = Vec::new();
    let mut previous_was_blank = false;
    for line in normalized.split('\n') {
        let is_blank = line.trim().is_empty();
        if is_blank {
            if !previous_was_blank {
                lines.push("");
            }
        } else {
            lines.push(line);
        }
        previous_was_blank = is_blank;
    }
    Cow::Owned(lines.join("\n"))
}

fn reliable_previous_sentence(prefix: &str) -> Option<String> {
    let prefix = prefix.trim_end();
    if prefix.is_empty() {
        return None;
    }
    let boundaries = reliable_sentence_boundaries(prefix).ok()?;
    let last = boundaries.last?;
    if last != prefix.len() {
        return None;
    }
    let start = boundaries.previous.unwrap_or(0);
    let sentence = clean_model_context(&prefix[start..last]);
    (!sentence.is_empty()).then_some(sentence)
}

#[derive(Default)]
struct SentenceBoundaries {
    first: Option<usize>,
    previous: Option<usize>,
    last: Option<usize>,
}

// 即使只用第一个边界，也必须检查后续的点号。存在歧义时保留整段。
fn reliable_sentence_boundaries(text: &str) -> Result<SentenceBoundaries, ()> {
    let mut boundaries = SentenceBoundaries::default();
    let mut characters = text.char_indices().peekable();
    while let Some((byte_index, character)) = characters.next() {
        match character {
            '。' | '！' | '？' | '!' | '?' | '\n' => {}
            '.' if !ascii_period_is_reliable(text, byte_index) => return Err(()),
            '.' => {}
            _ => continue,
        }

        let mut end = byte_index + character.len_utf8();
        while let Some((index, closing)) = characters.next_if(|&(_, c)| {
            matches!(
                c,
                '"' | '\'' | '”' | '’' | ')' | ']' | '}' | '》' | '」' | '』'
            )
        }) {
            end = index + closing.len_utf8();
        }
        boundaries.first.get_or_insert(end);
        boundaries.previous = boundaries.last.replace(end);
    }
    Ok(boundaries)
}

fn ascii_period_is_reliable(text: &str, byte_index: usize) -> bool {
    let before = &text[..byte_index];
    let after = &text[byte_index + 1..];
    let previous = before.chars().next_back();
    let next = after.chars().next();
    if previous.is_some_and(|value| value.is_ascii_digit())
        && next.is_some_and(|value| value.is_ascii_digit())
    {
        return false;
    }
    if next.is_some_and(|value| {
        !value.is_whitespace() && !matches!(value, '"' | '\'' | '”' | '’' | ')' | ']' | '}')
    }) {
        return false;
    }
    let letters = before
        .bytes()
        .rev()
        .take(4)
        .take_while(u8::is_ascii_alphabetic)
        .count();
    !(1..=3).contains(&letters)
}

fn ignore_boundary(c: char) -> bool {
    c.is_whitespace() || matches!(c, '\u{200b}' | '\u{fffc}')
}

// 浏览器选到段尾换行时，UIA 可能把下一块网页内容的起点也算进矩形。
// 只移动副本的端点。不同提供程序的字符单位不完全相同，必须回读确认没有丢字。
fn trimmed_range(
    range: &IUIAutomationTextRange,
    raw: &str,
    text: &str,
) -> Option<IUIAutomationTextRange> {
    if raw == text {
        return None;
    }
    let leading = raw.chars().take_while(|&c| ignore_boundary(c)).count() as i32;
    let trailing = raw
        .chars()
        .rev()
        .take_while(|&c| ignore_boundary(c))
        .count() as i32;
    let copy = unsafe { range.Clone() }.ok()?;
    for (endpoint, count) in [
        (TextPatternRangeEndpoint_Start, leading),
        (TextPatternRangeEndpoint_End, -trailing),
    ] {
        if count != 0 {
            unsafe { copy.MoveEndpointByUnit(endpoint, TextUnit_Character, count) }.ok()?;
        }
    }
    (raw_text_from_range(&copy, MAX_SELECTED_TEXT_CHARS).ok()? == text).then_some(copy)
}

fn text_rectangles(range: &IUIAutomationTextRange, raw: &str, text: &str) -> Vec<ScreenRect> {
    let trimmed = trimmed_range(range, raw, text);
    let visible = trimmed.as_ref().unwrap_or(range);
    let mut rects = bounding_rectangles(visible).unwrap_or_default();
    if rects.is_empty() && trimmed.is_some() {
        return bounding_rectangles(range).unwrap_or_default();
    }
    if rects.len() > 1 {
        // 网页还可能返回相邻元素的非空矩形。用真实字符定位首尾行，
        // 中间的行、列和段落都保留，不用行距或光标所在端推断选择方向。
        if let (Some(start), Some(end)) = (
            edge_character(visible, text, false),
            edge_character(visible, text, true),
        ) {
            // 页面在几次跨进程读取中重排时，重新取得整组坐标，不能混用两帧。
            if !rects.iter().any(|r| contains_center(r, &start))
                || !rects.iter().any(|r| contains_center(r, &end))
            {
                rects = bounding_rectangles(visible).unwrap_or(rects);
            }
            retain_text_rows(&mut rects, &start, &end);
        }
    }
    rects
}

fn edge_character(range: &IUIAutomationTextRange, text: &str, last: bool) -> Option<ScreenRect> {
    let (moving, fixed, step) = if last {
        (
            TextPatternRangeEndpoint_Start,
            TextPatternRangeEndpoint_End,
            -1,
        )
    } else {
        (
            TextPatternRangeEndpoint_End,
            TextPatternRangeEndpoint_Start,
            1,
        )
    };
    let glyph = unsafe { range.Clone() }.ok()?;
    unsafe {
        glyph.MoveEndpointByRange(moving, range, fixed).ok()?;
        glyph
            .MoveEndpointByUnit(moving, TextUnit_Character, step)
            .ok()?;
    }
    let value = raw_text_from_range(&glyph, 16).ok()?;
    let matches = if last {
        text.ends_with(&value)
    } else {
        text.starts_with(&value)
    };
    if value.is_empty() || !matches {
        return None;
    }
    let parts = bounding_rectangles(&glyph).ok()?;
    if last {
        parts.first().cloned()
    } else {
        parts.last().cloned()
    }
}

fn contains_center(r: &ScreenRect, glyph: &ScreenRect) -> bool {
    let x = glyph.x + glyph.width / 2.;
    let y = glyph.y + glyph.height / 2.;
    (r.x..=r.x + r.width).contains(&x) && (r.y..=r.y + r.height).contains(&y)
}

fn retain_text_rows(rects: &mut Vec<ScreenRect>, start: &ScreenRect, end: &ScreenRect) {
    let first = rects.iter().position(|r| contains_center(r, start));
    let last = rects.iter().rposition(|r| contains_center(r, end));
    if let (Some(first), Some(last)) = (first, last) {
        if first <= last {
            rects.truncate(last + 1);
            rects.drain(..first);
        }
    }
}

fn bounding_rectangles(range: &IUIAutomationTextRange) -> Result<Vec<ScreenRect>, String> {
    let safe_array = OwnedSafeArray(
        unsafe { range.GetBoundingRectangles() }
            .map_err(|error| format!("读取 UIA 选区矩形失败：{error}"))?,
    );

    if safe_array.0.is_null() {
        return Ok(Vec::new());
    }

    let dimensions = unsafe { SafeArrayGetDim(safe_array.0) };
    if dimensions != 1 {
        return Err(format!("UIA 选区矩形 SAFEARRAY 维度异常：{dimensions}"));
    }

    let lower = unsafe { SafeArrayGetLBound(safe_array.0, 1) }
        .map_err(|error| format!("读取 SAFEARRAY 下界失败：{error}"))?;
    let upper = unsafe { SafeArrayGetUBound(safe_array.0, 1) }
        .map_err(|error| format!("读取 SAFEARRAY 上界失败：{error}"))?;
    if upper < lower {
        return Ok(Vec::new());
    }

    let mut values = Vec::with_capacity((upper - lower + 1) as usize);
    for index in lower..=upper {
        let mut value = 0f64;
        unsafe { SafeArrayGetElement(safe_array.0, &index, &mut value as *mut f64 as *mut c_void) }
            .map_err(|error| format!("读取 SAFEARRAY 第 {index} 项失败：{error}"))?;
        values.push(value);
    }

    Ok(values
        .chunks_exact(4)
        .filter_map(|chunk| {
            let rect = ScreenRect {
                x: chunk[0],
                y: chunk[1],
                width: chunk[2],
                height: chunk[3],
            };
            is_valid_rect(&rect).then_some(rect)
        })
        .collect())
}

fn normalize_text(text: &str) -> String {
    text.replace("\r\n", "\n").trim().to_string()
}

fn is_valid_rect(rect: &ScreenRect) -> bool {
    rect.x.is_finite()
        && rect.y.is_finite()
        && rect.width.is_finite()
        && rect.height.is_finite()
        && rect.width > 0.0
        && rect.height > 0.0
}

fn union_rectangles(rectangles: &[ScreenRect]) -> Option<ScreenRect> {
    let first = rectangles.first()?;
    let mut left = first.x;
    let mut top = first.y;
    let mut right = first.x + first.width;
    let mut bottom = first.y + first.height;

    for rect in &rectangles[1..] {
        left = left.min(rect.x);
        top = top.min(rect.y);
        right = right.max(rect.x + rect.width);
        bottom = bottom.max(rect.y + rect.height);
    }

    Some(ScreenRect {
        x: left,
        y: top,
        width: right - left,
        height: bottom - top,
    })
}

#[cfg(test)]
mod tests {
    use super::{
        clean_model_context, derive_minimal_context, normalize_text, reliable_previous_sentence,
        reliable_sentence_boundaries, retain_text_rows, union_rectangles, ScreenRect,
    };

    use super::{retry_selection, WindowsUiaCapture};

    #[test]
    fn missing_geometry_never_delays_a_valid_selection() {
        let read = retry_selection(
            13,
            &|| true,
            |_| panic!("unexpected retry"),
            || WindowsUiaCapture {
                hwnd: 13,
                selected_text: Some("round-trip".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert!(read.anchor_rect.is_none());
        assert_eq!(read.selected_text.as_deref(), Some("round-trip"));
    }

    #[test]
    fn delayed_selection_is_bounded_and_cannot_follow_a_window_change() {
        let mut attempts = 0;
        let mut pauses = vec![];
        let read = retry_selection(
            7,
            &|| true,
            |delay| pauses.push(delay.as_millis()),
            || {
                attempts += 1;
                WindowsUiaCapture {
                    hwnd: 7,
                    selected_text: (attempts == 3).then(|| "read".to_owned()),
                    ..Default::default()
                }
            },
        )
        .unwrap();
        assert_eq!(read.selected_text.as_deref(), Some("read"));
        assert_eq!(pauses, [30, 65]);
        attempts = 0;
        let empty = retry_selection(
            7,
            &|| true,
            |_| {},
            || {
                attempts += 1;
                WindowsUiaCapture {
                    hwnd: 7,
                    ..Default::default()
                }
            },
        )
        .unwrap();
        assert!(empty.selected_text.is_none());
        assert_eq!(attempts, 3);
        assert!(retry_selection(
            7,
            &|| true,
            |_| panic!(),
            || WindowsUiaCapture {
                hwnd: 8,
                selected_text: Some("other app".into()),
                ..Default::default()
            }
        )
        .is_none());
        let cancelled = std::cell::Cell::new(false);
        assert!(retry_selection(
            7,
            &|| !cancelled.get(),
            |_| cancelled.set(true),
            || {
                assert!(!cancelled.get());
                WindowsUiaCapture {
                    hwnd: 7,
                    ..Default::default()
                }
            }
        )
        .is_none());
    }

    #[test]
    fn normalizes_uia_text() {
        assert_eq!(normalize_text("  first\r\nsecond  "), "first\nsecond");
    }

    #[test]
    fn trims_only_rows_outside_verified_text_endpoints() {
        let row = |y| ScreenRect {
            x: -850.,
            y,
            width: 400.,
            height: 24.,
        };
        let glyph = |y| ScreenRect {
            width: 8.,
            ..row(y)
        };
        let mut lines = vec![row(18.), row(70.), row(100.), row(130.), row(330.)];
        retain_text_rows(&mut lines, &glyph(70.), &glyph(130.));
        let bounds = union_rectangles(&lines).unwrap();
        assert_eq!((bounds.y, bounds.height), (70., 84.));
        assert_eq!(lines.len(), 3);
        retain_text_rows(&mut lines, &glyph(100.), &glyph(100.));
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].y, 100.);
    }

    #[test]
    fn preserves_paragraph_gaps_and_unconfirmed_or_reversed_bounds() {
        let row = |y| ScreenRect {
            x: 40.,
            y,
            width: 200.,
            height: 26.,
        };
        let mut lines = vec![row(20.), row(75.), row(400.)];
        for (start, end) in [(20., 400.), (400., 20.), (75., 700.)] {
            retain_text_rows(&mut lines, &row(start), &row(end));
            assert_eq!(lines.len(), 3);
            assert_eq!(union_rectangles(&lines).unwrap().height, 406.);
        }
    }

    #[test]
    fn unions_selection_rectangles() {
        let result = union_rectangles(&[
            ScreenRect {
                x: 100.0,
                y: 200.0,
                width: 50.0,
                height: 20.0,
            },
            ScreenRect {
                x: 90.0,
                y: 225.0,
                width: 80.0,
                height: 20.0,
            },
        ])
        .expect("expected a union");

        assert_eq!(result.x, 90.0);
        assert_eq!(result.y, 200.0);
        assert_eq!(result.width, 80.0);
        assert_eq!(result.height, 45.0);
    }

    #[test]
    fn derives_word_and_phrase_context_from_the_exact_selection_position() {
        let repeated = derive_minimal_context(
            "market",
            "The first market closed. The second market remained open.",
            "The first market closed. The second ",
            " remained open.",
            true,
        );
        assert_eq!(
            repeated.as_deref(),
            Some("The second market remained open.")
        );

        let phrase = derive_minimal_context(
            "in progress",
            "前一项已完成。The migration is still in progress! 后一项稍后开始。",
            "前一项已完成。The migration is still ",
            "! 后一项稍后开始。",
            true,
        );
        assert_eq!(
            phrase.as_deref(),
            Some("The migration is still in progress!")
        );
    }

    #[test]
    fn selection_whitespace_separates_words_without_adding_spaces_between_scripts() {
        for (selected, prefix, suffix, expected) in [
            ("Portugal ", "", "made a change.", "Portugal made a change."),
            (" bank ", "The", "closed.", "The bank closed."),
            (" large market", "A", " opened.", "A large market opened."),
            ("模型", "这个", "很好。", "这个模型很好。"),
        ] {
            let sentence = derive_minimal_context(selected, expected, prefix, suffix, true);
            assert_eq!(sentence.as_deref(), Some(expected));
        }
    }

    #[test]
    fn round_trip_selection_keeps_its_own_sentence_but_not_the_next_one() {
        let prefix = "前一句。更麻烦的是每做一步都要走一次完整的 LLM ";
        let expected = "更麻烦的是每做一步都要走一次完整的 LLM round-trip。";
        let paragraph = format!("{prefix}round-trip。填写一个带下拉框的表单。");
        for (selection, suffix) in [
            ("round-trip", "。填写一个带下拉框的表单。"),
            ("round-trip。", "填写一个带下拉框的表单。"),
        ] {
            let context = derive_minimal_context(selection, &paragraph, prefix, suffix, true);
            assert_eq!(context.as_deref(), Some(expected), "{selection}");
        }
    }

    #[test]
    fn context_sensitive_single_tokens_keep_later_disambiguating_context() {
        let cases = [
            (
                "XYZ",
                "A note mentions XYZ first. In this context, XYZ refers to the deployment role.",
                "A note mentions ",
                " first. In this context, XYZ refers to the deployment role.",
            ),
            (
                "U.S.",
                "The text mentions U.S. first. The surrounding paragraph explains the intended jurisdiction.",
                "The text mentions ",
                " first. The surrounding paragraph explains the intended jurisdiction.",
            ),
            (
                "node.js",
                "The note mentions node.js first. The next sentence identifies the runtime used here.",
                "The note mentions ",
                " first. The next sentence identifies the runtime used here.",
            ),
        ];

        for (selected, paragraph, prefix, suffix) in cases {
            assert_eq!(
                derive_minimal_context(selected, paragraph, prefix, suffix, true).as_deref(),
                Some(paragraph),
                "{selected} should retain paragraph context"
            );
        }
    }

    #[test]
    fn oversized_context_sensitive_context_is_bounded_and_keeps_selection_window() {
        let prefix = format!("{}A note mentions ", "before ".repeat(250));
        let suffix = format!(
            " first. In this context, XYZ refers to the deployment role.{}",
            " after ".repeat(250)
        );
        let paragraph = format!("{prefix}XYZ{suffix}");
        let context = derive_minimal_context("XYZ", &paragraph, &prefix, &suffix, true)
            .expect("expected bounded context");

        assert!(context.chars().count() <= 4096);
        assert!(context.contains("XYZ"));
        assert!(context.contains("deployment role"));
    }

    #[test]
    fn truncated_paragraph_reconstructs_context_around_the_selected_token() {
        let prefix = "before ".repeat(700);
        let suffix = " after ".repeat(700);
        let context = derive_minimal_context(
            "XYZ",
            "The captured paragraph prefix is truncated before the selection.",
            &prefix,
            &format!(" first. In this context, XYZ refers to the deployment role.{suffix}"),
            true,
        )
        .expect("expected reconstructed context");

        assert!(context.chars().count() <= 4096);
        assert!(context.contains("XYZ"));
        assert!(context.contains("deployment role"));
    }

    #[test]
    fn sentence_context_uses_only_a_reliable_previous_sentence() {
        assert_eq!(
            reliable_previous_sentence("The cache is local.").as_deref(),
            Some("The cache is local.")
        );
        let context = derive_minimal_context(
            "It remains available.",
            "The cache is local. It remains available. A later sentence follows.",
            "The cache is local. ",
            " A later sentence follows.",
            true,
        );
        assert_eq!(context.as_deref(), Some("The cache is local."));

        let unavailable = derive_minimal_context(
            "This remains available.",
            "An unfinished lead-in this remains available.",
            "An unfinished lead-in ",
            "",
            true,
        );
        assert_eq!(unavailable, None);
    }

    #[test]
    fn paragraph_context_is_never_duplicated() {
        let paragraph = "The first sentence is here. The second sentence is also here.";
        assert_eq!(
            derive_minimal_context(paragraph, paragraph, "", "", false),
            None
        );
    }

    #[test]
    fn sentence_boundaries_include_closers_and_reject_later_ambiguity() {
        let text = "第一句！「第二句？」Last sentence.";
        let boundaries = reliable_sentence_boundaries(text).unwrap();
        assert_eq!(boundaries.first, Some("第一句！".len()));
        assert_eq!(boundaries.previous, Some("第一句！「第二句？」".len()));
        assert_eq!(boundaries.last, Some(text.len()));
        assert_eq!(
            reliable_previous_sentence(text).as_deref(),
            Some("Last sentence.")
        );
        for suffix in ["！more at 1.25", "。Mr. Smith", "？node.js"] {
            assert!(reliable_sentence_boundaries(suffix).is_err());
        }
    }

    #[test]
    fn uncertain_boundaries_fall_back_to_the_cleaned_paragraph() {
        let paragraph = "Mr. Smith opened the first line\nwithout a reliable sentence ending";
        let context = derive_minimal_context(
            "first",
            paragraph,
            "Mr. Smith opened the ",
            " line\nwithout a reliable sentence ending",
            true,
        );
        assert_eq!(context.as_deref(), Some(paragraph));

        let uncertain_position = derive_minimal_context(
            "target",
            "prefix target suffix",
            "unrelated ",
            " suffix",
            true,
        );
        assert_eq!(uncertain_position.as_deref(), Some("prefix target suffix"));
    }

    #[test]
    fn deterministic_cleanup_removes_only_known_uia_noise() {
        assert_eq!(
            clean_model_context("  first\r\n\u{200b}\u{fffc}\n\n\nsecond  "),
            "first\n\nsecond"
        );
        assert_eq!(
            derive_minimal_context(
                "目标",
                "上一句。这里是目标！下一句。",
                "上一句。这里是",
                "！下一句。",
                true,
            )
            .as_deref(),
            Some("这里是目标！")
        );
    }
}
