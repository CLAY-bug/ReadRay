use super::AppIcon;
use std::{
    ffi::OsString,
    fs,
    os::windows::ffi::OsStringExt,
    path::{Path, PathBuf},
    sync::mpsc::{self, Sender},
};
use tauri::{AppHandle, Manager};
use windows::{
    core::{Interface, Result, GUID, HSTRING},
    Win32::{
        Foundation::{HWND, LPARAM, LRESULT, PROPERTYKEY, WPARAM},
        Storage::EnhancedStorage::{
            PKEY_AppUserModel_ID, PKEY_AppUserModel_RelaunchCommand,
            PKEY_AppUserModel_RelaunchDisplayNameResource, PKEY_AppUserModel_RelaunchIconResource,
        },
        System::{
            Com::{
                CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IPersistFile,
                StructuredStorage::{PropVariantChangeType, PROPVARIANT, PVCHF_DEFAULT},
                CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, STGM, STGM_READ, STGM_READWRITE,
            },
            Variant::VT_LPWSTR,
        },
        UI::{
            Shell::{
                DefSubclassProc, FOLDERID_Desktop, FOLDERID_Programs, FOLDERID_QuickLaunch,
                FOLDERID_UserPinned, IShellLinkW,
                PropertiesSystem::{IPropertyStore, SHGetPropertyStoreForWindow},
                RemoveWindowSubclass, SHChangeNotify, SHGetKnownFolderPath,
                SetCurrentProcessExplicitAppUserModelID, SetWindowSubclass, ShellLink,
                KF_FLAG_DONT_VERIFY, SHCNE_UPDATEITEM, SHCNF_FLUSHNOWAIT, SHCNF_PATHW,
            },
            WindowsAndMessaging::WM_DESTROY,
        },
    },
};

// 负数让 Shell 按资源 ID 选择图标，EXE 自身仍使用默认的第一组纸鳐资源。
fn icon_index(icon: AppIcon) -> i32 {
    match icon {
        AppIcon::Paper => super::PAPER_RESOURCE,
        AppIcon::Blue => super::BLUE_RESOURCE,
        AppIcon::Vermilion => super::VERMILION_RESOURCE,
        AppIcon::Moon => super::MOON_RESOURCE,
        AppIcon::Reader => super::READER_RESOURCE,
    }
}

struct ShellIcons {
    exe: PathBuf,
    updates: Sender<AppIcon>,
}

pub(super) fn initialize(app: &AppHandle, icon: AppIcon) {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let id = app.config().identifier.clone();
    let _ = unsafe { SetCurrentProcessExplicitAppUserModelID(&HSTRING::from(&id)) };
    let (updates, receiver) = mpsc::channel::<AppIcon>();
    let target = exe.clone();
    // 桌面可能重定向至云盘。独立线程串行处理，快速连选时以最后一次为准。
    let _ = std::thread::Builder::new()
        .name("readray-shell-icons".into())
        .spawn(move || {
            if unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_err() {
                return;
            }
            while let Ok(first) = receiver.recv() {
                let icon = receiver.try_iter().last().unwrap_or(first);
                let group = taskbar_group(&target, &id, icon);
                for folder in shortcut_folders() {
                    update_folder(&folder, &target, icon, &group);
                }
            }
            unsafe { CoUninitialize() };
        });
    let _ = updates.send(icon);
    app.manage(ShellIcons { exe, updates });
}

pub(super) fn sync_shortcuts(window: &tauri::WebviewWindow, icon: AppIcon) {
    if let Some(shell) = window.try_state::<ShellIcons>() {
        let _ = shell.updates.send(icon);
    }
}

fn known_folder(id: &GUID) -> Option<PathBuf> {
    unsafe {
        let path = SHGetKnownFolderPath(id, KF_FLAG_DONT_VERIFY, None).ok()?;
        let dir = PathBuf::from(OsString::from_wide(path.as_wide()));
        CoTaskMemFree(Some(path.0.cast()));
        Some(dir)
    }
}

fn shortcut_folders() -> impl Iterator<Item = PathBuf> {
    let programs = known_folder(&FOLDERID_Programs);
    [
        known_folder(&FOLDERID_Desktop),
        programs.as_ref().map(|p| p.join("ReadRay Focus")),
        programs,
        known_folder(&FOLDERID_QuickLaunch),
        pinned_folder(),
    ]
    .into_iter()
    .flatten()
}

fn pinned_folder() -> Option<PathBuf> {
    known_folder(&FOLDERID_UserPinned).map(|p| p.join("TaskBar"))
}

