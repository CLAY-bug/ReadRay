use crate::{app_icon, tauri_err};
use tauri::menu::MenuBuilder;
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};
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

pub fn setup_tray(app: &tauri::App) -> Result<(), String> {
    let menu = MenuBuilder::new(app)
        .text("capture", "截图翻译")
        .text("input", "输入或粘贴")
        .separator()
        .text("settings", "设置")
        .text("exit", "退出 ReadRay")
        .build()
        .map_err(tauri_err)?;
    TrayIconBuilder::with_id(app_icon::TRAY_ID)
        .icon(app_icon::get_app_icon(app.handle().clone()).tray_image(app.handle()))
        .tooltip("ReadRay · 划词翻译")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "capture" => crate::selection::launch(app, crate::selection::Entry::Capture),
            "input" => crate::selection::launch(app, crate::selection::Entry::Input),
            "settings" => show_settings(app),
            "exit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                show_settings(tray.app_handle());
            }
        })
        .build(app)
        .map_err(tauri_err)?;
    Ok(())
}
