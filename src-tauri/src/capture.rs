use crate::{overlay, pinned_cards, selection, tauri_err, vision, windows_uia::ScreenRect};
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{Manager, WebviewWindow};
use windows::Win32::{
    Foundation::HWND,
    Graphics::{Dwm::DwmFlush, Gdi::*},
    UI::WindowsAndMessaging::{
        SetWindowPos, ShowWindow, HWND_TOPMOST, SWP_NOACTIVATE, SW_HIDE, SW_SHOWNOACTIVATE,
    },
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Area {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

// Only geometry is retained for an explicitly saved region. Never retain pixel data here.
static FIXED: Mutex<Option<(Area, Vec<Area>)>> = Mutex::new(None);
static LAST: Mutex<Option<(u64, Area, Vec<Area>)>> = Mutex::new(None);

fn screens(window: &WebviewWindow) -> Result<Vec<Area>, String> {
    let mut list: Vec<_> = window
        .available_monitors()
        .map_err(tauri_err)?
        .iter()
        .map(|m| Area {
            x: m.position().x,
            y: m.position().y,
            width: m.size().width as i32,
            height: m.size().height as i32,
        })
        .collect();
    list.sort_by_key(|r| (r.x, r.y));
    if list.is_empty() {
        return Err("无法确定显示器范围。".into());
    }
    Ok(list)
}

fn bounds(list: &[Area]) -> Area {
    let x = list.iter().map(|a| a.x).min().unwrap();
    let y = list.iter().map(|a| a.y).min().unwrap();
    Area {
        x,
        y,
        width: list.iter().map(|a| a.x + a.width).max().unwrap() - x,
        height: list.iter().map(|a| a.y + a.height).max().unwrap() - y,
    }
}

fn region(desktop: Area, points: [f64; 4]) -> Result<Area, String> {
    if !points
        .iter()
        .all(|p| p.is_finite() && (0.0..=1.0).contains(p))
    {
        return Err("选区超出屏幕范围。".into());
    }
    // Client coordinates are fractions of the *same* full desktop WebView.
    // Multiplying each monitor by its DPI again would shift selections on mixed-DPI desktops.
    let [x, y, r, b] = points;
    let px = |p: f64| desktop.x + (p * f64::from(desktop.width)).round() as i32;
    let py = |p: f64| desktop.y + (p * f64::from(desktop.height)).round() as i32;
    let area = Area {
        x: px(x.min(r)),
        y: py(y.min(b)),
        width: (px(r) - px(x)).abs(),
        height: (py(b) - py(y)).abs(),
    };
    vision::check_size(area.width as u32, area.height as u32)?;
    Ok(area)
}

pub fn has_fixed() -> bool {
    FIXED.lock().is_ok_and(|fixed| fixed.is_some())
}

#[tauri::command]
pub fn remember_region(window: WebviewWindow, id: u64, enabled: bool) -> Result<(), String> {
    pinned_cards::ensure_active_overlay_window(&window)?;
    selection::anchor(id)?;
    let saved = if enabled {
        let last = LAST.lock().map_err(tauri_err)?;
        let (_, area, layout) = last
            .as_ref()
            .filter(|v| v.0 == id)
            .ok_or("请先框选区域。")?;
        Some((*area, layout.clone()))
    } else {
        None
    };
    *FIXED.lock().map_err(tauri_err)? = saved;
    Ok(())
}

#[tauri::command]
pub fn begin_capture(window: WebviewWindow, id: u64) -> Result<Area, String> {
    pinned_cards::ensure_active_overlay_window(&window)?;
    selection::anchor(id)?;
    selection::set_editing(id, false)?;
    let area = bounds(&screens(&window)?);
    overlay::set_native_window_opacity(&window, 0)?;
    let hwnd = window.hwnd().map_err(tauri_err)?;
    // A move to another DPI may apply a suggested rectangle. Enforce physical bounds afterwards.
    for _ in 0..2 {
        unsafe {
            SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                area.x,
                area.y,
                area.width,
                area.height,
                SWP_NOACTIVATE,
            )
        }
        .map_err(tauri_err)?;
    }
    window.set_ignore_cursor_events(false).map_err(tauri_err)?;
    window.show().map_err(tauri_err)?;
    window.set_focus().map_err(tauri_err)?;
    overlay::set_native_window_opacity(&window, 255)?;
    Ok(area)
}

#[tauri::command]
pub fn grab_region(
    window: WebviewWindow,
    id: u64,
    desktop: Option<Area>,
    points: Option<[f64; 4]>,
) -> Result<tauri::ipc::Response, String> {
    pinned_cards::ensure_active_overlay_window(&window)?;
    selection::anchor(id)?;
    let layout = screens(&window)?;
    let area = if let (Some(desktop), Some(points)) = (desktop, points) {
        let pos = window.inner_position().map_err(tauri_err)?;
        let size = window.inner_size().map_err(tauri_err)?;
        if desktop != bounds(&layout)
            || (pos.x, pos.y, size.width as i32, size.height as i32)
                != (desktop.x, desktop.y, desktop.width, desktop.height)
        {
            return Err("屏幕布局已变化，请重新框选。".into());
        }
        region(desktop, points)?
    } else if points.is_none() && desktop.is_none() {
        FIXED
            .lock()
            .map_err(tauri_err)?
            .as_ref()
            .filter(|(_, monitors)| *monitors == layout)
            .map(|(a, _)| *a)
            .ok_or("没有可用的固定区域，请重新框选。")?
    } else {
        return Err("请重新框选。".into());
    };

    overlay::set_native_window_opacity(&window, 0)?;
    window.set_ignore_cursor_events(true).map_err(tauri_err)?;
    let mut hidden = HiddenWindows(Vec::new());
    for other in window.app_handle().webview_windows().into_values() {
        if other.label() != window.label()
            && other.is_visible().map_err(tauri_err)?
            && !other.is_minimized().map_err(tauri_err)?
        {
            let hwnd = other.hwnd().map_err(tauri_err)?;
            if unsafe { ShowWindow(hwnd, SW_HIDE) }.as_bool() {
                hidden.0.push(hwnd);
            }
        }
    }
    unsafe { DwmFlush() }.map_err(|_| "无法隐藏浮层，请重新截图。")?;
    selection::anchor(id)?;
    let pixels = read_pixels(area)?;
    drop(hidden);
    selection::move_anchor(
        id,
        ScreenRect {
            x: area.x.into(),
            y: area.y.into(),
            width: area.width.into(),
            height: area.height.into(),
        },
    )?;
    *LAST.lock().map_err(tauri_err)? = Some((id, area, layout));
    Ok(tauri::ipc::Response::new(pixels))
}

struct HiddenWindows(Vec<HWND>);
impl Drop for HiddenWindows {
    fn drop(&mut self) {
        for hwnd in self.0.iter().rev() {
            unsafe {
                let _ = ShowWindow(*hwnd, SW_SHOWNOACTIVATE);
            }
        }
    }
}

// The bitmap and the IPC buffer contain only the rectangle, never a full desktop snapshot.
fn read_pixels(area: Area) -> Result<Vec<u8>, String> {
    let Area {
        x,
        y,
        width,
        height,
    } = area;
    vision::check_size(width as u32, height as u32)?;
    let mut bytes = vec![0u8; 8 + (width * height * 4) as usize];
    bytes[..4].copy_from_slice(&width.to_le_bytes());
    bytes[4..8].copy_from_slice(&height.to_le_bytes());
    let pixels = &mut bytes[8..];
    unsafe {
        let screen = GetDC(None);
        if screen.is_invalid() {
            return Err("无法访问屏幕。".into());
        }
        let memory = CreateCompatibleDC(Some(screen));
        let bitmap = CreateCompatibleBitmap(screen, width, height);
        let success = !memory.is_invalid() && !bitmap.is_invalid() && {
            let old = SelectObject(memory, bitmap.into());
            let copied = !old.is_invalid()
                && BitBlt(
                    memory,
                    0,
                    0,
                    width,
                    height,
                    Some(screen),
                    x,
                    y,
                    SRCCOPY | CAPTUREBLT,
                )
                .is_ok();
            let _ = SelectObject(memory, old);
            let mut info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: width,
                    biHeight: -height,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            copied
                && GetDIBits(
                    memory,
                    bitmap,
                    0,
                    height as u32,
                    Some(pixels.as_mut_ptr().cast()),
                    &mut info,
                    DIB_RGB_COLORS,
                ) == height
        };
        let _ = DeleteDC(memory);
        let _ = DeleteObject(bitmap.into());
        ReleaseDC(None, screen);
        if !success {
            return Err("无法截取该区域，请重新框选。".into());
        }
    }
    for pixel in pixels.chunks_exact_mut(4) {
        pixel.swap(0, 2);
        pixel[3] = 255;
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mixed_dpi_negative_origin_reverse_and_edges() {
        let left = Area {
            x: -1920,
            y: -180,
            width: 1920,
            height: 1080,
        };
        let right = Area {
            x: 0,
            y: 0,
            width: 2560,
            height: 1440,
        };
        let desktop = bounds(&[right, left]);
        assert_eq!(
            desktop,
            Area {
                x: -1920,
                y: -180,
                width: 4480,
                height: 1620
            }
        );
        assert_eq!(
            region(desktop, [1., 1., 1920. / 4480., 180. / 1620.]).unwrap(),
            right
        );
        assert_eq!(
            region(desktop, [0., 0., 1920. / 4480., 1080. / 1620.]).unwrap(),
            left
        );
        assert_eq!(region(desktop, [0.4, 0., 0.5, 0.5]).unwrap().x, -128);
        assert!(region(desktop, [0., 0., 0., 1.]).is_err());
        assert!(region(desktop, [f64::NAN, 0., 1., 1.]).is_err());
        assert!(region(desktop, [-0.01, 0., 1., 1.]).is_err());
    }
}
