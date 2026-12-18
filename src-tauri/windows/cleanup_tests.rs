use super::*;
use std::{os::windows::fs::OpenOptionsExt, time::SystemTime};

// 仅在新建的临时目录里模拟两棵 AppData 目录。凭据操作由闭包替代。
struct TestData {
    root: PathBuf,
    locations: Locations,
}

impl TestData {
    fn new() -> Self {
        let nonce = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "rr-clean-{}-{:?}-{nonce}",
            std::process::id(),
            std::thread::current().id()
        ));
        fs::create_dir(&root).unwrap();
        let locations = Locations {
            roaming: root.join("Roaming"),
            local: root.join("Local"),
        };
        fs::create_dir(&locations.roaming).unwrap();
        fs::create_dir(&locations.local).unwrap();
        Self { root, locations }
    }
}

impl Drop for TestData {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.root).unwrap();
    }
}

#[test]
fn each_profile_only_removes_its_own_files_and_credential_names() {
    for (target, other) in [(&LEGACY, &DESKTOP), (&DESKTOP, &LEGACY)] {
        let data = TestData::new();
        let paths = &data.locations;
        for profile in [target, other] {
            let dir = paths.roaming.join(profile.id);
            fs::create_dir(&dir).unwrap();
            for file in profile.files {
                fs::write(dir.join(file), b"mock").unwrap();
            }
            fs::write(dir.join("ReadRay-backup-2026.sqlite3"), b"backup").unwrap();
            fs::write(dir.join("personal.txt"), b"untouched").unwrap();
            let cache = paths.local.join(profile.id).join("EBWebView/Default");
            fs::create_dir_all(&cache).unwrap();
            fs::write(cache.join("History"), b"cache").unwrap();
        }
        let dev = paths.roaming.join("com.readray.focus");
        fs::create_dir(&dev).unwrap();
        fs::write(dev.join("shortcut.json"), b"dev").unwrap();
        let names = std::cell::RefCell::new(Vec::new());
        paths
            .clear(target, |name| {
                names.borrow_mut().push(name.to_owned());
                Ok(())
            })
            .unwrap();
        assert_eq!(names.into_inner(), target.credentials);
        assert!(target
            .credentials
            .iter()
            .all(|name| !other.credentials.contains(name) && !name.contains("Focus")));
        let dir = paths.roaming.join(target.id);
        assert!(target.files.iter().all(|file| !dir.join(file).exists()));
        assert!(dir.join("personal.txt").exists());
        assert_eq!(
            fs::read(dir.join("ReadRay-backup-2026.sqlite3")).unwrap(),
            b"backup"
        );
        assert!(!paths.local.join(target.id).join("EBWebView").exists());
        assert!(paths
            .local
            .join(other.id)
            .join("EBWebView/Default/History")
            .exists());
        assert!(other
            .files
            .iter()
            .all(|file| paths.roaming.join(other.id).join(file).exists()));
        assert!(dev.join("shortcut.json").exists());
        paths.clear(target, |_| Ok(())).unwrap();
    }
}

#[test]
fn unexpected_paths_and_nested_backups_stop_before_deletion() {
    let data = TestData::new();
    let paths = &data.locations;
    let old = paths.roaming.join(LEGACY.id);
    fs::create_dir(&old).unwrap();
    let db = old.join(LEGACY.files[0]);
    fs::write(&db, b"db").unwrap();
    let cache = paths.local.join(LEGACY.id).join("EBWebView");
    fs::create_dir(cache.parent().unwrap()).unwrap();
    fs::write(&cache, b"not a directory").unwrap();
    assert_eq!(
        paths.clear(&LEGACY, |_| panic!()).unwrap_err(),
        Failure::UnsafePath
    );
    fs::remove_file(&cache).unwrap();
    fs::create_dir_all(cache.join("Default")).unwrap();
    let backup = cache.join("Default/saved.SQLITE3");
    fs::write(&backup, b"backup").unwrap();
    assert_eq!(
        paths.clear(&LEGACY, |_| panic!()).unwrap_err(),
        Failure::Backup
    );
    assert!(backup.exists() && db.exists());
}

#[test]
fn locked_database_can_be_retried_without_touching_credentials() {
    let data = TestData::new();
    let paths = &data.locations;
    let old = paths.roaming.join(LEGACY.id);
    fs::create_dir(&old).unwrap();
    let file = old.join(LEGACY.files[0]);
    let busy = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .share_mode(0)
        .open(&file)
        .unwrap();
    assert!(paths.clear(&LEGACY, |_| panic!()).is_err());
    drop(busy);
    assert!(file.exists());
    assert!(paths.clear(&LEGACY, |_| Err(Failure::Credential)).is_err());
    assert!(!file.exists());
    paths.clear(&LEGACY, |_| Ok(())).unwrap();
    assert!(paths.inspect(&LEGACY).unwrap().files.is_empty());
}

#[test]
fn existing_instance_prevents_cleanup_until_exit() {
    let name = format!("ReadRayTest-{}-sim", std::process::id());
    let lock = InstanceLock::acquire(&name).unwrap();
    assert!(InstanceLock::acquire(&name).is_err());
    drop(lock);
    assert!(InstanceLock::acquire(&name).is_ok());
}
