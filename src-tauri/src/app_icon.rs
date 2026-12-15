use serde::{Deserialize, Serialize};
use std::{fs, path::Path, sync::Mutex};
use tauri::{image::Image, AppHandle, Emitter, Manager, WebviewWindow};

use crate::{settings::ensure_settings, tauri_err};

#[cfg(windows)]
mod shell;

include!(concat!(env!("OUT_DIR"), "/app_icons.rs"));

pub(crate) const TRAY_ID: &str = "readray-focus";

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum AppIcon {
    #[default]
    Paper,
    Blue,
    Vermilion,
    Moon,
    Reader,
}

impl AppIcon {
    #[cfg(test)]
    const ALL: [Self; 5] = [
        Self::Paper,
        Self::Blue,
        Self::Vermilion,
        Self::Moon,
        Self::Reader,
    ];

    fn image(self, pixels: f64) -> Image<'static> {
        let sizes = match self {
            Self::Paper => PAPER,
            Self::Blue => BLUE,
            Self::Vermilion => VERMILION,
            Self::Moon => MOON,
            Self::Reader => READER,
        };
        sizes
            .iter()
            .find(|image| f64::from(image.width()) >= pixels.round())
            .unwrap_or_else(|| sizes.last().unwrap())
            .clone()
    }

    pub(crate) fn tray_image(self, app: &AppHandle) -> Image<'static> {
        let scale = app
            .primary_monitor()
            .ok()
            .flatten()
            .map_or(1.0, |m| m.scale_factor());
        self.image(16.0 * scale)
    }

    pub(crate) fn apply_window(self, window: &WebviewWindow) -> tauri::Result<()> {
        window.set_icon(self.image(32.0 * window.scale_factor()?))?;
        #[cfg(windows)]
        if window.label() == "settings" {
            // Tao 的 set_window_icon 只更新 ICON_SMALL。任务栏也使用这个由窗口托管的高清句柄。
            let settings = window.clone();
            window.run_on_main_thread(move || {
                use windows::Win32::{
                    Foundation::{LPARAM, WPARAM},
                    UI::WindowsAndMessaging::{
                        SendMessageW, ICON_BIG, ICON_SMALL, WM_GETICON, WM_SETICON,
                    },
                };
                if let Ok(hwnd) = settings.hwnd() {
                    shell::apply_taskbar(settings.app_handle(), hwnd, self);
                    unsafe {
                        let icon =
                            SendMessageW(hwnd, WM_GETICON, Some(WPARAM(ICON_SMALL as usize)), None);
                        if icon.0 != 0 {
                            SendMessageW(
                                hwnd,
                                WM_SETICON,
                                Some(WPARAM(ICON_BIG as usize)),
                                Some(LPARAM(icon.0)),
                            );
                        }
                    }
                }
            })?;
        }
        Ok(())
    }
}

fn load(dir: &Path) -> AppIcon {
    fs::read(dir.join("app-icon.json"))
        .ok()
        .and_then(|data| serde_json::from_slice(&data).ok())
        .unwrap_or_default()
}

fn save(dir: &Path, icon: AppIcon) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;
    fs::write(dir.join("app-icon.json"), serde_json::to_vec(&icon)?)
}

pub(crate) fn initialize(app: &AppHandle) {
    let icon = app
        .path()
        .app_config_dir()
        .map(|dir| load(&dir))
        .unwrap_or_default();
    app.manage(Mutex::new(icon));
    #[cfg(windows)]
    shell::initialize(app, icon);
    if let Some(overlay) = app.get_webview_window("overlay") {
        let _ = icon.apply_window(&overlay);
    }
}

#[tauri::command]
pub(crate) fn get_app_icon(app: AppHandle) -> AppIcon {
    *app.state::<Mutex<AppIcon>>()
        .lock()
        .unwrap_or_else(|err| err.into_inner())
}

#[tauri::command]
pub(crate) fn set_app_icon(window: WebviewWindow, icon: AppIcon) -> Result<(), String> {
    ensure_settings(&window)?;
    let app = window.app_handle();
    let state = app.state::<Mutex<AppIcon>>();
    let mut current = state.try_lock().map_err(|_| "正在切换应用图标，请重试。")?;
    if *current == icon {
        return Ok(());
    }
    let dir = app.path().app_config_dir().map_err(tauri_err)?;
    let tray = app.tray_by_id(TRAY_ID).ok_or("找不到 ReadRay 托盘图标。")?;
    tray.set_icon(Some(icon.tray_image(app)))
        .map_err(|_| "无法更换托盘图标。")?;
    if let Err(message) = icon
        .apply_window(&window)
        .map_err(|_| "无法更换窗口图标。")
        .and_then(|_| save(&dir, icon).map_err(|_| "无法保存应用图标。"))
    {
        let _ = tray.set_icon(Some(current.tray_image(app)));
        let _ = current.apply_window(&window);
        return Err(message.into());
    }
    *current = icon;
    #[cfg(windows)]
    shell::sync_shortcuts(&window, icon);
    drop(current);
    for other in app
        .webview_windows()
        .values()
        .filter(|w| w.label() != window.label())
    {
        let _ = icon.apply_window(other);
    }
    let _ = app.emit("readray://app-icon-changed", icon);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_style_has_native_dpi_sizes_and_transparent_corners() {
        for size in [16, 20, 24, 32, 40, 48, 64, 96] {
            let mut images = std::collections::HashSet::new();
            for icon in AppIcon::ALL {
                let image = icon.image(size as f64);
                assert_eq!((image.width(), image.height()), (size, size));
                // 小尺寸的圆角经抗锯齿采样后，最外侧像素可能保留少量覆盖。
                let side = size as usize;
                for corner in [0, side - 1, side * (side - 1), side * side - 1] {
                    assert!(image.rgba()[corner * 4 + 3] < 32);
                }
                assert!(image.rgba()[side * (side / 2) * 4 + (side / 2) * 4 + 3] > 240);
                assert!(images.insert(image.rgba().to_vec()));
            }
        }
        assert_eq!(AppIcon::Moon.image(36.0).width(), 40);
        assert_eq!(AppIcon::Paper.image(128.0).width(), 96);
    }

    #[test]
    fn icon_round_trips_and_invalid_preferences_use_paper() {
        let dir = std::env::temp_dir().join(format!("readray-icon-test-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        assert_eq!(load(&dir), AppIcon::Paper);
        for icon in AppIcon::ALL {
            save(&dir, icon).unwrap();
            assert_eq!(load(&dir), icon);
        }
        let path = dir.join("app-icon.json");
        for value in [r#""unknown""#, "{"] {
            fs::write(&path, value).unwrap();
            assert_eq!(load(&dir), AppIcon::Paper);
        }
        fs::remove_file(path).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
