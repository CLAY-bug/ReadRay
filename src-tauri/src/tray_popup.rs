//! Windows 隐藏图标区失去前台焦点后，鼠标一移出就会收起。
//! 仅在从该面板弹出时保留它的焦点，直接从任务栏打开仍使用普通窗口焦点。
use crate::tauri_err;
use std::cell::RefCell;
use tauri::{Manager, WebviewWindow};
use windows::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
    Graphics::Dwm::{
        DwmSetWindowAttribute, DWMSBT_TRANSIENTWINDOW, DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE,
        DWMWA_SYSTEMBACKDROP_TYPE, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
    },
    UI::{
        Input::KeyboardAndMouse::{
            GetAsyncKeyState, VIRTUAL_KEY, VK_CONTROL, VK_DOWN, VK_END, VK_ESCAPE, VK_HOME,
            VK_LBUTTON, VK_LWIN, VK_MBUTTON, VK_MENU, VK_RBUTTON, VK_RETURN, VK_RWIN, VK_SHIFT,
            VK_SPACE, VK_TAB, VK_UP,
        },
        WindowsAndMessaging::{
            CallNextHookEx, GetClassNameW, GetCursorPos, GetForegroundWindow, GetWindowRect,
            IsWindowVisible, KillTimer, SetForegroundWindow, SetTimer, SetWindowPos,
            SetWindowsHookExW, ShowWindow, UnhookWindowsHookEx, HHOOK, HWND_TOPMOST,
            KBDLLHOOKSTRUCT, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, SW_HIDE,
            WH_KEYBOARD_LL, WM_KEYDOWN, WM_KEYUP,
        },
    },
};

pub(super) fn apply_material(menu: &WebviewWindow) {
    let Ok(hwnd) = menu.hwnd() else { return };
    // 旧系统不支持这些属性时仍有 WebView 的半透明主题底色。
    for (attr, value) in [
        (DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND.0 as u32),
        (DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE),
        (DWMWA_SYSTEMBACKDROP_TYPE, DWMSBT_TRANSIENTWINDOW.0 as u32),
    ] {
        unsafe {
            let _ = DwmSetWindowAttribute(
                hwnd,
                attr,
                std::ptr::from_ref(&value).cast(),
                size_of_val(&value) as u32,
            );
        }
    }
}

// 托盘事件、定时器和窗口命令都在窗口线程执行。仅在非激活菜单可见时生效。
struct Popup {
    menu: WebviewWindow,
    hwnd: HWND,
    overflow: HWND,
    timer: usize,
    keyboard: HHOOK,
    pending: Vec<&'static str>,
}

thread_local! {
    static POPUP: RefCell<Option<Popup>> = const { RefCell::new(None) };
}

impl Drop for Popup {
    fn drop(&mut self) {
        unsafe {
            let _ = KillTimer(Some(self.hwnd), self.timer);
            let _ = UnhookWindowsHookEx(self.keyboard);
        }
    }
}

fn pressed(key: VIRTUAL_KEY) -> bool {
    unsafe { GetAsyncKeyState(key.0.into()) < 0 }
}

fn outside_click(hwnd: HWND) -> bool {
    if ![VK_LBUTTON, VK_RBUTTON, VK_MBUTTON]
        .into_iter()
        .any(pressed)
    {
        return false;
    }
    let mut point = POINT::default();
    let mut rect = RECT::default();
    unsafe {
        GetCursorPos(&mut point).is_ok()
            && GetWindowRect(hwnd, &mut rect).is_ok()
            && (!(rect.left..rect.right).contains(&point.x)
                || !(rect.top..rect.bottom).contains(&point.y))
    }
}

unsafe extern "system" fn check_popup(hwnd: HWND, _: u32, timer: usize, _: u32) {
    let Some((menu, overflow, pending)) = POPUP.with_borrow_mut(|slot| {
        let state = slot
            .as_mut()
            .filter(|s| s.hwnd == hwnd && s.timer == timer)?;
        Some((
            state.menu.clone(),
            state.overflow,
            std::mem::take(&mut state.pending),
        ))
    }) else {
        return;
    };
    let active = unsafe { GetForegroundWindow() };
    if active == hwnd {
        // 点击菜单后由正常的失焦逻辑负责收起。
        POPUP.take();
    } else if active != overflow
        || !unsafe { IsWindowVisible(overflow) }.as_bool()
        || outside_click(hwnd)
    {
        let _ = super::hide_tray_menu(menu.app_handle());
    } else {
        for key in pending {
            let _ = menu.eval(format!(
                "window.dispatchEvent(new KeyboardEvent('keydown',{{key:'{key}'}}))"
            ));
        }
    }
}

