use crate::{
    deepseek_explanation,
    desktop_lifecycle::{settings_hwnd, ShortcutPhase},
    explanation::{CaptureInput, ExplanationCard, MAX_QUERY_TEXT_LEN},
    language::TargetLanguage,
    overlay, pinned_cards, secret_store, tauri_err,
    windows_uia::{self, ScreenRect},
};
use futures_util::future::{AbortHandle, Abortable};
use serde::Serialize;
use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, LazyLock, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, WebviewWindow};

const CANCELLED: &str = "selection_cancelled";
const CAPACITY: usize = 128;
static SESSION: LazyLock<Mutex<Session>> = LazyLock::new(Default::default);

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Entry {
    Selection,
    Tools,
    Capture,
    Input,
}

struct Selection {
    id: u64,
    input: CaptureInput,
    anchor: ScreenRect,
    // 只属于本次查询。收展时的贴边修正不覆盖用户松手的位置。
    dragged: Option<ScreenRect>,
    hwnd: usize,
    pending: bool,
    editing: bool,
    editor: Option<windows_uia::Editor>,
    entry: Entry,
    revision: u64,
    request: Option<AbortHandle>,
}

impl Selection {
    fn placement(&self) -> (ScreenRect, bool) {
        match &self.dragged {
            Some(position) => (position.clone(), true),
            None => (self.anchor.clone(), false),
        }
    }
}

#[derive(Default)]
struct Session {
    sequence: u64,
    current: Option<Selection>,
    pinned: HashMap<String, Selection>,
    cache: VecDeque<(CaptureInput, Arc<Translation>)>,
}

impl Session {
    fn active(&self, id: u64) -> Result<&Selection, String> {
        self.current
            .as_ref()
            .filter(|s| s.id == id)
            .ok_or_else(|| CANCELLED.into())
    }

    fn task(&mut self, label: &str, id: u64) -> Result<&mut Selection, String> {
        self.pinned
            .get_mut(label)
            .or(self.current.as_mut())
            .filter(|s| s.id == id)
            .ok_or_else(|| CANCELLED.into())
    }

    fn advance(
        &mut self,
        label: &str,
        id: u64,
        revision: u64,
        handle: Option<AbortHandle>,
    ) -> Result<(), String> {
        let task = self.task(label, id)?;
        if revision <= task.revision {
            return Err(CANCELLED.into());
        }
        task.revision = revision;
        if let Some(request) = std::mem::replace(&mut task.request, handle) {
            request.abort();
        }
        Ok(())
    }

    fn dismiss(&mut self, id: Option<u64>) -> bool {
        if id.is_some_and(|id| self.active(id).is_err()) {
            return false;
        }
        let Some(old) = self.current.take() else {
            return false;
        };
        if let Some(request) = old.request {
            request.abort();
        }
        true
    }

    fn replace(
        &mut self,
        input: CaptureInput,
        anchor: ScreenRect,
        hwnd: usize,
        entry: Entry,
        editor: Option<windows_uia::Editor>,
    ) -> u64 {
        self.dismiss(None);
        self.sequence += 1;
        self.current = Some(Selection {
            id: self.sequence,
            input,
            anchor,
            dragged: None,
            hwnd,
            pending: true,
            editing: false,
            editor,
            entry,
            revision: 0,
            request: None,
        });
        self.sequence
    }

    fn cached(&mut self, input: &CaptureInput) -> Option<Arc<Translation>> {
        let i = self.cache.iter().position(|(key, _)| key == input)?;
        if i != 0 {
            let entry = self.cache.remove(i)?;
            self.cache.push_front(entry);
        }
        Some(Arc::clone(&self.cache.front()?.1))
    }

    fn commit(
        &mut self,
        label: &str,
        id: u64,
        revision: u64,
        input: CaptureInput,
        card: ExplanationCard,
    ) -> Result<Arc<Translation>, String> {
        if self.task(label, id)?.revision != revision {
            return Err(CANCELLED.into());
        }
        // 返回值和缓存共用同一张不可变卡片，命中时无需在会话锁内复制长文本和例句。
        let translation = Arc::new(Translation {
            card,
            target_language: input.direction()?.target(),
        });
        // Two independent pinned cards can complete the same lookup concurrently.
        self.cache.retain(|(key, _)| key != &input);
        self.cache.push_front((input, Arc::clone(&translation)));
        self.cache.truncate(CAPACITY);
        Ok(translation)
    }
}

