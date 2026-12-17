//! The only diagnostics types that own text. Each has private fields and one checked constructor,
//! so a value that exists has the shape the constructor accepts and nothing else.

use std::fmt;
use std::sync::OnceLock;

use regex::Regex;

const MAX_ASSET_NAME: usize = 64;
const MAX_KEY: usize = 64;

/// The place in our code, or in a dependency, where a panic started: `src/sync/poller.rs:684:17`
/// for this crate and `serde_json/de.rs:12:3` for a dependency. A dependency's path on a build
/// machine holds the builder's home folder, so only the crate name and the path inside it stay.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CodeLocation {
    file: Box<str>,
    line: u32,
    column: u32,
}

impl From<&std::panic::Location<'_>> for CodeLocation {
    fn from(location: &std::panic::Location<'_>) -> Self {
        Self::from_parts(location.file(), location.line(), location.column())
    }
}

impl CodeLocation {
    fn from_parts(file: &str, line: u32, column: u32) -> Self {
        Self {
            file: trim_source_path(file).into_boxed_str(),
            line,
            column,
        }
    }
}

impl fmt::Display for CodeLocation {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}:{}:{}", self.file, self.line, self.column)
    }
}

fn crate_version_suffix() -> &'static Regex {
    static SUFFIX: OnceLock<Regex> = OnceLock::new();
    SUFFIX.get_or_init(|| Regex::new(r"-\d+\.\d+\.\d+").expect("the pattern is valid"))
}

/// Keeps a crate-relative path as is, turns a cargo registry path into `<crate>/<path after src/>`,
/// and reduces any other path to its file name.
fn trim_source_path(file: &str) -> String {
    let file = file.replace('\\', "/");
    if let Some((_, after)) = file.split_once("/registry/src/") {
        // `<index>-<hash>/<crate>-<version>/<path in crate>`
        let mut parts = after.splitn(3, '/');
        if let (Some(_index), Some(versioned), Some(inside)) =
            (parts.next(), parts.next(), parts.next())
        {
            let name = crate_version_suffix()
                .find(versioned)
                .map_or(versioned, |found| &versioned[..found.start()]);
            let inside = inside.strip_prefix("src/").unwrap_or(inside);
            return format!("{name}/{inside}");
        }
    }
    let is_relative = !file.starts_with('/') && !file.contains(':');
    if is_relative && file.starts_with("src/") && !file.split('/').any(|part| part == "..") {
        return file;
    }
    file.rsplit('/').next().unwrap_or_default().to_owned()
}

/// The name of a bundled script file such as `index-Bx3k9.js`: letters, digits, `_` and `-`, then
/// `.js`. A path or a URL never passes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AssetName(Box<str>);

impl AssetName {
    pub fn new(name: &str) -> Option<Self> {
        let stem = name.strip_suffix(".js")?;
        let valid = (1..=MAX_ASSET_NAME).contains(&stem.len())
            && stem
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-');
        valid.then(|| Self(name.into()))
    }
}

impl fmt::Display for AssetName {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// One step of a path into a JSON document, as the caller reads it from a parse error.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Segment<'a> {
    Key(&'a str),
    Index(usize),
    /// An enum variant name, which a parse error reports where a tagged value was expected.
    Variant(&'a str),
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Step {
    Name(Box<str>),
    Index(usize),
}

/// A path into a response, such as `repository.pullRequest.nodes[3].author`. Keys and variant
/// names are identifiers, because a key that came from data (a map key holding a repository name)
/// would put user data in the log.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FieldPath(Vec<Step>);

impl FieldPath {
    /// `None` when any segment is not an identifier of up to 64 characters.
    pub fn new<'a>(segments: impl IntoIterator<Item = Segment<'a>>) -> Option<Self> {
        segments
            .into_iter()
            .map(|segment| match segment {
                Segment::Key(name) | Segment::Variant(name) => {
                    is_identifier(name).then(|| Step::Name(name.into()))
                }
                Segment::Index(index) => Some(Step::Index(index)),
            })
            .collect::<Option<Vec<_>>>()
            .map(Self)
    }
}

fn is_identifier(name: &str) -> bool {
    let mut bytes = name.bytes();
    let starts_well = bytes
        .next()
        .is_some_and(|byte| byte.is_ascii_alphabetic() || byte == b'_');
    starts_well
        && name.len() <= MAX_KEY
        && bytes.all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

impl fmt::Display for FieldPath {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        for (position, step) in self.0.iter().enumerate() {
            match step {
                Step::Name(name) if position == 0 => f.write_str(name)?,
                Step::Name(name) => write!(f, ".{name}")?,
                Step::Index(index) => write!(f, "[{index}]")?,
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn should_keep_a_path_inside_this_crate() {
        let at = CodeLocation::from_parts("src/sync/poller.rs", 684, 17);
        assert_eq!(at.to_string(), "src/sync/poller.rs:684:17");
    }

    #[test]
    fn should_drop_the_home_folder_from_a_dependency_path() {
        let unix = CodeLocation::from_parts(
            "/Users/someone/.cargo/registry/src/index.crates.io-1949cf8c6b5b557f/serde_json-1.0.140/src/de.rs",
            12,
            3,
        );
        assert_eq!(unix.to_string(), "serde_json/de.rs:12:3");
        let windows = CodeLocation::from_parts(
            r"C:\Users\someone\.cargo\registry\src\index.crates.io-1949cf8c6b5b557f\tauri-plugin-log-2.10.2\src\lib.rs",
            5,
            9,
        );
        assert_eq!(windows.to_string(), "tauri-plugin-log/lib.rs:5:9");
    }

    #[test]
    fn should_keep_only_the_file_name_of_any_other_path() {
        let at = CodeLocation::from_parts("/rustc/abc123/library/core/src/option.rs", 1, 2);
        assert_eq!(at.to_string(), "option.rs:1:2");
        let at = CodeLocation::from_parts("/Users/someone/work/gitthreads/src/lib.rs", 1, 2);
        assert_eq!(at.to_string(), "lib.rs:1:2");
    }

    #[test]
    fn should_accept_only_a_bundled_script_name() {
        assert!(AssetName::new("index-Bx3k9.js").is_some());
        for rejected in [
            "a/b.js",
            "https://example.com/index.js",
            "my file.js",
            "index.css",
            "index",
            ".js",
            "index.min.js",
        ] {
            assert!(AssetName::new(rejected).is_none(), "{rejected}");
        }
    }

    #[test]
    fn should_format_a_mixed_field_path() {
        let path = FieldPath::new([
            Segment::Key("repository"),
            Segment::Key("pullRequest"),
            Segment::Key("nodes"),
            Segment::Index(3),
            Segment::Variant("Author"),
        ])
        .expect("every segment is an identifier");
        assert_eq!(path.to_string(), "repository.pullRequest.nodes[3].Author");
    }

    #[test]
    fn should_refuse_a_field_path_with_a_key_that_could_hold_user_data() {
        for key in ["canary repo", "owner/repo", "a.b", "1abc", "", "repo-name"] {
            assert!(
                FieldPath::new([Segment::Key("data"), Segment::Key(key)]).is_none(),
                "{key}"
            );
        }
    }
}
