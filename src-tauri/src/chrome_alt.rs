//! Keep Chrome's Alt menu shortcut out of a double-left-Alt lookup.
//! Only a bare physical release can be masked. Never delay Alt-down or any chord.
use std::time::Duration;
use windows::core::PWSTR;
use windows::Win32::{
    Foundation::{CloseHandle, HWND, LPARAM, WPARAM},
    System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    },
    UI::{
        Input::KeyboardAndMouse::{
            GetLastInputInfo, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT,
            KEYEVENTF_KEYUP, LASTINPUTINFO, VIRTUAL_KEY, VK_LMENU,
        },
        WindowsAndMessaging::{
            GetClassNameW, GetForegroundWindow, GetWindowThreadProcessId, KillTimer, PostMessageW,
            SetTimer, KBDLLHOOKSTRUCT, SC_KEYMENU, WM_SYSCOMMAND,
        },
    },
};

pub(super) fn foreground() -> usize {
    unsafe { GetForegroundWindow() }.0 as usize
}

fn is_chrome(window: HWND) -> bool {
    // Chromium's window class is shared by Edge, Electron and WebView2.
    let mut class = [0u16; 64];
    let n = unsafe { GetClassNameW(window, &mut class) };
    if n <= 0
        || !class[..n as usize]
            .iter()
            .copied()
            .eq("Chrome_WidgetWin_1".encode_utf16())
    {
        return false;
    }
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(window, Some(&mut pid)) };
    let Ok(process) = (unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) })
    else {
        return false;
    };
    let mut path = [0u16; 1024];
    let mut len = path.len() as u32;
    let result = unsafe {
        let result = QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_WIN32,
            PWSTR(path.as_mut_ptr()),
            &mut len,
        );
        let _ = CloseHandle(process);
        result
    };
    result.is_ok() && chrome_executable(&String::from_utf16_lossy(&path[..len as usize]))
}

fn chrome_executable(path: &str) -> bool {
    path.rsplit('\\')
        .next()
        .is_some_and(|name| name.eq_ignore_ascii_case("chrome.exe"))
}

// Windows turns an isolated Alt-up into SC_KEYMENU. Pair an unassigned,
// non-text key with the release so Alt never stays logically down. These
// injected events are ignored by ReadRay's own low-level listener.
const MASK: VIRTUAL_KEY = VIRTUAL_KEY(0xE8);

fn release_sequence(input: &KBDLLHOOKSTRUCT) -> [INPUT; 3] {
    let key = |vk, scan, flags| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: scan,
                dwFlags: flags,
                time: input.time,
                dwExtraInfo: 0,
            },
        },
    };
    [
        key(MASK, 0, Default::default()),
        key(MASK, 0, KEYEVENTF_KEYUP),
        key(VK_LMENU, input.scanCode as u16, KEYEVENTF_KEYUP),
    ]
}

#[derive(Clone, Copy)]
struct PendingMenu {
    window: usize,
    timer: usize,
    released: u32,
}

impl PendingMenu {
    fn may_focus(self, timer: usize, window: usize, last_input: u32) -> bool {
        self.timer == timer && self.window == window && self.released == last_input
    }
}

#[derive(Default)]
pub(super) struct MenuGuard {
    source: usize,
    pending: Option<PendingMenu>,
    second_masked: bool,
}

impl MenuGuard {
    // Returns true when the double-tap tracker must also start over.
    pub(super) fn begin(&mut self, source: usize) -> bool {
        let changed = source != self.source;
        self.second_masked = self.pending.take().is_some() && !changed;
        self.source = source;
        changed
    }

    pub(super) fn release(
        &mut self,
        second: bool,
        time: u32,
        mask: impl FnOnce(usize, bool) -> Option<usize>,
    ) -> bool {
        // Do not swallow only half of a sequence if the first tap passed through.
        if self.source == 0 || (second && !self.second_masked) {
            return false;
        }
        let Some(timer) = mask(self.source, second) else {
            return false;
        };
        if !second {
            self.pending = Some(PendingMenu {
                window: self.source,
                timer,
                released: time,
            });
        }
        true
    }

    fn take_menu(&mut self, id: usize, window: usize, last_input: u32) -> Option<usize> {
        let menu = self.pending.filter(|p| p.timer == id)?;
        self.pending = None;
        menu.may_focus(id, window, last_input)
            .then_some(menu.window)
    }

