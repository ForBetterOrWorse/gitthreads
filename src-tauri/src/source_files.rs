//! Reads the crate's own source, for the tests that limit what a file may use.

use std::fs;
use std::path::Path;

const SRC: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/src");

/// Every Rust file in a folder of `src/`, at any depth, with its text. Paths are relative to `src/`,
/// with `/` separators. An empty `folder` is all of `src/`.
pub fn rust_files(folder: &str) -> Vec<(String, String)> {
    let mut files = Vec::new();
    collect(&Path::new(SRC).join(folder), &mut files);
    assert!(!files.is_empty(), "no source files found in {folder}");
    files
}

fn collect(dir: &Path, out: &mut Vec<(String, String)>) {
    for entry in fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            collect(&path, out);
        } else if path.extension().is_some_and(|extension| extension == "rs") {
            let relative = path
                .strip_prefix(SRC)
                .unwrap()
                .components()
                .map(|part| part.as_os_str().to_string_lossy())
                .collect::<Vec<_>>()
                .join("/");
            out.push((relative, fs::read_to_string(&path).unwrap()));
        }
    }
}
