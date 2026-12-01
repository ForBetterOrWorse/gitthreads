//! Every per-account path under the app data directory, the active-account pointer, and the
//! webview data store identifier.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

#[cfg(unix)]
const DIR_MODE: u32 = 0o700;
#[cfg(unix)]
const POINTER_MODE: u32 = 0o600;
const DATABASE_FILE_NAME: &str = "gitthreads.sqlite3";
const ERASE_MARKER_FILE_NAME: &str = "erase-pending";
const STORE_ID_NAMESPACE: &str = "com.forbetterorworse.gitthreads.webview-store";

/// Parses an account id from text that came from disk. Only the canonical decimal form of a
/// positive `i64` is accepted, so `007`, `+7`, ` 7`, and `7/..` never name a folder.
fn parse_account_id(text: &str) -> Option<i64> {
    let id: i64 = text.parse().ok()?;
    (id > 0 && id.to_string() == text).then_some(id)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountPaths {
    root: PathBuf,
    dir: PathBuf,
}

impl AccountPaths {
    /// `root` is the accounts directory. A non-positive `id` is a caller bug: ids come from
    /// GitHub or from `active_account::read`, which never return one.
    pub fn new(root: &Path, id: i64) -> Self {
        assert!(id > 0, "account id must be positive, got {id}");
        Self {
            root: root.to_path_buf(),
            dir: root.join(id.to_string()),
        }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub fn database(&self) -> PathBuf {
        self.dir.join(DATABASE_FILE_NAME)
    }

    pub fn erase_marker(&self) -> PathBuf {
        self.dir.join(ERASE_MARKER_FILE_NAME)
    }
}

/// Creates the accounts directory and the account directory, both with mode 0700 on Unix.
pub fn ensure_account_dir(paths: &AccountPaths) -> io::Result<()> {
    create_private_dir(paths.root.as_path())?;
    create_private_dir(paths.dir())
}

/// Creates `dir` and its missing parents with mode 0700 on Unix, and sets 0700 on `dir` itself
/// even when it already existed.
///
/// Windows has no mode bits to set. The app data folder under `%APPDATA%` and `%LOCALAPPDATA%`
/// inherits the user profile's ACL, which already limits access to the user.
pub fn create_private_dir(dir: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(DIR_MODE);
    }
    builder.create(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(DIR_MODE))?;
    }
    Ok(())
}

/// Account ids of folders under `root` that hold an `erase-pending` marker.
pub fn pending_erases(root: &Path) -> io::Result<Vec<i64>> {
    let entries = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut ids = Vec::new();
    for entry in entries {
        let entry = entry?;
        let Some(id) = entry.file_name().to_str().and_then(parse_account_id) else {
            continue;
        };
        if AccountPaths::new(root, id).erase_marker().exists() {
            ids.push(id);
        }
    }
    ids.sort_unstable();
    Ok(ids)
}

/// The file naming the signed-in account. Anyone can edit it, so every read is untrusted.
pub mod active_account {
    use super::*;
    use std::io::Write;

    pub fn read(path: &Path) -> Option<i64> {
        let text = fs::read_to_string(path).ok()?;
        parse_account_id(text.strip_suffix('\n').unwrap_or(&text))
    }

    /// Writes a temp file beside the pointer, then renames it over the pointer, so a crash
    /// leaves either the old pointer or the new one.
    pub fn write(path: &Path, id: i64) -> io::Result<()> {
        assert!(id > 0, "account id must be positive, got {id}");
        let mut temp_name = path
            .file_name()
            .expect("pointer path has a file name")
            .to_owned();
        temp_name.push(".tmp");
        let temp = path.with_file_name(temp_name);
        let mut options = fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(POINTER_MODE);
        }
        let mut file = options.open(&temp)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&temp, fs::Permissions::from_mode(POINTER_MODE))?;
        }
        writeln!(file, "{id}")?;
        file.sync_all()?;
        fs::rename(&temp, path)
    }

    pub fn clear(path: &Path) -> io::Result<()> {
        match fs::remove_file(path) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
    }

    /// The signed-in account for launch: the pointer parses, the account folder exists, and
    /// the folder holds no `erase-pending` marker. Anything else means signed out.
    pub fn resolve(pointer: &Path, accounts_root: &Path) -> Option<i64> {
        let id = read(pointer)?;
        let paths = AccountPaths::new(accounts_root, id);
        (paths.dir().is_dir() && !paths.erase_marker().exists()).then_some(id)
    }
}

