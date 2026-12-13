use crate::{pinned_cards, selection, tauri_err, windows_uia};
use tauri::{Emitter, LogicalSize, WebviewWindow};
use windows::Win32::UI::WindowsAndMessaging::{
    SetWindowPos, ShowWindow, SWP_NOACTIVATE, SWP_NOZORDER, SW_SHOWNOACTIVATE,
};

#[cfg(target_os = "windows")]
const ANCHORED_OVERLAY_GAP: f64 = 4.0;
#[cfg(target_os = "windows")]
const ANCHORED_OVERLAY_MARGIN: f64 = 8.0;
#[cfg(target_os = "windows")]
const ANCHORED_OVERLAY_MAX_HEIGHT_RATIO: f64 = 0.7;
#[cfg(target_os = "windows")]
const ANCHORED_OVERLAY_MIN_WIDTH: f64 = 120.0;
#[cfg(target_os = "windows")]
const ANCHORED_OVERLAY_MAX_WIDTH: f64 = 720.0;
#[cfg(target_os = "windows")]
const ANCHORED_OVERLAY_MIN_HEIGHT: f64 = 48.0;
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Placement {
    above: bool,
    max_height: f64,
}

#[cfg(target_os = "windows")]
fn place_anchored_overlay_window(
    window: &WebviewWindow,
    requested_size: LogicalSize<f64>,
    anchor_rect: &windows_uia::ScreenRect,
    moved: bool,
) -> Result<Placement, String> {
    let anchor_center_x = anchor_rect.x + anchor_rect.width / 2.0;
    let anchor_center_y = anchor_rect.y + anchor_rect.height / 2.0;
    let monitor = window
        .available_monitors()
        .map_err(tauri_err)?
        .into_iter()
        .find(|monitor| {
            let left = f64::from(monitor.position().x);
            let top = f64::from(monitor.position().y);
            let right = left + f64::from(monitor.size().width);
            let bottom = top + f64::from(monitor.size().height);

            anchor_center_x >= left
                && anchor_center_x < right
                && anchor_center_y >= top
                && anchor_center_y < bottom
        })
        .or_else(|| window.current_monitor().ok().flatten())
        .ok_or_else(|| "无法确定选区所在显示器。".to_string())?;

    let work_area = monitor.work_area();
    let scale_factor = monitor.scale_factor();
    let gap = ANCHORED_OVERLAY_GAP * scale_factor;
    let margin = ANCHORED_OVERLAY_MARGIN * scale_factor;
    let requested_width = requested_size
        .width
        .clamp(ANCHORED_OVERLAY_MIN_WIDTH, ANCHORED_OVERLAY_MAX_WIDTH)
        * scale_factor;
    let requested_height = requested_size.height.max(ANCHORED_OVERLAY_MIN_HEIGHT) * scale_factor;
    let max_width = (f64::from(work_area.size.width) - margin * 2.0).max(1.0);
    let max_height =
        (f64::from(work_area.size.height) * ANCHORED_OVERLAY_MAX_HEIGHT_RATIO).max(1.0);
    let width = requested_width.min(max_width).round().max(1.0) as u32;
    let height = requested_height.min(max_height).round().max(1.0) as u32;

    let work_left = f64::from(work_area.position.x);
    let work_top = f64::from(work_area.position.y);
    let work_right = work_left + f64::from(work_area.size.width);
    let work_bottom = work_top + f64::from(work_area.size.height);
    let max_x = (work_right - f64::from(width) - margin).max(work_left + margin);
    let x = (anchor_center_x - f64::from(width) / 2.0).clamp(work_left + margin, max_x);

    let preferred_bottom = anchor_rect.y + anchor_rect.height + gap;
    let preferred_top = anchor_rect.y - gap - f64::from(height);
    // Choose the same side for the capsule and the expanded result.
    let above = !moved && anchor_center_y > (work_top + work_bottom) / 2.;
    let (x, y) = if moved {
        (
            anchor_rect.x.clamp(work_left + margin, max_x),
            anchor_rect.y,
        )
    } else {
        (
            x,
            if above {
                preferred_top
            } else {
                preferred_bottom
            },
        )
    };
    let y = y.clamp(
        work_top + margin,
        (work_bottom - f64::from(height) - margin).max(work_top + margin),
    );
    let hwnd = window.hwnd().map_err(tauri_err)?;
    unsafe {
        SetWindowPos(
            hwnd,
            None,
            x.round() as i32,
            y.round() as i32,
            width as i32,
            height as i32,
            SWP_NOACTIVATE | SWP_NOZORDER,
        )
    }
    .map_err(tauri_err)?;
    Ok(Placement {
        above,
        max_height: max_height / scale_factor,
    })
}