pub fn dismiss(id: Option<u64>) -> Option<u64> {
    let mut state = SESSION.lock().ok()?;
    let current = state.current.as_ref()?.id;
    state.dismiss(id).then_some(current)
}

pub fn anchor(id: u64) -> Result<ScreenRect, String> {
    Ok(SESSION
        .lock()
        .map_err(tauri_err)?
        .active(id)?
        .anchor
        .clone())
}

pub fn presentation_anchor(label: &str, id: u64) -> Result<(ScreenRect, bool), String> {
    Ok(SESSION
        .lock()
        .map_err(tauri_err)?
        .task(label, id)?
        .placement())
}

pub fn remember_drag(label: &str, id: u64, rect: ScreenRect) -> Result<(), String> {
    SESSION.lock().map_err(tauri_err)?.task(label, id)?.dragged = Some(rect);
    Ok(())
}

pub fn source_hwnd(id: u64) -> Result<usize, String> {
    Ok(SESSION.lock().map_err(tauri_err)?.active(id)?.hwnd)
}

pub fn editing() -> bool {
    SESSION
        .lock()
        .is_ok_and(|state| state.current.as_ref().is_some_and(|task| task.editing))
}

pub fn set_editing(id: u64, editing: bool) -> Result<bool, String> {
    let mut state = SESSION.lock().map_err(tauri_err)?;
    let task = state
        .current
        .as_mut()
        .filter(|s| s.id == id)
        .ok_or(CANCELLED)?;
    Ok(std::mem::replace(&mut task.editing, editing))
}

pub fn move_anchor(id: u64, anchor: ScreenRect) -> Result<(), String> {
    let mut state = SESSION.lock().map_err(tauri_err)?;
    state.active(id)?;
    let task = state.current.as_mut().unwrap();
    task.anchor = anchor;
    task.dragged = None;
    Ok(())
}

pub fn pin(id: u64, label: String) -> Result<(), String> {
    let mut state = SESSION.lock().map_err(tauri_err)?;
    state.active(id)?;
    let task = state.current.take().unwrap();
    state.pinned.insert(label, task);
    Ok(())
}

pub fn forget(label: &str) {
    if let Ok(mut state) = SESSION.lock() {
        if let Some(handle) = state.pinned.remove(label).and_then(|s| s.request) {
            handle.abort();
        }
    }
}

pub fn clear_cache() {
    if let Ok(mut session) = SESSION.lock() {
        session.cache.clear();
        for task in session.pinned.values_mut() {
            if let Some(request) = task.request.take() {
                request.abort();
            }
        }
        if let Some(request) = session.current.as_mut().and_then(|s| s.request.take()) {
            request.abort();
        }
    }
}

static TRIGGER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
use std::sync::{atomic::Ordering, mpsc, OnceLock};

fn foreground() -> usize {
    unsafe { windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow() }.0 as usize
}

fn settings_target(app: &AppHandle, hwnd: usize) -> Option<usize> {
    use windows::Win32::{Foundation::HWND, UI::WindowsAndMessaging::GetWindowThreadProcessId};
    // 外部应用取词不需要跨到 ReadRay 的 UI 线程查询设置窗口。
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(HWND(hwnd as *mut _), Some(&mut pid)) };
    if pid == std::process::id() {
        settings_hwnd(app)
    } else {
        None
    }
}

pub fn launch(app: &AppHandle, entry: Entry) {
    TRIGGER.fetch_add(1, Ordering::SeqCst);
    let capture = windows_uia::WindowsUiaCapture {
        hwnd: foreground(),
        ..Default::default()
    };
    let _ = dispatch(app, capture, entry, None);
}

const REFRESH_AFTER: Duration = Duration::from_millis(32);
const CAPTURE_LIMIT: Duration = Duration::from_millis(750);