/// The webview data store for a build mode and account (`None` is the sign-in screen's store).
/// Derived with SHA-256, so it is the same on every run and every Rust version.
pub fn webview_store_id(mock_mode: bool, account: Option<i64>) -> [u8; 16] {
    let mut hasher = Sha256::new();
    hasher.update(STORE_ID_NAMESPACE.as_bytes());
    hasher.update([0, u8::from(mock_mode)]);
    match account {
        Some(id) => {
            assert!(id > 0, "account id must be positive, got {id}");
            hasher.update([1]);
            hasher.update(id.to_be_bytes());
        }
        None => hasher.update([0]),
    }
    let digest = hasher.finalize();
    let mut store_id = [0; 16];
    store_id.copy_from_slice(&digest[..16]);
    store_id
}

/// The webview data folder for `store` under `root` (`<root>/webview/<uuid>`), for the systems
/// that keep webview data in a folder instead of a named store (Windows and Linux). The folders
/// sit beside the account folders, not inside them, because the sign-in screen's store has no
/// account to own a folder.
pub fn webview_data_dir(root: &Path, store: [u8; 16]) -> PathBuf {
    let hex: String = store.iter().map(|byte| format!("{byte:02x}")).collect();
    let uuid = format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    );
    root.join("webview").join(uuid)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[cfg(unix)]
    fn mode(path: &Path) -> u32 {
        use std::os::unix::fs::PermissionsExt;
        fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    fn make_account(root: &Path, id: i64, marked: bool) {
        let paths = AccountPaths::new(root, id);
        ensure_account_dir(&paths).unwrap();
        if marked {
            fs::write(paths.erase_marker(), "").unwrap();
        }
    }

    #[test]
    fn should_give_distinct_stores_distinct_webview_folders() {
        let root = Path::new("/data");
        let signed_out = webview_data_dir(root, webview_store_id(false, None));
        let account = webview_data_dir(root, webview_store_id(false, Some(7)));
        assert_ne!(signed_out, account);
    }

    #[test]
    fn should_give_the_same_store_the_same_webview_folder() {
        let root = Path::new("/data");
        let store = webview_store_id(false, Some(7));
        assert_eq!(webview_data_dir(root, store), webview_data_dir(root, store));
    }

    #[test]
    fn should_name_the_webview_folder_with_the_store_as_a_hyphenated_uuid() {
        let store = [
            0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd,
            0xee, 0xff,
        ];
        let dir = webview_data_dir(Path::new("/data"), store);
        assert_eq!(dir.parent(), Some(Path::new("/data/webview")));
        assert_eq!(
            dir.file_name().unwrap(),
            "00112233-4455-6677-8899-aabbccddeeff"
        );
    }

    #[cfg(unix)]
    #[test]
    fn should_create_a_private_dir_and_its_parents_with_mode_0700() {
        let temp = TempDir::new().unwrap();
        let dir = temp.path().join("webview").join("store");
        create_private_dir(&dir).unwrap();
        assert_eq!(mode(&dir), 0o700);
        assert_eq!(mode(dir.parent().unwrap()), 0o700);
    }

    #[test]
    fn should_build_account_paths_from_the_id() {
        let paths = AccountPaths::new(Path::new("/data/accounts"), 42);
        assert_eq!(paths.dir(), Path::new("/data/accounts/42"));
        assert_eq!(
            paths.database(),
            Path::new("/data/accounts/42/gitthreads.sqlite3")
        );
        assert_eq!(
            paths.erase_marker(),
            Path::new("/data/accounts/42/erase-pending")
        );
    }

    #[test]
    #[should_panic(expected = "account id must be positive")]
    fn should_panic_on_a_non_positive_account_id() {
        AccountPaths::new(Path::new("/data/accounts"), 0);
    }

    #[test]
    fn should_create_account_directories_and_tolerate_a_second_call() {
        let temp = TempDir::new().unwrap();
        let root = temp.path().join("accounts");
        let paths = AccountPaths::new(&root, 7);
        ensure_account_dir(&paths).unwrap();
        assert!(root.is_dir());
        assert!(paths.dir().is_dir());
        ensure_account_dir(&paths).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn should_create_account_directories_with_mode_0700() {
        let temp = TempDir::new().unwrap();
        let root = temp.path().join("accounts");
        let paths = AccountPaths::new(&root, 7);
        ensure_account_dir(&paths).unwrap();
        assert_eq!(mode(&root), 0o700);
        assert_eq!(mode(paths.dir()), 0o700);
        ensure_account_dir(&paths).unwrap();
    }

    #[test]
    fn should_round_trip_the_active_account() {
        let temp = TempDir::new().unwrap();
        let pointer = temp.path().join("active-account");
        active_account::write(&pointer, 12345).unwrap();
        assert_eq!(active_account::read(&pointer), Some(12345));
        active_account::write(&pointer, 9).unwrap();
        assert_eq!(active_account::read(&pointer), Some(9));
        assert!(!temp.path().join("active-account.tmp").exists());
    }

    #[test]
    fn should_overwrite_a_stale_temp_file_when_writing_the_pointer() {
        let temp = TempDir::new().unwrap();
        let pointer = temp.path().join("active-account");
        fs::write(temp.path().join("active-account.tmp"), "stale").unwrap();
        active_account::write(&pointer, 1).unwrap();
        assert_eq!(active_account::read(&pointer), Some(1));
        assert!(!temp.path().join("active-account.tmp").exists());
    }

    #[cfg(unix)]
    #[test]
    fn should_write_the_pointer_with_mode_0600() {
        let temp = TempDir::new().unwrap();
        let pointer = temp.path().join("active-account");
        fs::write(temp.path().join("active-account.tmp"), "stale").unwrap();
        active_account::write(&pointer, 1).unwrap();
        assert_eq!(mode(&pointer), 0o600);
    }

    #[test]
    fn should_read_none_for_a_missing_pointer() {
        let temp = TempDir::new().unwrap();
        assert_eq!(
            active_account::read(&temp.path().join("active-account")),
            None
        );
    }

    #[test]
    fn should_read_none_for_a_pointer_that_is_not_a_positive_id() {
        let temp = TempDir::new().unwrap();
        let pointer = temp.path().join("active-account");
        let cases: [&[u8]; 12] = [
            b"",
            b"\n",
            b"garbage",
            b"-5",
            b"0",
            b"007",
            b"+7",
            b" 7",
            b"7 \n",
            b"7\n\n",
            b"99999999999999999999",
            b"../1",
        ];
        for content in cases {
            fs::write(&pointer, content).unwrap();
            assert_eq!(
                active_account::read(&pointer),
                None,
                "{}",
                String::from_utf8_lossy(content)
            );
        }
        fs::write(&pointer, [0xff, 0xfe, b'1']).unwrap();
        assert_eq!(active_account::read(&pointer), None);
    }

    #[test]
    fn should_read_a_pointer_without_a_trailing_newline() {
        let temp = TempDir::new().unwrap();
        let pointer = temp.path().join("active-account");
        fs::write(&pointer, "88").unwrap();
        assert_eq!(active_account::read(&pointer), Some(88));
    }

    #[test]
    fn should_read_none_when_the_pointer_is_a_directory() {
        let temp = TempDir::new().unwrap();
        let pointer = temp.path().join("active-account");
        fs::create_dir(&pointer).unwrap();
        assert_eq!(active_account::read(&pointer), None);
    }

    #[test]
    fn should_clear_a_missing_pointer_without_error() {
        let temp = TempDir::new().unwrap();
        let pointer = temp.path().join("active-account");
        active_account::clear(&pointer).unwrap();
        active_account::write(&pointer, 3).unwrap();
        active_account::clear(&pointer).unwrap();
        assert!(!pointer.exists());
    }

    #[test]
    fn should_resolve_none_when_the_account_folder_is_missing() {
        let temp = TempDir::new().unwrap();
        let root = temp.path().join("accounts");
        let pointer = temp.path().join("active-account");
        active_account::write(&pointer, 5).unwrap();
        assert_eq!(active_account::resolve(&pointer, &root), None);
    }

    #[test]
    fn should_resolve_none_when_the_account_folder_is_marked() {
        let temp = TempDir::new().unwrap();
        let root = temp.path().join("accounts");
        let pointer = temp.path().join("active-account");
        make_account(&root, 5, true);
        active_account::write(&pointer, 5).unwrap();
        assert_eq!(active_account::resolve(&pointer, &root), None);
    }

    #[test]
    fn should_resolve_the_account_when_its_folder_exists() {
        let temp = TempDir::new().unwrap();
        let root = temp.path().join("accounts");
        let pointer = temp.path().join("active-account");
        make_account(&root, 5, false);
        active_account::write(&pointer, 5).unwrap();
        assert_eq!(active_account::resolve(&pointer, &root), Some(5));
    }

    #[test]
    fn should_resolve_none_without_a_pointer() {
        let temp = TempDir::new().unwrap();
        let root = temp.path().join("accounts");
        make_account(&root, 5, false);
        assert_eq!(
            active_account::resolve(&temp.path().join("active-account"), &root),
            None
        );
    }

    #[test]
    fn should_pin_the_store_id_derivation() {
        let id = webview_store_id(false, Some(42));
        let hex: String = id.iter().map(|byte| format!("{byte:02x}")).collect();
        assert_eq!(hex, "93ffe7d18d0f906e08f7d902c5c8602e");
    }

    #[test]
    fn should_give_distinct_store_ids() {
        let cases = [
            (
                "per account",
                webview_store_id(false, Some(1)),
                webview_store_id(false, Some(2)),
            ),
            (
                "live and mock for an account",
                webview_store_id(false, Some(1)),
                webview_store_id(true, Some(1)),
            ),
            (
                "live and mock when signed out",
                webview_store_id(false, None),
                webview_store_id(true, None),
            ),
            (
                "signed out and account 1",
                webview_store_id(false, None),
                webview_store_id(false, Some(1)),
            ),
            (
                "signed out and account 2",
                webview_store_id(false, None),
                webview_store_id(false, Some(2)),
            ),
            (
                "signed out and account 42",
                webview_store_id(false, None),
                webview_store_id(false, Some(42)),
            ),
            (
                "signed out and the largest account id",
                webview_store_id(false, None),
                webview_store_id(false, Some(i64::MAX)),
            ),
        ];
        for (name, first, second) in cases {
            assert_ne!(first, second, "case {name}");
        }
    }

    #[test]
    fn should_list_only_marked_account_folders() {
        let temp = TempDir::new().unwrap();
        let root = temp.path().join("accounts");
        make_account(&root, 30, true);
        make_account(&root, 4, true);
        make_account(&root, 5, false);
        assert_eq!(pending_erases(&root).unwrap(), vec![4, 30]);
    }

    #[test]
    fn should_ignore_entries_whose_names_are_not_account_ids() {
        let temp = TempDir::new().unwrap();
        let root = temp.path().join("accounts");
        make_account(&root, 4, true);
        for name in ["0", "-3", "007", "abc", "9999999999999999999999", ".hidden"] {
            let dir = root.join(name);
            fs::create_dir(&dir).unwrap();
            fs::write(dir.join("erase-pending"), "").unwrap();
        }
        fs::write(root.join("12"), "").unwrap();
        assert_eq!(pending_erases(&root).unwrap(), vec![4]);
    }

    #[test]
    fn should_list_nothing_when_the_accounts_directory_is_missing() {
        let temp = TempDir::new().unwrap();
        assert!(
            pending_erases(&temp.path().join("accounts"))
                .unwrap()
                .is_empty()
        );
    }
}