#[cfg(target_os = "windows")]
pub(crate) fn set_native_window_opacity(window: &WebviewWindow, alpha: u8) -> Result<(), String> {
    use windows::Win32::Foundation::{GetLastError, SetLastError, COLORREF, WIN32_ERROR};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetLayeredWindowAttributes, SetWindowLongPtrW, GWL_EXSTYLE, LWA_ALPHA,
        WS_EX_LAYERED,
    };

    let hwnd = window.hwnd().map_err(tauri_err)?;
    unsafe {
        let current_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        if current_style & WS_EX_LAYERED.0 as isize == 0 {
            SetLastError(WIN32_ERROR(0));
            let previous_style =
                SetWindowLongPtrW(hwnd, GWL_EXSTYLE, current_style | WS_EX_LAYERED.0 as isize);
            let error = GetLastError();
            if previous_style == 0 && error != WIN32_ERROR(0) {
                return Err(format!("无法启用 overlay 原生透明度：{}", error.0));
            }
        }
        SetLayeredWindowAttributes(hwnd, COLORREF(0), alpha, LWA_ALPHA).map_err(tauri_err)
    }
}

#[cfg(target_os = "windows")]
pub fn show_anchored_measurement_window(
    window: &WebviewWindow,
    anchor_rect: &windows_uia::ScreenRect,
) -> Result<(), String> {
    set_native_window_opacity(window, 0)?;
    place_anchored_overlay_window(
        window,
        LogicalSize::new(ANCHORED_OVERLAY_MIN_WIDTH, ANCHORED_OVERLAY_MIN_HEIGHT),
        anchor_rect,
        false,
    )?;
    window.set_always_on_top(true).map_err(tauri_err)?;
    window.set_ignore_cursor_events(true).map_err(tauri_err)?;
    unsafe {
        let _ = ShowWindow(window.hwnd().map_err(tauri_err)?, SW_SHOWNOACTIVATE);
    }
    Ok(())
}

#[tauri::command]
pub fn present_overlay(
    window: WebviewWindow,
    id: u64,
    width: f64,
    height: f64,
    editing: bool,
    moved: bool,
    probing: bool,
) -> Result<Placement, String> {
    let pinned = pinned_cards::is_pinned_card_window(window.label());
    let selection_anchor = if pinned {
        None
    } else {
        pinned_cards::ensure_active_overlay_window(&window)?;
        Some(selection::presentation_anchor(id, probing)?)
    };
    if !width.is_finite() || !height.is_finite() || width <= 0.0 || height <= 0.0 {
        return Err("卡片尺寸无效。".into());
    }
    let anchor = if let Some(anchor) = selection_anchor.filter(|_| !moved) {
        anchor
    } else {
        let pos = window.outer_position().map_err(tauri_err)?;
        windows_uia::ScreenRect {
            x: pos.x.into(),
            y: pos.y.into(),
            width: 1.,
            height: 1.,
        }
    };
    let placement = place_anchored_overlay_window(
        &window,
        LogicalSize::new(width, height),
        &anchor,
        pinned || moved,
    )?;
    if !pinned {
        // The source must remain foreground until UIA has finished reading.
        if probing {
            set_native_window_opacity(&window, u8::MAX)?;
            return Ok(placement);
        }
        let was_editing = selection::set_editing(id, editing)?;
        window.set_ignore_cursor_events(false).map_err(tauri_err)?;
        set_native_window_opacity(&window, u8::MAX)?;
        if !window.is_visible().map_err(tauri_err)? {
            window.show().map_err(tauri_err)?;
        }
        if !(editing && was_editing || window.is_focused().map_err(tauri_err)?) {
            window.set_focus().map_err(tauri_err)?;
        }
    }
    Ok(placement)
}

#[tauri::command]
pub fn hide_overlay(window: WebviewWindow, id: u64) -> Result<(), String> {
    pinned_cards::ensure_active_overlay_window(&window)?;
    if selection::dismiss(Some(id)).is_some() {
        crate::speech::detach(window.label());
        window.hide().map_err(tauri_err)?;
    }
    Ok(())
}

pub fn dismiss_window(window: &tauri::Window) {
    if let Some(id) = selection::dismiss(None) {
        crate::speech::detach(window.label());
        let _ = window.hide();
        let _ = window.emit_to(window.label(), "readray://hidden", id);
    }
}