    pub(super) fn on_timer(&mut self, id: usize) {
        let _ = unsafe { KillTimer(None, id) };
        let mut last = LASTINPUTINFO {
            cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
            dwTime: 0,
        };
        if !unsafe { GetLastInputInfo(&mut last) }.as_bool() {
            self.pending = self.pending.filter(|p| p.timer != id);
            return;
        }
        if let Some(window) = self.take_menu(id, foreground(), last.dwTime) {
            // Ask only the original Chrome window to perform its single-tap
            // menu action. No new Alt press, click, Escape or page shortcut.
            let _ = unsafe {
                PostMessageW(
                    Some(HWND(window as *mut _)),
                    WM_SYSCOMMAND,
                    WPARAM(SC_KEYMENU as usize),
                    LPARAM(0),
                )
            };
        }
    }
}

pub(super) fn mask_release(
    source: usize,
    second: bool,
    input: &KBDLLHOOKSTRUCT,
    interval: Duration,
) -> Option<usize> {
    let hwnd = HWND(source as *mut _);
    if hwnd.is_invalid() || source != foreground() || !is_chrome(hwnd) {
        return None;
    }
    let timer = if second {
        0
    } else {
        // A thread timer keeps all menu decisions on the hook thread.
        let id = unsafe { SetTimer(None, 0, interval.as_millis() as u32 + 1, None) };
        if id == 0 {
            return None;
        }
        id
    };
    let keys = release_sequence(input);
    if source != foreground()
        || unsafe { SendInput(&keys, std::mem::size_of::<INPUT>() as i32) } != keys.len() as u32
    {
        if timer != 0 {
            let _ = unsafe { KillTimer(None, timer) };
        }
        // UIPI or a failed injection: always pass through the physical release.
        return None;
    }
    Some(timer)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn first() -> MenuGuard {
        let mut guard = MenuGuard::default();
        guard.begin(11);
        assert!(guard.release(false, 100, |window, second| {
            assert_eq!(window, 11);
            assert!(!second);
            Some(7)
        }));
        guard
    }

    #[test]
    fn only_a_quiet_single_tap_may_focus_the_original_menu_once() {
        let mut guard = first();
        assert_eq!(guard.take_menu(6, 11, 100), None);
        assert_eq!(guard.take_menu(7, 11, 100), Some(11));
        assert_eq!(guard.take_menu(7, 11, 100), None);
        assert_eq!(first().take_menu(7, 12, 100), None);
        assert_eq!(first().take_menu(7, 11, 101), None);
        let mut guard = first();
        guard.begin(0); // Tab or any other key
        assert_eq!(guard.take_menu(7, 11, 100), None);
    }

    #[test]
    fn second_down_cancels_the_menu_even_if_held_past_the_timer() {
        let mut guard = first();
        assert!(!guard.begin(11));
        assert_eq!(guard.take_menu(7, 11, 100), None);
        assert!(guard.release(true, 600, |window, second| {
            assert_eq!(window, 11);
            assert!(second);
            Some(0)
        }));
        assert!(guard.pending.is_none());
    }

    #[test]
    fn another_window_or_unavailable_mask_cannot_steal_the_second_release() {
        let mut guard = first();
        assert!(guard.begin(12));
        assert!(!guard.release(true, 200, |_, _| panic!("wrong window")));
        assert!(!guard.release(false, 300, |_, _| None));
        guard.begin(12);
        assert!(!guard.release(true, 400, |_, _| panic!("unpaired mask")));
        assert!(guard.pending.is_none());
        assert!(chrome_executable(r"C:\Apps\Chrome.EXE"));
        for path in [
            r"C:\Apps\msedge.exe",
            "readray.exe",
            "notchrome.exe",
            "chrome.exe.bak",
        ] {
            assert!(!chrome_executable(path));
        }
    }

    #[test]
    fn mask_has_balanced_non_text_key_and_exactly_one_left_alt_release() {
        let original = KBDLLHOOKSTRUCT {
            vkCode: VK_LMENU.0.into(),
            scanCode: 0x38,
            time: 321,
            ..Default::default()
        };
        let keys = release_sequence(&original).map(|key| {
            assert_eq!(key.r#type, INPUT_KEYBOARD);
            let event = unsafe { key.Anonymous.ki };
            assert_eq!(event.time, 321);
            (
                event.wVk.0,
                event.wScan,
                event.dwFlags.contains(KEYEVENTF_KEYUP),
            )
        });
        assert_eq!(
            keys,
            [(0xe8, 0, false), (0xe8, 0, true), (0xa4, 0x38, true)]
        );
    }
}
