pub mod credentials;
pub mod device_flow;
pub mod refresh;
pub mod session;
pub mod token;

#[cfg(test)]
mod tests {
    use regex::Regex;

    use crate::source_files::rust_files;

    /// The files that may read a token's text: the code that sends it to GitHub, checks its shape,
    /// or stores it. Paths are relative to `src/`, with `/` separators.
    const MAY_READ_TOKEN_TEXT: [&str; 4] = [
        "auth/credentials.rs",
        "auth/refresh.rs",
        "auth/token.rs",
        "github/mod.rs",
    ];

    /// Tokens are `SecretString`, which has no `Serialize` and no `TS`, so the compiler keeps them
    /// out of command results, event payloads, and generated bindings. This test keeps the raw
    /// value confined to the code that sends it to GitHub or stores it: no other source file may
    /// call the method that reads it.
    #[test]
    fn should_expose_token_values_only_where_they_are_sent_or_stored() {
        // Assembled from parts so this file does not contain the name it forbids elsewhere.
        let reader = Regex::new(&format!(r"\b{}_{}\b", "expose", "secret")).unwrap();
        for (file, source) in rust_files("") {
            if !MAY_READ_TOKEN_TEXT.contains(&file.as_str()) {
                assert!(
                    !reader.is_match(&source),
                    "{file} reads a token's text; only {MAY_READ_TOKEN_TEXT:?} may"
                );
            }
        }
    }
}
