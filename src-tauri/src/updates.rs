use crate::settings::{ensure_settings, open_site};
use serde::{Deserialize, Serialize};
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tauri_plugin_updater::{Error, Update, UpdaterExt};

const CHECK_INTERVAL: Duration = Duration::from_secs(12 * 60 * 60);

#[cfg(test)]
mod tests;

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Sync,
    Check,
    Download,
    Install,
    Releases,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Phase {
    #[default]
    Idle,
    Checking,
    Current,
    Available,
    Downloading,
    Ready,
    Installing,
}

// 设置窗口关闭时 WebView 会销毁。更新任务与已验签的字节归应用进程所有。
#[derive(Default)]
pub struct Updates(Mutex<Session>);

#[derive(Default)]
struct Session {
    phase: Phase,
    last_check: Option<Instant>,
    offer: Option<Update>,
    installer: Option<Vec<u8>>,
    progress: Option<u8>,
    error: Option<&'static str>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Snapshot<'a> {
    phase: Phase,
    current: String,
    version: Option<&'a str>,
    notes: Option<&'a str>,
    can_install: bool,
    progress: Option<u8>,
    error: Option<&'static str>,
}

fn configured(app: &AppHandle) -> bool {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|config| config["pubkey"].as_str())
        .is_some_and(|key| !key.trim().is_empty())
}

impl Session {
    fn emit(&self, app: &AppHandle) {
        let _ = app.emit_to(
            "settings",
            "readray://update",
            Snapshot {
                phase: self.phase,
                current: app.package_info().version.to_string(),
                version: self.offer.as_ref().map(|update| update.version.as_str()),
                notes: self
                    .offer
                    .as_ref()
                    .and_then(|update| update.body.as_deref()),
                can_install: configured(app),
                progress: self.progress,
                error: self.error,
            },
        );
    }

    fn begin_check(&mut self, manual: bool, enabled: bool) -> bool {
        if !matches!(self.phase, Phase::Idle | Phase::Current) {
            return false;
        }
        let recent = self
            .last_check
            .is_some_and(|t| t.elapsed() < CHECK_INTERVAL);
        if !manual && (!enabled || recent) {
            return false;
        }
        self.phase = Phase::Checking;
        self.error = None;
        self.last_check = Some(Instant::now());
        true
    }

    fn checked(&mut self, result: Result<Option<Update>, Error>, manual: bool) {
        match result {
            Ok(Some(mut update))
                if trusted_installer(&update.download_url)
                    && !update.signature.trim().is_empty() =>
            {
                update.timeout = Some(Duration::from_secs(300));
                update.body = update
                    .body
                    .map(|text| text.trim().chars().take(8000).collect());
                self.offer = Some(update);
                self.phase = Phase::Available;
            }
            Ok(None) => self.phase = if manual { Phase::Current } else { Phase::Idle },
            other => {
                self.phase = Phase::Idle;
                if manual {
                    self.error = Some(match other {
                        Err(Error::ReleaseNotFound) => "暂未获取到更新清单，请稍后重试。",
                        Err(Error::Reqwest(_)) => "无法连接更新服务，请检查网络后重试。",
                        _ => "更新信息不完整，请稍后重试。",
                    });
                }
            }
        }
    }

    fn downloaded(&mut self, result: Result<Vec<u8>, Error>) {
        self.progress = None;
        match result {
            Ok(bytes) => {
                // download 返回成功前插件已完成签名校验。WebView 不能传入文件或字节。
                self.installer = Some(bytes);
                self.phase = Phase::Ready;
            }
            Err(Error::Reqwest(_) | Error::Network(_)) => {
                self.phase = Phase::Available;
                self.error = Some("下载失败，请检查网络后重试。");
            }
            Err(_) => {
                self.offer = None;
                self.phase = Phase::Idle;
                self.error = Some("安装包校验失败，已停止更新。");
            }
        }
    }
}

fn trusted_installer(url: &tauri::Url) -> bool {
    url.scheme() == "https"
        && url.host_str() == Some("github.com")
        && url.port().is_none()
        && url
            .path()
            .starts_with("/CLAY-bug/ReadRay/releases/download/")
        && url.path().ends_with(".exe")
}

fn percent(received: u64, total: Option<u64>) -> Option<u8> {
    // 下载完成后仍需验签。没有 Content-Length 时保持不定进度。
    total
        .filter(|&size| size > 0)
        .map(|size| (received.saturating_mul(100) / size).min(99) as u8)
}

#[tauri::command]
pub async fn update_app(window: WebviewWindow, action: Action) -> Result<(), String> {
    ensure_settings(&window)?;
    let app = window.app_handle();
    let updates = app.state::<Updates>();
    let lock = || {
        updates
            .0
            .lock()
            .map_err(|_| "暂时无法更新，请重新打开 ReadRay。".to_owned())
    };
    let enabled = configured(app);
    match action {
        Action::Sync | Action::Check => {
            let manual = action == Action::Check;
            {
                let mut state = lock()?;
                let start = state.begin_check(manual, enabled);
                state.emit(app);
                if !start {
                    return Ok(());
                }
            }
            let result = match app
                .updater_builder()
                .timeout(Duration::from_secs(12))
                .build()
            {
                Ok(updater) => updater.check().await,
                Err(error) => Err(error),
            };
            let mut state = lock()?;
            state.checked(result, manual);
            state.emit(app);
        }
        Action::Releases if !enabled && lock()?.phase == Phase::Available => {
            open_site(windows::core::w!(
                "https://github.com/CLAY-bug/ReadRay/releases/latest"
            ))?;
        }
        Action::Download if enabled => {
            let update = {
                let mut state = lock()?;
                if state.phase != Phase::Available {
                    return Ok(());
                }
                let update = state.offer.clone().ok_or("请先检查更新。")?;
                state.phase = Phase::Downloading;
                state.error = None;
                state.progress = None;
                state.emit(app);
                update
            };
            let mut received = 0;
            let mut last = None;
            let result = update
                .download(
                    |chunk, total| {
                        received += chunk as u64;
                        let next = percent(received, total);
                        if next != last {
                            last = next;
                            if let Ok(mut state) = lock() {
                                state.progress = next;
                                state.emit(app);
                            }
                        }
                    },
                    || {},
                )
                .await;
            let mut state = lock()?;
            state.downloaded(result);
            state.emit(app);
        }
        Action::Install if enabled => {
            let (update, bytes) = {
                let mut state = lock()?;
                if state.phase != Phase::Ready {
                    return Ok(());
                }
                let update = state.offer.clone().ok_or("请先检查更新。")?;
                let bytes = state.installer.take().ok_or("请先下载更新。")?;
                state.phase = Phase::Installing;
                state.error = None;
                state.emit(app);
                (update, bytes)
            };
            // Windows NSIS 成功启动后由插件退出，安装完成后由安装器重启。
            if update.install(&bytes).is_err() {
                let mut state = lock()?;
                state.installer = Some(bytes);
                state.phase = Phase::Ready;
                state.error = Some("无法启动安装程序，请重试。");
                state.emit(app);
            }
        }
        _ => return Err("此版本不支持应用内安装。".into()),
    }
    Ok(())
}