// 焦点仍在系统托盘时只接管菜单导航，组合键继续传给系统。
// 回调只排队固定的导航指令，避免在键盘回调里调用 WebView。
unsafe extern "system" fn menu_key(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
    if code >= 0 && matches!(w.0 as u32, WM_KEYDOWN | WM_KEYUP) {
        let vk = VIRTUAL_KEY(unsafe { (*(l.0 as *const KBDLLHOOKSTRUCT)).vkCode } as u16);
        let key = match vk {
            VK_ESCAPE => "Escape",
            VK_DOWN => "ArrowDown",
            VK_UP => "ArrowUp",
            VK_TAB if pressed(VK_SHIFT) => "ArrowUp",
            VK_TAB => "ArrowDown",
            VK_HOME => "Home",
            VK_END => "End",
            VK_RETURN | VK_SPACE => "Enter",
            _ => return unsafe { CallNextHookEx(None, code, w, l) },
        };
        if ![VK_CONTROL, VK_MENU, VK_LWIN, VK_RWIN]
            .into_iter()
            .any(pressed)
            && POPUP.with_borrow_mut(|slot| {
                let Some(state) = slot else { return false };
                if unsafe { GetForegroundWindow() } != state.overflow {
                    return false;
                }
                if w.0 as u32 == WM_KEYDOWN {
                    state.pending.push(key);
                }
                true
            })
        {
            return LRESULT(1);
        }
    }
    unsafe { CallNextHookEx(None, code, w, l) }
}

fn watch_overflow(menu: &WebviewWindow, hwnd: HWND) -> bool {
    let overflow = unsafe { GetForegroundWindow() };
    let mut class = [0u16; 64];
    let length = unsafe { GetClassNameW(overflow, &mut class) };
    if !matches!(
        String::from_utf16_lossy(&class[..length as usize]).as_str(),
        "TopLevelWindowForOverflowXamlIsland" | "NotifyIconOverflowWindow"
    ) {
        return false;
    }
    let Ok(keyboard) = (unsafe { SetWindowsHookExW(WH_KEYBOARD_LL, Some(menu_key), None, 0) })
    else {
        return false;
    };
    let timer = unsafe { SetTimer(Some(hwnd), 0x5252544d, 25, Some(check_popup)) };
    if timer == 0 {
        unsafe {
            let _ = UnhookWindowsHookEx(keyboard);
        }
        return false;
    }
    POPUP.replace(Some(Popup {
        menu: menu.clone(),
        hwnd,
        overflow,
        timer,
        keyboard,
        pending: Vec::new(),
    }));
    true
}

pub(super) fn show(menu: &WebviewWindow) -> Result<(), String> {
    POPUP.take();
    let hwnd = menu.hwnd().map_err(tauri_err)?;
    let _ = menu.eval("window.dispatchEvent(new Event('tray-open'))");
    let keep_focus = watch_overflow(menu, hwnd);
    // 防止第一次按下鼠标时 Windows 激活同线程中预加载的翻译浮窗，
    // 令菜单在 WebView 收到 click 之前就失焦。
    menu.set_focusable(!keep_focus).map_err(tauri_err)?;
    // 同时提高 Z 序，避免图标位于第二行时菜单下半部分被系统面板挡住。
    unsafe {
        SetWindowPos(
            hwnd,
            Some(HWND_TOPMOST),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
        )
        .map_err(tauri_err)?;
        if !keep_focus {
            let _ = SetForegroundWindow(hwnd);
        }
    }
    Ok(())
}

pub(super) fn hide(menu: &WebviewWindow) -> Result<(), String> {
    POPUP.take();
    unsafe {
        let _ = ShowWindow(menu.hwnd().map_err(tauri_err)?, SW_HIDE);
    }
    Ok(())
}