fn shortcuts(folder: &Path) -> impl Iterator<Item = PathBuf> {
    fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            (path.extension()?.eq_ignore_ascii_case("lnk")
                && entry
                    .file_name()
                    .to_string_lossy()
                    .to_ascii_lowercase()
                    .contains("readray")
                && entry.file_type().ok()?.is_file())
            .then_some(path)
        })
}

fn update_folder(folder: &Path, exe: &Path, icon: AppIcon, id: &str) {
    for path in shortcuts(folder) {
        if let Err(error) = update_link(&path, exe, icon, id) {
            eprintln!("无法同步 Windows 快捷方式图标：{:?}", error.code());
        }
    }
}

fn same_path(buffer: &[u16], path: &Path) -> bool {
    let len = buffer.iter().position(|&v| v == 0).unwrap_or(buffer.len());
    OsString::from_wide(&buffer[..len]).eq_ignore_ascii_case(path.as_os_str())
}

// 同名旧版、其他安装路径以及调试版的快捷方式互不影响。
fn matching_link(path: &Path, exe: &Path, mode: STGM) -> Result<Option<IShellLinkW>> {
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
        link.cast::<IPersistFile>()?
            .Load(&HSTRING::from(path.as_os_str()), mode)?;
        let mut buf = vec![0u16; 32768];
        link.GetPath(&mut buf, std::ptr::null_mut(), 0)?;
        Ok(same_path(&buf, exe).then_some(link))
    }
}

fn pinned_group(folder: &Path, exe: &Path, base: &str) -> Option<String> {
    shortcuts(folder).find_map(|path| {
        let link = matching_link(&path, exe, STGM_READ).ok()??;
        let store: IPropertyStore = link.cast().ok()?;
        let id = unsafe { store.GetValue(&PKEY_AppUserModel_ID) }
            .ok()?
            .to_string();
        Some(if id.is_empty() { base.to_owned() } else { id })
    })
}

fn taskbar_group(exe: &Path, base: &str, icon: AppIcon) -> String {
    // Win11 按分组缓存按钮图标。已固定时保留原分组，避免新建第二个按钮。
    pinned_folder()
        .and_then(|p| pinned_group(&p, exe, base))
        .unwrap_or_else(|| format!("{base}.Icon{}", -icon_index(icon)))
}

fn update_link(path: &Path, exe: &Path, icon: AppIcon, id: &str) -> Result<()> {
    let Some(link) = matching_link(path, exe, STGM_READWRITE)? else {
        return Ok(());
    };
    let filename = HSTRING::from(path.as_os_str());
    unsafe {
        let mut buf = vec![0u16; 32768];
        let mut index = 0;
        link.GetIconLocation(&mut buf, &mut index)?;
        let store: IPropertyStore = link.cast()?;
        let current_id = store.GetValue(&PKEY_AppUserModel_ID)?;
        let same_id = current_id.to_string() == id;
        if same_id && index == icon_index(icon) && same_path(&buf, exe) {
            return Ok(());
        }
        link.SetIconLocation(&HSTRING::from(exe.as_os_str()), icon_index(icon))?;
        if !same_id {
            set_text(&store, &PKEY_AppUserModel_ID, id)?;
        }
        link.cast::<IPersistFile>()?.Save(&filename, true)?;
        SHChangeNotify(
            SHCNE_UPDATEITEM,
            SHCNF_PATHW | SHCNF_FLUSHNOWAIT,
            Some(filename.as_ptr().cast()),
            None,
        );
    }
    Ok(())
}

fn set_text(store: &IPropertyStore, key: &PROPERTYKEY, value: &str) -> Result<()> {
    // Shell 字符串属性要求 VT_LPWSTR，PROPVARIANT::from(&str) 产生 VT_BSTR。
    let mut text = PROPVARIANT::default();
    unsafe {
        PropVariantChangeType(
            &mut text,
            &PROPVARIANT::from(value),
            PVCHF_DEFAULT,
            VT_LPWSTR,
        )?;
        store.SetValue(key, &text)
    }
}

pub(super) fn apply_taskbar(app: &AppHandle, hwnd: HWND, icon: AppIcon) {
    if let Some(shell) = app.try_state::<ShellIcons>() {
        let group = taskbar_group(&shell.exe, &app.config().identifier, icon);
        if let Err(error) = set_relaunch(hwnd, &shell.exe, icon, &group) {
            eprintln!("无法更新 Windows 任务栏启动图标：{:?}", error.code());
        }
    }
}

