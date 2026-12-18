use crate::{
    advanced_shortcuts,
    deepseek_client::{configured_model, post_completion, ChatCompletionRequestPolicy},
    secret_store,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{fs, path::Path, sync::Mutex, time::Duration};
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};

const SHORTCUT_BINDING_VERSION: u8 = 2;
#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum ShortcutBinding {
    Chord {
        version: u8,
        accelerator: String,
    },
    ModifierDoubleTap {
        version: u8,
        modifier: ShortcutModifier,
        side: ShortcutModifierSide,
    },
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub enum ShortcutModifier {
    Alt,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ShortcutModifierSide {
    Left,
}

impl ShortcutBinding {
    pub(crate) fn chord(accelerator: impl Into<String>) -> Self {
        Self::Chord {
            version: SHORTCUT_BINDING_VERSION,
            accelerator: accelerator.into(),
        }
    }

    pub(crate) fn double_left_alt() -> Self {
        Self::ModifierDoubleTap {
            version: SHORTCUT_BINDING_VERSION,
            modifier: ShortcutModifier::Alt,
            side: ShortcutModifierSide::Left,
        }
    }

    pub(crate) fn validate_version(&self, label: &str) -> Result<(), String> {
        let version = match self {
            Self::Chord { version, .. } | Self::ModifierDoubleTap { version, .. } => *version,
        };
        if version != SHORTCUT_BINDING_VERSION {
            return Err(format!("{label}快捷键版本不受支持。"));
        }
        Ok(())
    }

    fn shortcut(&self) -> Result<Option<Shortcut>, String> {
        self.validate_version("划词")?;
        match self {
            Self::ModifierDoubleTap { .. } => Ok(None),
            Self::Chord { accelerator, .. } => {
                let key = accelerator
                    .parse::<Shortcut>()
                    .map_err(|_| "无法识别快捷键。")?;
                if key.mods.is_empty() {
                    return Err("请选择带修饰键的组合键。".into());
                }
                Ok(Some(key))
            }
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    binding: ShortcutBinding,
    shortcut_error: Option<String>,
    capture_binding: ShortcutBinding,
    capture_error: Option<String>,
    model: String,
    key_source: &'static str,
}

pub(crate) struct Runtime {
    binding: ShortcutBinding,
    error: Option<String>,
    capture_binding: ShortcutBinding,
    capture_error: Option<String>,
}

fn read_binding(path: &Path) -> Result<ShortcutBinding, String> {
    match fs::read(path) {
        Ok(data) => {
            serde_json::from_slice(&data).map_err(|_| "快捷键设置已损坏，请重新设置。".into())
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            Ok(ShortcutBinding::double_left_alt())
        }
        Err(_) => Err("无法读取快捷键设置。".into()),
    }
}

fn save_binding(path: &Path, binding: &ShortcutBinding) -> Result<(), String> {
    let dir = path.parent().ok_or("设置路径无效。")?;
    fs::create_dir_all(dir).map_err(|_| "无法创建设置目录。")?;
    let temp = path.with_extension("tmp");
    fs::write(
        &temp,
        serde_json::to_vec(binding).map_err(crate::tauri_err)?,
    )
    .and_then(|_| fs::rename(&temp, path))
    .map_err(|_| "无法保存快捷键设置。".into())
}

fn enable(app: &AppHandle, binding: &ShortcutBinding) -> Result<(), String> {
    if let Some(key) = binding.shortcut()? {
        app.global_shortcut()
            .register(key)
            .map_err(|_| "此快捷键已被占用或无法注册，请换一个组合键。".to_string())
    } else {
        advanced_shortcuts::configure_double_left_alt(app, true)
    }
}

fn disable(app: &AppHandle, binding: &ShortcutBinding) -> Result<(), String> {
    if let Some(key) = binding.shortcut()? {
        app.global_shortcut()
            .unregister(key)
            .map_err(|_| "无法注销原快捷键。".to_string())
    } else {
        advanced_shortcuts::configure_double_left_alt(app, false)
    }
}

fn path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(app
        .path()
        .app_config_dir()
        .map_err(crate::tauri_err)?
        .join("shortcut.json"))
}

pub(crate) fn initialize(app: &AppHandle) -> bool {
    let (binding, error) = match path(app).and_then(|p| read_binding(&p)) {
        Ok(binding) => {
            let error = enable(app, &binding).err();
            (binding, error)
        }
        Err(error) => (ShortcutBinding::double_left_alt(), Some(error)),
    };
    let default = ShortcutBinding::chord("Ctrl+Shift+X");
    let loaded = path(app).and_then(|file| {
        let p = file.with_file_name("capture.json");
        if p.exists() {
            read_binding(&p)
        } else {
            Ok(default.clone())
        }
    });
    let (capture_binding, capture_error) = match loaded {
        Ok(b) => {
            let err = check_conflict(&b, &binding, true)
                .and_then(|_| enable(app, &b))
                .err();
            (b, err)
        }
        Err(e) => (default, Some(e)),
    };
    let needs_setup = error.is_some()
        || capture_error.is_some()
        || !secret_store::deepseek_api_key_state().is_ok_and(|key| key.configured());
    app.manage(Mutex::new(Runtime {
        binding,
        error,
        capture_binding,
        capture_error,
    }));
    needs_setup
}

#[tauri::command]
pub fn get_settings(window: WebviewWindow) -> Result<Settings, String> {
    ensure_settings(&window)?;
    let state = window.state::<Mutex<Runtime>>();
    let state = state.lock().map_err(crate::tauri_err)?;
    Ok(Settings {
        binding: state.binding.clone(),
        shortcut_error: state.error.clone(),
        capture_binding: state.capture_binding.clone(),
        capture_error: state.capture_error.clone(),
        model: configured_model(),
        key_source: secret_store::deepseek_api_key_state()?.source(),
    })
}

pub fn is_capture_key(app: &AppHandle, key: &Shortcut) -> bool {
    app.try_state::<Mutex<Runtime>>().is_some_and(|runtime| {
        runtime.lock().is_ok_and(|state| {
            state.capture_error.is_none()
                && state.capture_binding.shortcut().ok().flatten().as_ref() == Some(key)
        })
    })
}

fn check_conflict(
    binding: &ShortcutBinding,
    other: &ShortcutBinding,
    capture: bool,
) -> Result<(), String> {
    let key = binding.shortcut()?;
    if capture && key.is_none() {
        return Err("截图需要组合键，双击左 Alt 仅用于划词。".into());
    }
    if key.is_some() && other.shortcut().ok() == Some(key) {
        return Err("截图与划词不能使用相同的快捷键。".into());
    }
    Ok(())
}

#[tauri::command]
pub fn set_shortcut(
    window: WebviewWindow,
    binding: ShortcutBinding,
    capture: bool,
) -> Result<(), String> {
    ensure_settings(&window)?;
    let app = window.app_handle();
    let mut file = path(app)?;
    let runtime = app.state::<Mutex<Runtime>>();
    let mut state = runtime.lock().map_err(crate::tauri_err)?;
    let Runtime {
        binding: text,
        error,
        capture_binding,
        capture_error,
    } = &mut *state;
    let (old, err) = if capture {
        check_conflict(&binding, text, true)?;
        file.set_file_name("capture.json");
        (capture_binding, capture_error)
    } else {
        check_conflict(&binding, capture_binding, false)?;
        (text, error)
    };
    let active = err.is_none();
    if active && old.shortcut()? == binding.shortcut()? {
        return Ok(());
    }
    enable(app, &binding)?;
    if active {
        if let Err(e) = disable(app, old) {
            let _ = disable(app, &binding);
            return Err(e);
        }
    }
    if let Err(e) = save_binding(&file, &binding) {
        let _ = disable(app, &binding);
        if active {
            *err = enable(app, old).err();
        }
        return Err(e);
    }
    *old = binding;
    *err = None;
    Ok(())
}

pub(crate) fn ensure_settings(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == "settings" {
        Ok(())
    } else {
        Err("请在设置窗口中修改配置。".into())
    }
}

#[tauri::command]
pub fn open_deepseek_keys(window: WebviewWindow) -> Result<(), String> {
    ensure_settings(&window)?;
    open_site(windows::core::w!("https://platform.deepseek.com/api_keys"))
        .map_err(|_| "无法打开默认浏览器，请访问 platform.deepseek.com/api_keys".into())
}

// 只接受原生代码中的固定地址，不接收来自 WebView 或更新日志的链接。
pub(crate) fn open_site(url: windows::core::PCWSTR) -> Result<(), String> {
    use windows::{
        core::w,
        Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
    };

    let result = unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            url,
            None,
            None,
            SW_SHOWNORMAL,
        )
    };
    if result.0 as isize <= 32 {
        return Err("无法打开默认浏览器。".into());
    }
    Ok(())
}

