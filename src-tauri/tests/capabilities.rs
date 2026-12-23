use std::collections::BTreeSet;
use std::fs;
use std::path::Path;

/// The Tauri permissions the UI needs besides the app's own commands.
const TAURI_PERMISSIONS: [&str; 5] = [
    "core:event:allow-listen",
    "core:event:allow-unlisten",
    "core:window:allow-is-focused",
    "core:window:allow-is-minimized",
    "core:window:allow-is-visible",
];

/// Tauri enables every file in the folder. The app's own commands are the entries with no plugin
/// prefix. The build already requires each of them and refuses an unknown one.
#[test]
fn should_give_the_webview_no_permission_beyond_the_app_commands_and_the_listed_ones() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities");
    let mut granted = BTreeSet::new();
    for entry in fs::read_dir(dir).unwrap() {
        let text = fs::read_to_string(entry.unwrap().path()).unwrap();
        let capability: serde_json::Value = serde_json::from_str(&text).unwrap();
        for permission in capability["permissions"].as_array().unwrap() {
            // A permission with a scope is an object, which no entry needs.
            let name = permission
                .as_str()
                .unwrap_or_else(|| panic!("not a plain permission: {permission}"));
            if !name.starts_with("allow-") {
                granted.insert(name.to_owned());
            }
        }
    }
    let expected = TAURI_PERMISSIONS.map(str::to_owned);
    assert_eq!(granted, BTreeSet::from(expected));
}
