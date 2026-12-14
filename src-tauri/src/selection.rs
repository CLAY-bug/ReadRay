use crate::{
    deepseek_explanation,
    desktop_lifecycle::ShortcutPhase,
    explanation::{CaptureInput, ExplanationCard, MAX_QUERY_TEXT_LEN},
    language::TargetLanguage,
    overlay, pinned_cards, secret_store, tauri_err,
    windows_uia::{self, ScreenRect},
};
use futures_util::future::{AbortHandle, Abortable};
use serde::Serialize;
use std::{
    collections::{HashMap, VecDeque},
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, WebviewWindow};

const CANCELLED: &str = "selection_cancelled";
const CAPACITY: usize = 128;
static SESSION: LazyLock<Mutex<Session>> = LazyLock::new(Default::default);

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Entry {
    Probing,
    Selection,
    Tools,
    Capture,
    Input,
    Fixed,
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
    probe: Option<u64>,
    revision: u64,
    request: Option<AbortHandle>,
}

impl Selection {
    fn placement(&self, probing: bool) -> Result<(ScreenRect, bool), String> {
        if matches!(self.entry, Entry::Probing) != probing {
            return Err(CANCELLED.into());
        }
        Ok(match &self.dragged {
            Some(position) => (position.clone(), true),
            None => (self.anchor.clone(), false),
        })
    }
}

#[derive(Default)]
struct Session {
    sequence: u64,
    current: Option<Selection>,
    pinned: HashMap<String, Selection>,
    cache: VecDeque<(CaptureInput, ExplanationCard)>,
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

