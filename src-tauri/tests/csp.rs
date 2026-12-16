use std::collections::BTreeSet;

use gitthreads_lib::changelog::sanitize::{IMAGE_ORIGINS, VIDEO_ORIGIN};

const TAURI_CONF: &str = include_str!("../tauri.conf.json");

fn directive(csp: &str, name: &str) -> Vec<String> {
    csp.split(';')
        .map(str::trim)
        .find_map(|part| part.strip_prefix(name)?.strip_prefix(' '))
        .unwrap_or_else(|| panic!("the CSP has no {name} directive"))
        .split_whitespace()
        .map(str::to_owned)
        .collect()
}

fn csp() -> String {
    let conf: serde_json::Value = serde_json::from_str(TAURI_CONF).unwrap();
    conf.pointer("/app/security/csp")
        .and_then(serde_json::Value::as_str)
        .expect("tauri.conf.json sets a CSP")
        .to_owned()
}

#[test]
fn should_allow_the_media_origins_the_changelog_sanitizer_keeps_and_nothing_else_new() {
    let csp = csp();

    let images: BTreeSet<String> = directive(&csp, "img-src")
        .into_iter()
        .filter(|source| source.starts_with("https://"))
        .collect();
    let allowed_images: BTreeSet<String> = IMAGE_ORIGINS
        .iter()
        .map(|origin| origin.to_string())
        .collect();
    assert_eq!(images, allowed_images);

    assert_eq!(directive(&csp, "media-src"), [VIDEO_ORIGIN]);

    assert_eq!(directive(&csp, "script-src"), ["'self'"]);
    assert_eq!(
        directive(&csp, "connect-src"),
        ["ipc:", "http://ipc.localhost"]
    );
    assert_eq!(directive(&csp, "frame-src"), ["'none'"]);
}