fn validate_api_key_input(api_key: &str) -> Result<&str, String> {
    let trimmed = api_key.trim();
    if trimmed.is_empty() {
        return Err("请输入 DeepSeek API Key。".to_string());
    }
    if trimmed.len() > 2_048 {
        return Err("API Key 长度异常，请检查后重试。".to_string());
    }
    if trimmed
        .chars()
        .any(|character| character.is_whitespace() || character.is_control())
    {
        return Err("API Key 中不能包含空格、换行或控制字符。".to_string());
    }
    Ok(trimmed)
}

#[tauri::command]
pub async fn save_api_key(window: WebviewWindow, api_key: String) -> Result<(), String> {
    ensure_settings(&window)?;
    let api_key = validate_api_key_input(&api_key)?;
    let body = json!({
        "model": configured_model(),
        "messages": [{"role":"user","content":"Reply OK."}],
        "thinking":{"type":"disabled"},
        "max_tokens": 8,
        "stream": false
    });
    let response: Value = post_completion(
        &body,
        api_key,
        ChatCompletionRequestPolicy::new(Duration::from_secs(12), 0),
    )
    .await
    .map_err(|error| crate::deepseek_explanation::classify_explanation_error(&error))?;
    if !response["choices"][0]["message"]["content"]
        .as_str()
        .is_some_and(|s| !s.trim().is_empty())
    {
        return Err("未收到有效回复，密钥未保存。".into());
    }
    if window.hwnd().is_err() {
        return Err("设置窗口已关闭。".into());
    }
    secret_store::save_deepseek_api_key(api_key)?;
    crate::selection::clear_cache();
    crate::speech::clear(&window);
    Ok(())
}