#[derive(Clone, Copy)]
struct Probe {
    serial: u64,
    hwnd: usize,
    started: Instant,
    cursor: Option<windows::Win32::Foundation::POINT>,
}

impl Probe {
    fn new(serial: u64, hwnd: usize) -> Self {
        let mut cursor = Default::default();
        Self {
            serial,
            hwnd,
            started: Instant::now(),
            cursor: unsafe { windows::Win32::UI::WindowsAndMessaging::GetCursorPos(&mut cursor) }
                .ok()
                .map(|_| cursor),
        }
    }

    fn current(&self) -> bool {
        self.serial == TRIGGER.load(Ordering::SeqCst) && self.hwnd == foreground()
    }
}

type Capture = windows_uia::WindowsUiaCapture;
type ProbeResult = (Instant, Option<Capture>);
type Work = (Probe, mpsc::Sender<ProbeResult>);

// One UIA provider may be blocked in COM. Keep only the newest waiting request,
// and never block the shortcut thread on the previous provider.
fn start_probe(probe: Probe) -> mpsc::Receiver<ProbeResult> {
    static NEXT: Mutex<Option<Work>> = Mutex::new(None);
    static WAKE: OnceLock<mpsc::SyncSender<()>> = OnceLock::new();
    let wake = WAKE.get_or_init(|| {
        let (tx, rx) = mpsc::sync_channel(1);
        std::thread::spawn(move || {
            for () in rx {
                let work = NEXT.lock().ok().and_then(|mut next| next.take());
                if let Some((probe, tx)) = work {
                    let capture = windows_uia::capture_foreground_with_retry(probe.hwnd, &|| {
                        probe.started.elapsed() < CAPTURE_LIMIT && probe.current()
                    });
                    let _ = tx.send((Instant::now(), capture));
                }
            }
        });
        tx
    });
    let (tx, rx) = mpsc::channel();
    if let Ok(mut next) = NEXT.lock() {
        *next = Some((probe, tx));
        let _ = wake.try_send(());
    }
    rx
}

// 空选区重试期间不创建浮窗。只有确认结果或超时后才发布一次，避免工具栏闪换。
fn resolve_probe(
    mut probe: Probe,
    mut rx: mpsc::Receiver<ProbeResult>,
) -> Option<(Probe, Capture)> {
    let released = Instant::now();
    while probe.current() {
        let remaining = CAPTURE_LIMIT.saturating_sub(probe.started.elapsed());
        match rx.recv_timeout(remaining.min(Duration::from_millis(8))) {
            // 长按快捷键期间页面可能已滚动，松键时只刷新一次过早返回的结果。
            Ok((at, Some(_))) if released.saturating_duration_since(at) > REFRESH_AFTER => {
                probe = Probe::new(probe.serial, probe.hwnd);
                rx = start_probe(probe);
            }
            Ok((_, Some(value))) => return Some((probe, value)),
            Ok((_, None)) if probe.started.elapsed() < CAPTURE_LIMIT => return None,
            Err(mpsc::RecvTimeoutError::Timeout) if probe.started.elapsed() < CAPTURE_LIMIT => {}
            _ => {
                return Some((
                    probe,
                    Capture {
                        hwnd: probe.hwnd,
                        ..Default::default()
                    },
                ))
            }
        }
    }
    None
}

enum PendingShortcut {
    Tools(Probe),
    Selection(Probe, mpsc::Receiver<ProbeResult>),
}

impl PendingShortcut {
    fn begin(probe: Probe, settings: Option<usize>) -> Self {
        // 设置页禁止选字。不要探测页面和密钥输入框，也不要在按键松开前抢焦点。
        if settings == Some(probe.hwnd) {
            Self::Tools(probe)
        } else {
            Self::Selection(probe, start_probe(probe))
        }
    }

