pub mod credentials;
pub mod device_flow;
pub mod refresh;
pub mod session;
pub mod token;

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::Path;

    use regex::Regex;

    /// The files that may read a token's text: the code that sends it to GitHub, checks its shape,
    /// or stores it. Paths are relative to `src/`, with `/` separators.
    const MAY_READ_TOKEN_TEXT: [&str; 4] = [
        "auth/credentials.rs",
        "auth/refresh.rs",
        "auth/token.rs",
        "github/mod.rs",
    ];

    const SRC: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/src");

    fn rust_files(dir: &Path, out: &mut Vec<(String, String)>) {
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                rust_files(&path, out);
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

    /// Tokens are `SecretString`, which has no `Serialize` and no `TS`, so the compiler keeps them
    /// out of command results, event payloads, and generated bindings. This test keeps the raw
    /// value confined to the code that sends it to GitHub or stores it: no other source file may
    /// call the method that reads it.
    #[test]
    fn should_expose_token_values_only_where_they_are_sent_or_stored() {
        // Assembled from parts so this file does not contain the name it forbids elsewhere.
        let reader = Regex::new(&format!(r"\b{}_{}\b", "expose", "secret")).unwrap();
        let mut files = Vec::new();
        rust_files(Path::new(SRC), &mut files);
        assert!(!files.is_empty(), "no source files found");
        for (file, source) in files {
            if !MAY_READ_TOKEN_TEXT.contains(&file.as_str()) {
                assert!(
                    !reader.is_match(&source),
                    "{file} reads a token's text; only {MAY_READ_TOKEN_TEXT:?} may"
                );
            }
        }
    }
}