#[tauri::command]
pub fn clear_api_key(window: WebviewWindow) -> Result<(), String> {
    ensure_settings(&window)?;
    secret_store::clear_deepseek_api_key()?;
    crate::selection::clear_cache();
    crate::speech::clear(&window);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn conflicts_compare_parsed_keys_and_reserve_alt() {
        let shot = ShortcutBinding::chord("Ctrl+Shift+X");
        let same = ShortcutBinding::chord("Shift+Ctrl+X");
        let alt = ShortcutBinding::double_left_alt();
        assert!(check_conflict(&shot, &same, true).is_err());
        assert!(check_conflict(&same, &shot, false).is_err());
        assert!(check_conflict(&alt, &shot, true).is_err());
        assert!(check_conflict(&shot, &alt, true).is_ok());
    }
    #[test]
    fn shortcut_round_trip_and_validation() {
        let dir = std::env::temp_dir().join(format!("rr-settings-{}", std::process::id()));
        let file = dir.join("shortcut.json");
        let alt = ShortcutBinding::double_left_alt();
        assert_eq!(read_binding(&file).unwrap(), alt);
        let chord = ShortcutBinding::chord("Ctrl+Shift+T");
        assert!(chord.shortcut().unwrap().is_some());
        assert!(ShortcutBinding::chord("T").shortcut().is_err());
        save_binding(&file, &chord).unwrap();
        assert_eq!(read_binding(&file).unwrap(), chord);
        save_binding(&file, &alt).unwrap();
        assert_eq!(read_binding(&file).unwrap(), alt);
        fs::remove_file(file).unwrap();
        fs::remove_dir(dir).unwrap();
    }
    #[test]
    fn key_validation_does_not_echo_input() {
        assert!(validate_api_key_input("").is_err());
        assert!(!validate_api_key_input("private value")
            .unwrap_err()
            .contains("private"));
        assert_eq!(validate_api_key_input("  value  ").unwrap(), "value");
    }
}