    fn release(self, app: &AppHandle, serial: u64) {
        let (probe, capture) = match self {
            Self::Tools(probe) if probe.serial == serial => (
                probe,
                Capture {
                    hwnd: probe.hwnd,
                    ..Default::default()
                },
            ),
            Self::Selection(probe, rx) if probe.serial == serial => {
                let Some(result) = resolve_probe(probe, rx) else {
                    return;
                };
                result
            }
            _ => return,
        };
        let owner = app.clone();
        let _ = app.run_on_main_thread(move || {
            if probe.current() {
                let _ = dispatch(&owner, capture, Entry::Selection, Some(probe));
            }
        });
    }
}

pub fn handle_shortcut(app: &AppHandle, phase: ShortcutPhase) {
    static WORKER: OnceLock<mpsc::Sender<(ShortcutPhase, u64, usize)>> = OnceLock::new();
    let sender = WORKER.get_or_init(|| {
        let (tx, rx) = mpsc::channel();
        let app = app.clone();
        std::thread::spawn(move || {
            let mut pending = None;
            for (phase, serial, source) in rx {
                if serial != TRIGGER.load(Ordering::SeqCst) {
                    pending = None;
                    continue;
                }
                match phase {
                    ShortcutPhase::Pressed => {
                        pending = None;
                        if foreground() != source {
                            continue;
                        }
                        let mut hwnd = source;
                        if pinned_cards::restore_source_before_selection_capture(&app) {
                            hwnd = foreground();
                            std::thread::sleep(Duration::from_millis(24));
                        }
                        if hwnd != 0 && hwnd == foreground() {
                            pending = Some(PendingShortcut::begin(
                                Probe::new(serial, hwnd),
                                settings_target(&app, hwnd),
                            ));
                        }
                    }
                    ShortcutPhase::Released => {
                        if let Some(shortcut) = pending.take() {
                            shortcut.release(&app, serial);
                        }
                    }
                }
            }
        });
        tx
    });
    let serial = if phase == ShortcutPhase::Pressed {
        TRIGGER.fetch_add(1, Ordering::SeqCst) + 1
    } else {
        TRIGGER.load(Ordering::SeqCst)
    };
    let _ = sender.send((phase, serial, foreground()));
}

fn usable(query: &str) -> bool {
    query.chars().count() <= MAX_QUERY_TEXT_LEN
        && crate::explanation::determine_query_direction(query).is_ok()
}

fn dispatch(
    app: &AppHandle,
    capture: windows_uia::WindowsUiaCapture,
    mut entry: Entry,
    probe: Option<Probe>,
) -> Result<(), String> {
    let query = capture
        .selected_text
        .unwrap_or_default()
        .replace(['\u{200b}', '\u{fffc}'], "");
    if matches!(entry, Entry::Selection) && !usable(&query) {
        entry = Entry::Tools;
    }
    let anchor = capture
        .anchor_rect
        .filter(|_| matches!(entry, Entry::Selection))
        .unwrap_or_else(|| {
            let pos = probe
                .and_then(|p| p.cursor)
                .map(|p| tauri::PhysicalPosition::new(f64::from(p.x), f64::from(p.y)))
                .unwrap_or_else(|| app.cursor_position().unwrap_or_default());
            ScreenRect {
                x: pos.x,
                y: pos.y,
                width: 1.,
                height: 1.,
            }
        });
    let input = if matches!(entry, Entry::Selection) {
        deepseek_explanation::selection_input(
            &query,
            capture.context_text,
            capture.minimal_context.as_deref(),
        )
    } else {
        CaptureInput {
            target_language: Default::default(),
            query_text: String::new(),
            context_text: None,
        }
    };
    let window = pinned_cards::active_overlay_window(app)?;
    let id = SESSION.lock().map_err(tauri_err)?.replace(
        input,
        anchor.clone(),
        capture.hwnd,
        entry,
        capture.editor,
    );
    let prepare = overlay::show_anchored_measurement_window(&window, &anchor);
    if let Err(e) = prepare.and_then(|_| {
        app.emit_to(window.label(), "readray://selection", ())
            .map_err(tauri_err)
    }) {
        dismiss(Some(id));
        let _ = window.hide();
        return Err(e);
    }
    Ok(())
}

#[derive(Serialize)]
pub struct Ticket {
    id: u64,
    entry: Entry,
    editor: bool,
}