    fn replace(&mut self, input: CaptureInput, anchor: ScreenRect, hwnd: usize) -> u64 {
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
            editor: None,
            entry: Entry::Selection,
            probe: None,
            revision: 0,
            request: None,
        });
        self.sequence
    }

    fn publish(
        &mut self,
        input: CaptureInput,
        anchor: ScreenRect,
        hwnd: usize,
        entry: Entry,
        serial: Option<u64>,
    ) -> (u64, bool) {
        // Upgrade the passive capsule in place. A later shortcut never reuses its id.
        if let Some(task) = self.current.as_mut().filter(|s| {
            serial.is_some()
                && s.probe == serial
                && !matches!(entry, Entry::Probing)
                && s.hwnd == hwnd
        }) {
            task.input = input;
            task.anchor = anchor;
            task.entry = entry;
            task.pending = true;
            task.probe = None;
            return (task.id, true);
        }
        let id = self.replace(input, anchor, hwnd);
        let task = self.current.as_mut().unwrap();
        task.entry = entry;
        if matches!(entry, Entry::Probing) {
            task.probe = serial;
        }
        (id, false)
    }

    fn cached(&mut self, input: &CaptureInput) -> Option<ExplanationCard> {
        let i = self.cache.iter().position(|(key, _)| key == input)?;
        let entry = self.cache.remove(i)?;
        self.cache.push_front(entry);
        Some(self.cache.front()?.1.clone())
    }

    fn commit(
        &mut self,
        label: &str,
        id: u64,
        revision: u64,
        input: CaptureInput,
        card: ExplanationCard,
    ) -> Result<(), String> {
        if self.task(label, id)?.revision != revision {
            return Err(CANCELLED.into());
        }
        // Two independent pinned cards can complete the same lookup concurrently.
        self.cache.retain(|(key, _)| key != &input);
        self.cache.push_front((input, card));
        self.cache.truncate(CAPACITY);
        Ok(())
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

pub fn presentation_anchor(
    label: &str,
    id: u64,
    probing: bool,
) -> Result<(ScreenRect, bool), String> {
    SESSION
        .lock()
        .map_err(tauri_err)?
        .task(label, id)?
        .placement(probing)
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

pub fn launch(app: &AppHandle, entry: Entry) {
    TRIGGER.fetch_add(1, Ordering::SeqCst);
    let capture = windows_uia::WindowsUiaCapture {
        hwnd: foreground(),
        ..Default::default()
    };
    let _ = dispatch(app, capture, entry, None);
}

const PROBE_DELAY: Duration = Duration::from_millis(32);
const CAPTURE_LIMIT: Duration = Duration::from_millis(750);

#[derive(Clone, Copy)]
struct Probe {
    serial: u64,
    hwnd: usize,
    started: Instant,
    cursor: Option<windows::Win32::Foundation::POINT>,
}

impl Probe {
    fn current(&self) -> bool {
        self.serial == TRIGGER.load(Ordering::SeqCst) && self.hwnd == foreground()
    }
}

type Capture = windows_uia::WindowsUiaCapture;
type ProbeResult = (Instant, Option<Capture>);
type Work = (Probe, mpsc::Sender<ProbeResult>);

// One UIA provider may be blocked in COM. Keep only the newest waiting request,
// and never block the shortcut thread on the previous provider.
fn start_probe(serial: u64, hwnd: usize) -> (Probe, mpsc::Receiver<ProbeResult>) {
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
    let mut cursor = Default::default();
    let probe = Probe {
        serial,
        hwnd,
        started: Instant::now(),
        cursor: unsafe { windows::Win32::UI::WindowsAndMessaging::GetCursorPos(&mut cursor) }
            .ok()
            .map(|_| cursor),
    };
    if let Ok(mut next) = NEXT.lock() {
        *next = Some((probe, tx));
        let _ = wake.try_send(());
    }
    (probe, rx)
}

fn retire_probe(app: &AppHandle, serial: u64) {
    let id = SESSION.lock().ok().and_then(|s| {
        s.current
            .as_ref()
            .filter(|task| task.probe == Some(serial))
            .map(|task| task.id)
    });
    if let Some(id) = id.and_then(|id| dismiss(Some(id))) {
        if let Ok(window) = pinned_cards::active_overlay_window(app) {
            let _ = window.hide();
            let _ = window.emit_to(window.label(), "readray://hidden", id);
        }
    }
}

fn resolve_probe(app: &AppHandle, mut probe: Probe, mut rx: mpsc::Receiver<ProbeResult>) {
    let released = Instant::now();
    let mut shown = false;
    let hwnd = probe.hwnd;
    let empty = || Capture {
        hwnd,
        ..Default::default()
    };
    let capture = loop {
        if !probe.current() {
            break None;
        }
        // 长按快捷键期间页面可能已滚动。仅在结果早于松键一个探测周期时重新读取一次。
        let remaining = CAPTURE_LIMIT.saturating_sub(probe.started.elapsed());
        match rx.recv_timeout(remaining.min(Duration::from_millis(8))) {
            Ok((at, Some(_))) if released.saturating_duration_since(at) > PROBE_DELAY => {
                (probe, rx) = start_probe(probe.serial, probe.hwnd);
                continue;
            }
            Ok((_, Some(value))) => break Some(value),
            Ok((_, None)) if probe.started.elapsed() < CAPTURE_LIMIT => break None,
            Err(mpsc::RecvTimeoutError::Timeout) if probe.started.elapsed() < CAPTURE_LIMIT => {}
            _ => break Some(empty()),
        }
        if !shown && released.elapsed() >= PROBE_DELAY {
            shown = true;
            let owner = app.clone();
            let _ = app.run_on_main_thread(move || {
                if probe.current() {
                    let _ = dispatch(
                        &owner,
                        Capture {
                            hwnd: probe.hwnd,
                            ..Default::default()
                        },
                        Entry::Probing,
                        Some(probe),
                    );
                }
            });
        }
    };
    let owner = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(value) = capture.filter(|_| probe.current()) {
            if dispatch(&owner, value, Entry::Selection, Some(probe)).is_ok() {
                return;
            }
        }
        if shown {
            retire_probe(&owner, probe.serial);
        }
    });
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
                            pending = Some(start_probe(serial, hwnd));
                        }
                    }
                    ShortcutPhase::Released => {
                        if let Some((probe, rx)) = pending.take() {
                            if probe.serial == serial {
                                resolve_probe(&app, probe, rx);
                            }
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
    let (id, promoted) = {
        let mut state = SESSION.lock().map_err(tauri_err)?;
        let result = state.publish(
            input,
            anchor.clone(),
            capture.hwnd,
            entry,
            probe.map(|p| p.serial),
        );
        state.current.as_mut().unwrap().editor = capture.editor;
        result
    };
    let prepare = if promoted {
        Ok(())
    } else {
        overlay::show_anchored_measurement_window(&window, &anchor)
    };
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
    fixed: bool,
    editor: bool,
}

// 新建的 WebView 可能尚未订阅事件，挂载时也可取回最后一次选区。
#[tauri::command]
pub fn take_selection(window: WebviewWindow) -> Result<Option<Ticket>, String> {
    pinned_cards::ensure_active_overlay_window(&window)?;
    let fixed = crate::capture::has_fixed();
    let mut state = SESSION.lock().map_err(tauri_err)?;
    Ok(state.current.as_mut().filter(|s| s.pending).map(|s| {
        s.pending = false;
        Ticket {
            id: s.id,
            entry: s.entry,
            fixed,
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
) -> Result<Translation, String> {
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
        if let Some(card) = session.cached(&input) {
            return Ok(Translation {
                card,
                target_language: input.direction()?.target(),
            });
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
    let target_language = input.direction()?.target();
    session.commit(label, id, revision, input, card.clone())?;
    Ok(Translation {
        card,
        target_language,
    })
}

#[tauri::command]
pub async fn read_image(
    window: WebviewWindow,
    id: u64,
    revision: u64,
    image: String,
    mode: crate::vision::Mode,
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
        crate::vision::read(&image, mode, target_language, &key),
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
    fn probe_promotes_once_only_for_the_original_window_and_trigger() {
        let mut state = Session::default();
        let (id, promoted) = state.publish(input(""), rect(), 9, Entry::Probing, Some(1));
        assert!(!promoted);
        assert!(state.active(id).unwrap().placement(false).is_err());
        state.current.as_mut().unwrap().pending = false;
        let (finished, promoted) = state.publish(
            input("actual"),
            ScreenRect { y: 120., ..rect() },
            9,
            Entry::Selection,
            Some(1),
        );
        assert!(promoted && finished == id);
        let task = state.active(id).unwrap();
        assert!(task.pending && task.probe.is_none() && matches!(task.entry, Entry::Selection));
        assert_eq!(task.input.query_text, "bank");
        assert!(task.placement(true).is_err());
        assert_eq!(task.placement(false).unwrap().0.y, 120.);
        let (other, _) = state.publish(input(""), rect(), 9, Entry::Probing, Some(2));
        let (next, promoted) = state.publish(input("new"), rect(), 9, Entry::Selection, Some(3));
        assert!(next > other && !promoted);
        let (last, _) = state.publish(input(""), rect(), 9, Entry::Probing, Some(4));
        let (tools, promoted) = state.publish(input(""), rect(), 9, Entry::Tools, Some(4));
        assert!(last == tools && promoted);
        let (old, _) = state.publish(input(""), rect(), 9, Entry::Probing, Some(5));
        let (new, promoted) = state.publish(input(""), rect(), 10, Entry::Tools, Some(5));
        assert!(new != old && !promoted);
    }

    #[test]
    fn drag_stays_with_one_query_even_when_the_word_is_repeated_or_pinned() {
        let mut state = Session::default();
        let id = state.replace(input("same"), rect(), 9);
        state.task("overlay", id).unwrap().dragged = Some(ScreenRect { x: -950., ..rect() });
        state.advance("overlay", id, 1, None).unwrap();
        let (position, moved) = state.active(id).unwrap().placement(false).unwrap();
        assert!(moved && position.x == -950.);
        let next = state.replace(input("same"), ScreenRect { x: 240., ..rect() }, 9);
        assert!(state.task("overlay", id).is_err());
        let (position, moved) = state.active(next).unwrap().placement(false).unwrap();
        assert!(!moved && position.x == 240.);

        state.task("overlay", next).unwrap().dragged = Some(ScreenRect { y: 520., ..rect() });
        state
            .pinned
            .insert("overlay".into(), state.current.take().unwrap());
        let other = state.replace(input("same"), rect(), 9);
        assert!(!state.active(other).unwrap().placement(false).unwrap().1);
        assert_eq!(
            state
                .task("overlay", next)
                .unwrap()
                .placement(false)
                .unwrap()
                .0
                .y,
            520.
        );
    }

    #[test]
    fn pinned_and_active_completions_do_not_duplicate_cache_entries() {
        let mut state = Session::default();
        let id = state.replace(input("same"), rect(), 1);
        state
            .pinned
            .insert("pin".to_owned(), state.current.take().unwrap());
        let next = state.replace(input("same"), rect(), 2);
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
        let old = state.replace(input("old"), rect(), 1);
        let (handle, _registration) = AbortHandle::new_pair();
        state.current.as_mut().unwrap().request = Some(handle.clone());
        let new = state.replace(input("new"), rect(), 2);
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
            let id = state.replace(input(&i.to_string()), rect(), 1);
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
        let id = state.replace(key.clone(), rect(), 1);
        state.commit("one", id, 0, key.clone(), card()).unwrap();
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
        assert!(state.cached(&key).is_some());
    }

    #[test]
    fn newer_request_back_and_pin_are_isolated() {
        let mut state = Session::default();
        let id = state.replace(input("a"), rect(), 1);
        let (a, _) = AbortHandle::new_pair();
        state.advance("one", id, 1, Some(a.clone())).unwrap();
        state.advance("one", id, 2, None).unwrap();
        assert!(a.is_aborted());
        assert!(state.advance("one", id, 1, None).is_err());
        assert!(state.commit("one", id, 1, input("late"), card()).is_err());
        let task = state.current.take().unwrap();
        state.pinned.insert("one".into(), task);
        let next = state.replace(input("b"), rect(), 2);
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
