mod advanced_shortcuts;
mod app_icon;
mod capture;
mod deepseek_client;
mod deepseek_explanation;
mod desktop_lifecycle;
mod explanation;
mod language;
mod overlay;
mod pinned_cards;
mod secret_store;
mod selection;
mod settings;
mod speech;
mod updates;
mod vision;
mod vision_layout;
mod windows_uia;

use desktop_lifecycle::ShortcutPhase;
use tauri::{Manager, WindowEvent};
use tauri_plugin_global_shortcut::ShortcutState;

pub(crate) const DEEPSEEK_BASE_URL: &str = "https://api.deepseek.com";
pub(crate) const DEFAULT_DEEPSEEK_MODEL: &str = "deepseek-flash";
fn tauri_err(error: impl std::fmt::Display) -> String {
    error.to_string()
}

pub fn run() {
    #[cfg(debug_assertions)]
    {
        let project = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap();
        let _ = dotenvy::from_path(project.join(".env"));
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            desktop_lifecycle::show_settings(app)
        }))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updates::Updates::default())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, key, event| {
                    if settings::is_capture_key(app, key) {
                        match event.state() {
                            ShortcutState::Pressed => capture::prepare_web_content(),
                            ShortcutState::Released => {
                                selection::launch(app, selection::Entry::Capture);
                            }
                        }
                        return;
                    }
                    selection::handle_shortcut(
                        app,
                        match event.state() {
                            ShortcutState::Pressed => ShortcutPhase::Pressed,
                            ShortcutState::Released => ShortcutPhase::Released,
                        },
                    );
                })
                .build(),
        )
        .setup(|app| {
            app_icon::initialize(app.handle());
            let needs_setup = settings::initialize(app.handle());
            desktop_lifecycle::setup_tray(app).map_err(std::io::Error::other)?;
            if needs_setup {
                desktop_lifecycle::show_settings(app.handle());
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            let label = window.label();
            if matches!(event, WindowEvent::Destroyed) {
                speech::detach(label);
            }
            if label == desktop_lifecycle::TRAY_MENU {
                match event {
                    WindowEvent::Focused(false)
                        if !overlay::is_foreground(window)
                            && window.is_visible().unwrap_or(false) =>
                    {
                        let _ = desktop_lifecycle::hide_tray_menu(window.app_handle());
                    }
                    WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        let _ = desktop_lifecycle::hide_tray_menu(window.app_handle());
                    }
                    _ => {}
                }
            } else if label == "settings" {
                if matches!(event, WindowEvent::Focused(false) | WindowEvent::Destroyed) {
                    let _ =
                        advanced_shortcuts::cancel_shortcut_recording(window.app_handle().clone());
                }
            } else if pinned_cards::is_pinned_card_window(label) {
                if matches!(event, WindowEvent::Destroyed) {
                    pinned_cards::forget_pinned_card(label);
                }
            } else if pinned_cards::is_active_overlay_label(label) {
                match event {
                    WindowEvent::Focused(false)
                        if !selection::editing() && !overlay::is_foreground(window) =>
                    {
                        overlay::dismiss_window(window)
                    }
                    WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        overlay::dismiss_window(window);
                    }
                    _ => {}
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            app_icon::get_app_icon,
            app_icon::set_app_icon,
            desktop_lifecycle::open_settings,
            desktop_lifecycle::tray_action,
            settings::get_settings,
            settings::open_deepseek_keys,
            updates::update_app,
            settings::set_shortcut,
            settings::save_api_key,
            settings::clear_api_key,
            advanced_shortcuts::begin_shortcut_recording,
            advanced_shortcuts::submit_shortcut_recording_key_event,
            advanced_shortcuts::cancel_shortcut_recording,
            selection::take_selection,
            selection::translate_selection,
            selection::read_image,
            speech::begin_speech,
            speech::speech_frame,
            speech::stop_speech,
            selection::read_editor,
            selection::cancel_request,
            capture::begin_capture,
            capture::grab_region,
            capture::capture_elements,
            overlay::present_overlay,
            overlay::move_overlay,
            overlay::hide_overlay,
            pinned_cards::promote_overlay_to_pinned_card,
            pinned_cards::close_pinned_card,
        ])
        .run(tauri::generate_context!())
        .expect("无法启动 ReadRay");
}