// 新建的 WebView 可能尚未订阅事件，挂载时也可取回最后一次选区。
#[tauri::command]
pub fn take_selection(window: WebviewWindow) -> Result<Option<Ticket>, String> {
    pinned_cards::ensure_active_overlay_window(&window)?;
    let mut state = SESSION.lock().map_err(tauri_err)?;
    Ok(state.current.as_mut().filter(|s| s.pending).map(|s| {
        s.pending = false;
        Ticket {
            id: s.id,
            entry: s.entry,
            editor: s.editor.is_some(),
        }
    }))
}

#[tauri::command]
pub async fn read_editor(window: WebviewWindow, id: u64) -> Result<String, String> {
    pinned_cards::ensure_active_overlay_window(&window)?;
    let editor = SESSION
        .lock()
        .map_err(tauri_err)?
        .active(id)?
        .editor
        .ok_or("当前输入框不支持读取。")?;
    let text = tauri::async_runtime::spawn_blocking(move || windows_uia::read_editor(editor))
        .await
        .map_err(|_| "读取失败。")?
        .ok_or("无法读取该输入框，请选中或粘贴不超过 4096 字的内容。")?;
    anchor(id)?;
    Ok(text)
}

fn ensure_reader(window: &WebviewWindow) -> Result<(), String> {
    if pinned_cards::is_pinned_card_window(window.label()) {
        Ok(())
    } else {
        pinned_cards::ensure_active_overlay_window(window)
    }
}

fn key() -> Result<String, String> {
    secret_store::deepseek_api_key_state()?
        .into_key()
        .ok_or_else(|| "请先在设置中添加 DeepSeek API Key。".to_string())
}

#[tauri::command]
pub fn cancel_request(window: WebviewWindow, id: u64, revision: u64) -> Result<(), String> {
    ensure_reader(&window)?;
    SESSION
        .lock()
        .map_err(tauri_err)?
        .advance(window.label(), id, revision, None)
}

