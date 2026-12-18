use super::*;

#[test]
fn sync_does_not_duplicate_checks_or_interrupt_a_download() {
    let mut session = Session::default();
    assert!(!session.begin_check(false, false));
    assert!(session.begin_check(false, true));
    assert!(!session.begin_check(true, true));
    session.checked(Err(Error::ReleaseNotFound), false);
    assert!(session.error.is_none());
    assert!(!session.begin_check(false, true));
    assert!(session.begin_check(true, false));
    session.checked(Err(Error::ReleaseNotFound), true);
    assert_eq!(session.phase, Phase::Idle);
    assert!(session.error.is_some());
    assert!(session.begin_check(true, true));
    session.checked(Ok(None), true);
    assert_eq!(session.phase, Phase::Current);
    assert!(session.error.is_none());
    for phase in [
        Phase::Available,
        Phase::Downloading,
        Phase::Ready,
        Phase::Installing,
    ] {
        session.phase = phase;
        assert!(!session.begin_check(true, true));
        assert_eq!(session.phase, phase);
    }
}

#[test]
fn only_accepts_readray_release_installers() {
    let url = "https://github.com/CLAY-bug/ReadRay/releases/download/v1.2.3/ReadRay-setup.exe";
    assert!(trusted_installer(&url.parse().unwrap()));
    for other in [
        url.replace("https:", "http:"),
        url.replace("github.com", "github.com.example.org"),
        url.replace("/ReadRay/", "/other/"),
        url.replace(".exe", ".zip"),
    ] {
        assert!(!trusted_installer(&other.parse().unwrap()));
    }
}

#[test]
fn finishing_the_transfer_does_not_imply_verification() {
    assert_eq!(percent(20, None), None);
    assert_eq!(percent(20, Some(0)), None);
    assert_eq!(percent(20, Some(50)), Some(40));
    assert_eq!(percent(50, Some(50)), Some(99));
    let mut session = Session::default();
    session.downloaded(Err(Error::Network("offline".into())));
    assert_eq!(session.phase, Phase::Available);
    assert!(session.installer.is_none());
    session.downloaded(Err(Error::MissingSignedVersion));
    assert_eq!(session.phase, Phase::Idle);
    assert!(session.installer.is_none());
    assert!(session.error.unwrap().contains("校验失败"));
}
