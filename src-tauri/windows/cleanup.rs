//! 只在打包时编译到 NSIS 的临时目录。无 WebView、日志、外部路径或密钥读取入口。
#![cfg_attr(not(test), windows_subsystem = "windows")]

use std::{
    ffi::{c_void, OsString},
    fs, io,
    os::windows::{ffi::OsStringExt, fs::MetadataExt},
    path::{Path, PathBuf},
    process::ExitCode,
};

struct Profile {
    id: &'static str,
    files: &'static [&'static str],
    credentials: [&'static str; 2],
}

const LEGACY: Profile = Profile {
    id: "com.readray.app",
    files: &[
        "readray.sqlite3",
        "readray.sqlite3-wal",
        "readray.sqlite3-shm",
        "readray.sqlite3-journal",
        ".main-window-state.json",
    ],
    credentials: ["ReadRay/DeepSeekApiKey", "ReadRay/DeepSeekApiKeyDisabled"],
};
const DESKTOP: Profile = Profile {
    id: "com.readray.desktop",
    files: &["shortcut.json", "capture.json", "app-icon.json"],
    credentials: [
        "ReadRayDesktop/DeepSeekApiKey",
        "ReadRayDesktop/DeepSeekApiKeyDisabled",
    ],
};

#[derive(Clone, Copy, Debug, PartialEq)]
#[repr(u8)]
enum Failure {
    Access = 2,
    UnsafePath,
    Backup,
    Credential,
    Running,
}

impl From<io::Error> for Failure {
    fn from(_: io::Error) -> Self {
        Failure::Access
    }
}

struct Locations {
    roaming: PathBuf,
    local: PathBuf,
}

struct Targets {
    files: Vec<PathBuf>,
    cache: Option<PathBuf>,
}

impl Locations {
    fn inspect(&self, profile: &Profile) -> Result<Targets, Failure> {
        let mut files = Vec::new();
        if let Some(dir) = checked_child(&self.roaming, profile.id, true)? {
            for name in profile.files {
                if let Some(path) = checked_child(&dir, name, false)? {
                    files.push(path);
                }
            }
        }
        let cache = match checked_child(&self.local, profile.id, true)? {
            Some(dir) => checked_child(&dir, "EBWebView", true)?,
            None => None,
        };
        if let Some(dir) = &cache {
            check_cache(dir)?;
        }
        Ok(Targets { files, cache })
    }

    fn clear(
        &self,
        profile: &Profile,
        delete: impl Fn(&str) -> Result<(), Failure>,
    ) -> Result<(), Failure> {
        // 确认并退出应用后重新核对路径。只递归清理当前用户的专用 WebView2 目录。
        let targets = self.inspect(profile)?;
        if let Some(cache) = targets.cache {
            fs::remove_dir_all(cache)?;
        }
        for file in targets.files {
            fs::remove_file(file)?;
        }
        for name in profile.credentials {
            delete(name)?;
        }
        for root in [&self.roaming, &self.local] {
            if let Some(dir) = checked_child(root, profile.id, true)? {
                let _ = fs::remove_dir(dir); // 非空时保留，包括备份和未知文件
            }
        }
        Ok(())
    }
}

const REPARSE_POINT: u32 = 0x400;
fn checked_child(parent: &Path, name: &str, directory: bool) -> Result<Option<PathBuf>, Failure> {
    let path = parent.join(name);
    let meta = match fs::symlink_metadata(&path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(Failure::Access),
    };
    if meta.file_attributes() & REPARSE_POINT != 0
        || (directory && !meta.is_dir())
        || (!directory && !meta.is_file())
    {
        return Err(Failure::UnsafePath);
    }
    let resolved = path.canonicalize()?;
    if resolved != parent.canonicalize()?.join(name) {
        return Err(Failure::UnsafePath);
    }
    Ok(Some(resolved))
}

fn check_cache(root: &Path) -> Result<(), Failure> {
    let mut dirs = vec![root.to_owned()];
    while let Some(dir) = dirs.pop() {
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let meta = entry.metadata()?;
            if meta.file_attributes() & REPARSE_POINT != 0 {
                return Err(Failure::UnsafePath);
            }
            if meta.is_dir() {
                dirs.push(entry.path());
            } else if entry
                .path()
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("sqlite3"))
            {
                return Err(Failure::Backup);
            }
        }
    }
    Ok(())
}

// 仅依赖 Windows 系统 DLL。用系统目录定位，拒绝通过命令行或环境变量指定清理目录。
#[link(name = "shell32")]
extern "system" {
    fn SHGetFolderPathW(
        hwnd: *mut c_void,
        folder: i32,
        token: *mut c_void,
        flags: u32,
        path: *mut u16,
    ) -> i32;
}
#[link(name = "advapi32")]
extern "system" {
    fn CredDeleteW(target: *const u16, kind: u32, flags: u32) -> i32;
}
#[link(name = "kernel32")]
extern "system" {
    fn CreateMutexW(attributes: *const c_void, owner: i32, name: *const u16) -> *mut c_void;
    fn CloseHandle(handle: *mut c_void) -> i32;
    fn GetLastError() -> u32;
}

fn folder(id: i32) -> Result<PathBuf, Failure> {
    let mut buf = [0u16; 260];
    let result = unsafe {
        SHGetFolderPathW(
            std::ptr::null_mut(),
            id,
            std::ptr::null_mut(),
            0,
            buf.as_mut_ptr(),
        )
    };
    let end = buf.iter().position(|c| *c == 0).ok_or(Failure::Access)?;
    let path = PathBuf::from(OsString::from_wide(&buf[..end]));
    if result != 0 || !path.is_absolute() {
        return Err(Failure::Access);
    }
    Ok(path)
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}

fn delete_credential(target: &str) -> Result<(), Failure> {
    let name = wide(target);
    // CRED_TYPE_GENERIC / ERROR_NOT_FOUND
    if unsafe { CredDeleteW(name.as_ptr(), 1, 0) == 0 && GetLastError() != 1168 } {
        return Err(Failure::Credential);
    }
    Ok(())
}

// 与 tauri-plugin-single-instance 使用同一把锁，避免在删除过程中启动。
struct InstanceLock(*mut c_void);
impl InstanceLock {
    fn acquire(id: &str) -> Result<Self, Failure> {
        let name = wide(&format!("{id}-sim"));
        let guard = Self(unsafe { CreateMutexW(std::ptr::null(), 0, name.as_ptr()) });
        if guard.0.is_null() {
            return Err(Failure::Access);
        }
        if unsafe { GetLastError() } == 183 {
            return Err(Failure::Running);
        }
        Ok(guard)
    }
}
impl Drop for InstanceLock {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
}

fn run() -> Result<(), Failure> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let [action] = args.as_slice() else {
        return Err(Failure::UnsafePath);
    };
    let paths = Locations {
        roaming: folder(0x1a)?,
        local: folder(0x1c)?,
    };
    let profile = match action.to_str() {
        Some("check-legacy") => return paths.inspect(&LEGACY).map(|_| ()),
        Some("remove-legacy") => &LEGACY,
        Some("remove-desktop") => &DESKTOP,
        _ => return Err(Failure::UnsafePath),
    };
    let _guard = InstanceLock::acquire(profile.id)?;
    paths.clear(profile, delete_credential)
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => ExitCode::from(error as u8),
    }
}

#[cfg(test)]
#[path = "cleanup_tests.rs"]
mod tests;