fn typed_input(query: &str, context: Option<&str>) -> Result<CaptureInput, String> {
    let input = deepseek_explanation::selection_input(query, None, context);
    if input.query_text.chars().count() > MAX_QUERY_TEXT_LEN
        || context.is_some_and(|text| {
            text.chars().count() > MAX_QUERY_TEXT_LEN || !text.contains(&input.query_text)
        })
    {
        return Err("请缩短文字或在原文中重新选择。".into());
    }
    crate::explanation::determine_query_direction(&input.query_text)
        .map_err(|_| "请输入需要翻译的文字。")?;
    Ok(input)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Translation {
    card: ExplanationCard,
    target_language: TargetLanguage,
}

#[tauri::command]
pub async fn translate_selection(
    window: WebviewWindow,
    id: u64,
    revision: u64,
    query: Option<String>,
    context: Option<String>,
    target_language: TargetLanguage,
) -> Result<Arc<Translation>, String> {
    ensure_reader(&window)?;
    let (handle, registration) = AbortHandle::new_pair();
    let label = window.label();
    let input = {
        let mut session = SESSION.lock().map_err(tauri_err)?;
        session.advance(label, id, revision, Some(handle.clone()))?;
        let mut input = if let Some(text) = query {
            typed_input(&text, context.as_deref())?
        } else {
            let task = session.task(label, id)?;
            if !matches!(task.entry, Entry::Selection) {
                return Err("请选择或输入文字。".into());
            }
            task.input.clone()
        };
        input.target_language = target_language;
        if let Some(translation) = session.cached(&input) {
            return Ok(translation);
        }
        input
    };
    let key = key()?;
    let card = Abortable::new(deepseek_explanation::translate(&input, &key), registration)
        .await
        .map_err(|_| CANCELLED)??;
    let mut session = SESSION.lock().map_err(tauri_err)?;
    if handle.is_aborted() {
        return Err(CANCELLED.into());
    }
    session.commit(label, id, revision, input, card)
}

#[tauri::command]
pub async fn read_image(
    window: WebviewWindow,
    id: u64,
    revision: u64,
    image: String,
    target_language: TargetLanguage,
) -> Result<crate::vision::Reading, String> {
    pinned_cards::ensure_active_overlay_window(&window)?;
    let (handle, registration) = AbortHandle::new_pair();
    SESSION.lock().map_err(tauri_err)?.advance(
        window.label(),
        id,
        revision,
        Some(handle.clone()),
    )?;
    let key = key()?;
    let result = Abortable::new(
        crate::vision::read(image, target_language, &key),
        registration,
    )
    .await
    .map_err(|_| CANCELLED)??;
    let session = SESSION.lock().map_err(tauri_err)?;
    if handle.is_aborted() || session.active(id)?.revision != revision {
        return Err(CANCELLED.into());
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn input(context: &str) -> CaptureInput {
        CaptureInput {
            target_language: Default::default(),
            query_text: "bank".into(),
            context_text: Some(context.into()),
        }
    }
    fn rect() -> ScreenRect {
        ScreenRect {
            x: 0.,
            y: 0.,
            width: 1.,
            height: 1.,
        }
    }
    fn card() -> ExplanationCard {
        deepseek_explanation::parse_explanation_card_content(
            &input("a bank"),
            r#"{"queryType":"word","basicMeanings":["银行"],"headword":"bank"}"#,
        )
        .unwrap()
    }
    #[test]
    fn settings_shortcut_skips_uia_and_keeps_the_original_cursor() {
        let probe = Probe {
            serial: 7,
            hwnd: 42,
            started: Instant::now(),
            cursor: Some(windows::Win32::Foundation::POINT { x: -135, y: 81 }),
        };
        let PendingShortcut::Tools(direct) = PendingShortcut::begin(probe, Some(42)) else {
            panic!("设置页不应启动选区探测");
        };
        assert_eq!((direct.serial, direct.hwnd), (7, 42));
        let cursor = direct.cursor.unwrap();
        assert_eq!((cursor.x, cursor.y), (-135, 81));
    }

    #[test]
    fn late_dismiss_cannot_hide_the_next_toolbar() {
        let mut state = Session::default();
        let first = state.replace(input(""), rect(), 9, Entry::Tools, None);
        let second = state.replace(input(""), rect(), 9, Entry::Tools, None);
        assert!(second > first);
        assert!(state.active(first).is_err());
        assert!(!state.dismiss(Some(first)));
        assert!(state.active(second).unwrap().pending);
    }

    #[test]
    fn drag_stays_with_one_query_even_when_the_word_is_repeated_or_pinned() {
        let mut state = Session::default();
        let id = state.replace(input("same"), rect(), 9, Entry::Selection, None);
        state.task("overlay", id).unwrap().dragged = Some(ScreenRect { x: -950., ..rect() });
        state.advance("overlay", id, 1, None).unwrap();
        let (position, moved) = state.active(id).unwrap().placement();
        assert!(moved && position.x == -950.);
        let next = state.replace(
            input("same"),
            ScreenRect { x: 240., ..rect() },
            9,
            Entry::Selection,
            None,
        );
        assert!(state.task("overlay", id).is_err());
        let (position, moved) = state.active(next).unwrap().placement();
        assert!(!moved && position.x == 240.);

        state.task("overlay", next).unwrap().dragged = Some(ScreenRect { y: 520., ..rect() });
        state
            .pinned
            .insert("overlay".into(), state.current.take().unwrap());
        let other = state.replace(input("same"), rect(), 9, Entry::Selection, None);
        assert!(!state.active(other).unwrap().placement().1);
        assert_eq!(state.task("overlay", next).unwrap().placement().0.y, 520.);
    }

    #[test]
    fn pinned_and_active_completions_do_not_duplicate_cache_entries() {
        let mut state = Session::default();
        let id = state.replace(input("same"), rect(), 1, Entry::Selection, None);
        state
            .pinned
            .insert("pin".to_owned(), state.current.take().unwrap());
        let next = state.replace(input("same"), rect(), 2, Entry::Selection, None);
        state.commit("pin", id, 0, input("same"), card()).unwrap();
        state
            .commit("overlay", next, 0, input("same"), card())
            .unwrap();
        assert_eq!(state.cache.len(), 1);
        assert!(state.cached(&input("same")).is_some());
    }

    #[test]
    fn replaced_selection_aborts_and_rejects_late_writes_or_close() {
        let mut state = Session::default();
        let old = state.replace(input("old"), rect(), 1, Entry::Selection, None);
        let (handle, _registration) = AbortHandle::new_pair();
        state.current.as_mut().unwrap().request = Some(handle.clone());
        let new = state.replace(input("new"), rect(), 2, Entry::Selection, None);
        assert!(handle.is_aborted());
        assert!(!state.dismiss(Some(old)));
        assert!(state
            .commit("overlay", old, 0, input("old"), card())
            .is_err());
        assert!(state.cache.is_empty());
        assert!(state.dismiss(Some(new)));
    }

    #[test]
    fn cache_is_context_sensitive_and_bounded() {
        let mut state = Session::default();
        for i in 0..=CAPACITY {
            let id = state.replace(input(&i.to_string()), rect(), 1, Entry::Selection, None);
            state
                .commit("overlay", id, 0, input(&i.to_string()), card())
                .unwrap();
        }
        assert_eq!(state.cache.len(), CAPACITY);
        assert!(state.cached(&input("0")).is_none());
        assert!(state.cached(&input("1")).is_some());
        assert!(state.cached(&input("river bank")).is_none());
    }

    #[test]
    fn target_is_part_of_cache_identity_even_in_the_same_sentence() {
        let mut state = Session::default();
        let mut key = input("a bank");
        key.target_language = TargetLanguage::ZhHans;
        let id = state.replace(key.clone(), rect(), 1, Entry::Selection, None);
        let original = state.commit("one", id, 0, key.clone(), card()).unwrap();
        for target in [
            TargetLanguage::En,
            TargetLanguage::Ja,
            TargetLanguage::Ko,
            TargetLanguage::Auto,
        ] {
            key.target_language = target;
            assert!(state.cached(&key).is_none());
        }
        key.target_language = TargetLanguage::ZhHans;
        let hit = state.cached(&key).unwrap();
        assert!(Arc::ptr_eq(&original, &hit));
        assert_eq!(
            serde_json::to_value(hit).unwrap(),
            serde_json::json!({"card":card(), "targetLanguage":"zh-Hans"})
        );
    }

    #[test]
    fn newer_request_back_and_pin_are_isolated() {
        let mut state = Session::default();
        let id = state.replace(input("a"), rect(), 1, Entry::Selection, None);
        let (a, _) = AbortHandle::new_pair();
        state.advance("one", id, 1, Some(a.clone())).unwrap();
        state.advance("one", id, 2, None).unwrap();
        assert!(a.is_aborted());
        assert!(state.advance("one", id, 1, None).is_err());
        assert!(state.commit("one", id, 1, input("late"), card()).is_err());
        let task = state.current.take().unwrap();
        state.pinned.insert("one".into(), task);
        let next = state.replace(input("b"), rect(), 2, Entry::Selection, None);
        assert!(state.advance("one", next, 3, None).is_err());
        assert!(state.advance("one", id, 3, None).is_ok());
        assert!(state.advance("two", next, 1, None).is_ok());
    }
    #[test]
    fn drill_preserves_sentence_and_normalizes_punctuation() {
        let q = typed_input("round-trip。", Some("A round-trip。")).unwrap();
        assert_eq!(q.query_text, "round-trip");
        assert_eq!(q.context_text.as_deref(), Some("A round-trip。"));
        assert!(typed_input("wrong", Some("A round-trip。")).is_err());
        assert!(typed_input("中文", None).is_ok());
    }

    #[test]
    fn fallback_when_selection_is_missing_unusable_or_long() {
        for text in ["", "   ", "？！", "123", &"x".repeat(4097)] {
            assert!(!usable(text));
        }
        for text in [
            "round-trip。",
            "C++",
            "中文",
            "ねこ",
            "カメラ",
            "안녕",
            &"x".repeat(4096),
        ] {
            assert!(usable(text));
        }
    }
}