fn set_relaunch(hwnd: HWND, exe: &Path, icon: AppIcon, id: &str) -> Result<()> {
    let store: IPropertyStore = unsafe { SHGetPropertyStoreForWindow(hwnd)? };
    unsafe { SetWindowSubclass(hwnd, Some(clear_on_destroy), 1, 0).ok()? };
    set_text(
        &store,
        &PKEY_AppUserModel_RelaunchCommand,
        &format!("\"{}\"", exe.display()),
    )?;
    set_text(
        &store,
        &PKEY_AppUserModel_RelaunchDisplayNameResource,
        "ReadRay",
    )?;
    set_text(
        &store,
        &PKEY_AppUserModel_RelaunchIconResource,
        &format!("{},{}", exe.display(), icon_index(icon)),
    )?;
    // 设置窗口的显式 ID 会通知任务栏重新读取以上属性，必须放在最后。
    set_text(&store, &PKEY_AppUserModel_ID, id)
}

unsafe extern "system" fn clear_on_destroy(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    subclass: usize,
    _: usize,
) -> LRESULT {
    unsafe {
        if msg == WM_DESTROY {
            let _ = RemoveWindowSubclass(hwnd, Some(clear_on_destroy), subclass);
            if let Ok(store) = SHGetPropertyStoreForWindow::<IPropertyStore>(hwnd) {
                for key in [
                    PKEY_AppUserModel_ID,
                    PKEY_AppUserModel_RelaunchIconResource,
                    PKEY_AppUserModel_RelaunchDisplayNameResource,
                    PKEY_AppUserModel_RelaunchCommand,
                ] {
                    let _ = store.SetValue(&key, &PROPVARIANT::default());
                }
            }
        }
        DefSubclassProc(hwnd, msg, wparam, lparam)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::{
        core::w,
        Win32::UI::WindowsAndMessaging::{CreateWindowExW, DestroyWindow, WS_OVERLAPPED},
    };

    const ID: &str = "com.readray.focus";

    #[test]
    fn shortcuts_and_relaunch_follow_the_icon_without_redirecting_other_copies() -> Result<()> {
        let dir = std::env::temp_dir().join(format!("ReadRay 图标 {}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let exe = std::env::current_exe().unwrap();
        let ours = dir.join("ReadRay Focus.lnk");
        let other = dir.join("ReadRay.lnk");
        let other_exe = exe.with_file_name("other.exe");
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
            for (path, target) in [(&ours, &exe), (&other, &other_exe)] {
                let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
                link.SetPath(&HSTRING::from(target.as_os_str()))?;
                link.SetArguments(w!("--test"))?;
                link.cast::<IPersistFile>()?
                    .Save(&HSTRING::from(path.as_os_str()), true)?;
            }
            let original = fs::read(&other).unwrap();
            let hwnd = CreateWindowExW(
                Default::default(),
                w!("STATIC"),
                w!("ReadRay"),
                WS_OVERLAPPED,
                0,
                0,
                1,
                1,
                None,
                None,
                None,
                None,
            )?;
            for style in AppIcon::ALL {
                update_folder(&dir, &exe, style, ID);
                let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
                link.cast::<IPersistFile>()?
                    .Load(&HSTRING::from(ours.as_os_str()), STGM_READ)?;
                let mut buf = [0; 1024];
                let mut index = -1;
                link.GetIconLocation(&mut buf, &mut index)?;
                assert!(same_path(&buf, &exe));
                assert_eq!(index, icon_index(style));
                link.GetPath(&mut buf, std::ptr::null_mut(), 0)?;
                assert!(same_path(&buf, &exe));
                link.GetArguments(&mut buf)?;
                assert_eq!(
                    windows::core::PCWSTR(buf.as_ptr()).to_string().unwrap(),
                    "--test"
                );
                let props: IPropertyStore = link.cast()?;
                assert_eq!(props.GetValue(&PKEY_AppUserModel_ID)?.to_string(), ID);
                assert_eq!(fs::read(&other).unwrap(), original);
                assert_eq!(pinned_group(&dir, &exe, ID).as_deref(), Some(ID));
                set_relaunch(hwnd, &exe, style, ID)?;
                let store: IPropertyStore = SHGetPropertyStoreForWindow(hwnd)?;
                assert_eq!(store.GetValue(&PKEY_AppUserModel_ID)?.to_string(), ID);
                assert_eq!(
                    store
                        .GetValue(&PKEY_AppUserModel_RelaunchIconResource)?
                        .to_string(),
                    format!("{},{}", exe.display(), icon_index(style))
                );
                assert_eq!(
                    store
                        .GetValue(&PKEY_AppUserModel_RelaunchCommand)?
                        .to_string(),
                    format!("\"{}\"", exe.display())
                );
            }
            DestroyWindow(hwnd)?;
            CoUninitialize();
        }
        for file in [ours, other] {
            fs::remove_file(file).unwrap();
        }
        fs::remove_dir(dir).unwrap();
        Ok(())
    }
}
