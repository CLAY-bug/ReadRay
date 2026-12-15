use crate::{app_icon, overlay, selection, tauri_err, windows_uia::ScreenRect};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, LogicalSize, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

#[path = "tray_popup.rs"]
mod tray_popup;

pub const TRAY_MENU: &str = "tray-menu";
const TRAY_TOOLTIP: &str = "ReadRay · 划词翻译";
// 四行各 32px，分隔区 10px，上下各 6px。
const TRAY_SIZE: LogicalSize<f64> = LogicalSize::new(152., 150.);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ShortcutPhase {
    Pressed,
    Released,
}

// 设置页是独立的内容窗口，和截图遮罩、翻译浮窗属于同一进程。
pub(crate) fn settings_hwnd(app: &AppHandle) -> Option<usize> {
    let window = app.get_webview_window("settings")?;
    window.hwnd().ok().map(|hwnd| hwnd.0 as usize)
}

#[tauri::command]
pub async fn open_settings(app: AppHandle) -> Result<(), String> {
    let window = if let Some(window) = app.get_webview_window("settings") {
        window
    } else {
        let window = WebviewWindowBuilder::new(
            &app,
            "settings",
            WebviewUrl::App("index.html?view=settings".into()),
        )
        .title("ReadRay · 设置")
        .devtools(false)
        .decorations(false)
        .shadow(true)
        .resizable(false)
        .maximizable(false)
        .background_color(tauri::window::Color(34, 41, 54, 255))
        .inner_size(894.0, 614.0)
        .center()
        .visible(false)
        .build()
        .map_err(tauri_err)?;
        let _ = app_icon::get_app_icon(app.clone()).apply_window(&window);
        // SetWindowSubclass 必须在创建设置窗口的 UI 线程上安装。
        let owner = app.clone();
        app.run_on_main_thread(move || {
            if let Err(e) =
                crate::advanced_shortcuts::install_webview_accelerator_recording(&owner, "settings")
            {
                eprintln!("快捷键录制将仅使用键盘钩子：{e}");
            }
        })
        .map_err(tauri_err)?;
        window
    };
    window.unminimize().map_err(tauri_err)?;
    window.show().map_err(tauri_err)?;
    window.set_focus().map_err(tauri_err)
}

pub fn show_settings(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = open_settings(app).await {
            eprintln!("无法打开设置：{e}");
        }
    });
}

fn show_tray_menu(app: &AppHandle, x: f64, y: f64) -> Result<(), String> {
    let menu = app.get_webview_window(TRAY_MENU).ok_or("托盘菜单不可用")?;
    // 托盘事件使用物理坐标，沿用浮窗的跨屏缩放和工作区边界处理。
    overlay::place_anchored_overlay_window(
        &menu,
        TRAY_SIZE,
        &ScreenRect {
            x,
            y,
            width: 0.,
            height: 0.,
        },
        false,
        None,
        false,
    )?;
    // Windows 隐藏图标区会延迟显示悬停提示，遮住菜单底部的设置和退出。
    if let Some(tray) = app.tray_by_id(app_icon::TRAY_ID) {
        let _ = tray.set_tooltip(None::<&str>);
    }
    if let Err(error) = tray_popup::show(&menu) {
        let _ = hide_tray_menu(app);
        return Err(error);
    }
    Ok(())
}

pub fn hide_tray_menu(app: &AppHandle) -> Result<(), String> {
    let menu = app.get_webview_window(TRAY_MENU).ok_or("托盘菜单不可用")?;
    let hidden = tray_popup::hide(&menu);
    if let Some(tray) = app.tray_by_id(app_icon::TRAY_ID) {
        let _ = tray.set_tooltip(Some(TRAY_TOOLTIP));
    }
    hidden
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TrayAction {
    Capture,
    Input,
    Settings,
    Exit,
    Dismiss,
}

#[tauri::command]
pub fn tray_action(window: WebviewWindow, action: TrayAction) -> Result<(), String> {
    if window.label() != TRAY_MENU {
        return Err("仅限托盘菜单操作。".into());
    }
    if !window.is_visible().map_err(tauri_err)? {
        return Ok(());
    }
    let app = window.app_handle();
    hide_tray_menu(app)?;
    match action {
        TrayAction::Capture => selection::launch(app, selection::Entry::Capture),
        TrayAction::Input => selection::launch(app, selection::Entry::Input),
        TrayAction::Settings => show_settings(app),
        TrayAction::Exit => app.exit(0),
        TrayAction::Dismiss => {}
    }
    Ok(())
}

pub fn setup_tray(app: &tauri::App) -> Result<(), String> {
    // 创建 WebView 时可能处理其他窗口的 IPC，等图标和快捷键初始化后再预加载。
    let menu = WebviewWindowBuilder::new(
        app,
        TRAY_MENU,
        WebviewUrl::App("index.html?view=tray-menu".into()),
    )
    .title("ReadRay · 托盘菜单")
    .devtools(false)
    .inner_size(TRAY_SIZE.width, TRAY_SIZE.height)
    .disable_drag_drop_handler()
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .resizable(false)
    .skip_taskbar(true)
    .shadow(false)
    .focused(false)
    .visible(false)
    .build()
    .map_err(tauri_err)?;

    tray_popup::apply_material(&menu);

    TrayIconBuilder::with_id(app_icon::TRAY_ID)
        .icon(app_icon::get_app_icon(app.handle().clone()).tray_image(app.handle()))
        .tooltip(TRAY_TOOLTIP)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            let TrayIconEvent::Click {
                button,
                button_state: MouseButtonState::Up,
                position,
                ..
            } = event
            else {
                return;
            };
            let app = tray.app_handle();
            match button {
                MouseButton::Left => show_settings(app),
                MouseButton::Right => {
                    if let Err(e) = show_tray_menu(app, position.x, position.y) {
                        eprintln!("无法打开托盘菜单：{e}");
                    }
                }
                _ => {}
            }
        })
        .build(app)
        .map_err(tauri_err)?;
    Ok(())
}
