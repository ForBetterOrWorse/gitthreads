use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use secrecy::{ExposeSecret, SecretString};
use serde::{Deserialize, Serialize};

use crate::diagnostics::event::CredentialOp;
use crate::diagnostics::{self, DiagEvent};
use crate::dto::AuthMethod;

/// One credential item per GitHub account: Keychain user `github-token-<id>`, mock file
/// `mock-token-<id>`.
const TOKEN_ITEM_STEM: &str = "github-token";
const MOCK_TOKEN_FILE_STEM: &str = "mock-token";
#[cfg(unix)]
const PRIVATE_FILE_MODE: u32 = 0o600;

/// Messages are fixed strings: neither the token nor the store's raw error ever reaches them.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum CredentialError {
    #[error("the credential store is unavailable")]
    Unavailable,
    #[error("could not read the stored credential")]
    Read,
    #[error("could not save the credential")]
    Write,
    #[error("could not delete the stored credential")]
    Delete,
}

/// What the store holds. Timestamps are RFC 3339 strings, the same form as the account's token expiry.
/// Expiry fields and `refresh_token` are `None` when the sign-in has no expiry to track.
///
/// Token fields are `SecretString`, which has no `Serialize`, so a credential cannot reach the
/// webview through a command, an event, or a binding. Storage goes through `StoredCredential`.
#[derive(Clone)]
pub enum Credential {
    Pat {
        token: SecretString,
    },
    OAuth {
        access_token: SecretString,
        access_expires_at: Option<String>,
        refresh_token: Option<SecretString>,
        refresh_expires_at: Option<String>,
    },
}

/// The stored JSON form of a `Credential`. Private: it is the only place a token is a plain `String`
/// that can be serialized.
#[derive(Serialize, Deserialize)]
#[serde(
    tag = "method",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
enum StoredCredential {
    Pat {
        token: String,
    },
    OAuth {
        access_token: String,
        access_expires_at: Option<String>,
        refresh_token: Option<String>,
        refresh_expires_at: Option<String>,
    },
}

impl From<&Credential> for StoredCredential {
    fn from(credential: &Credential) -> Self {
        match credential {
            Credential::Pat { token } => Self::Pat {
                token: token.expose_secret().to_owned(),
            },
            Credential::OAuth {
                access_token,
                access_expires_at,
                refresh_token,
                refresh_expires_at,
            } => Self::OAuth {
                access_token: access_token.expose_secret().to_owned(),
                access_expires_at: access_expires_at.clone(),
                refresh_token: refresh_token
                    .as_ref()
                    .map(|token| token.expose_secret().to_owned()),
                refresh_expires_at: refresh_expires_at.clone(),
            },
        }
    }
}

impl From<StoredCredential> for Credential {
    fn from(stored: StoredCredential) -> Self {
        match stored {
            StoredCredential::Pat { token } => Self::Pat {
                token: token.into(),
            },
            StoredCredential::OAuth {
                access_token,
                access_expires_at,
                refresh_token,
                refresh_expires_at,
            } => Self::OAuth {
                access_token: access_token.into(),
                access_expires_at,
                refresh_token: refresh_token.map(SecretString::from),
                refresh_expires_at,
            },
        }
    }
}

/// Prints the variant only, so a credential never reaches a log or an error through `{:?}`.
impl std::fmt::Debug for Credential {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Pat { .. } => f.write_str("Credential::Pat"),
            Self::OAuth { .. } => f.write_str("Credential::OAuth"),
        }
    }
}

impl Credential {
    pub fn pat(token: &str) -> Self {
        Self::Pat {
            token: token.into(),
        }
    }

    /// The token to send in `Authorization`.
    pub fn access_token(&self) -> &SecretString {
        match self {
            Self::Pat { token } => token,
            Self::OAuth { access_token, .. } => access_token,
        }
    }

    /// Whether `token` is this credential's access token, so a caller can compare without reading
    /// either token's text.
    pub fn has_access_token(&self, token: &SecretString) -> bool {
        self.access_token().expose_secret() == token.expose_secret()
    }

    /// The access token's text, for tests that assert on it.
    #[cfg(test)]
    pub fn exposed_access_token(&self) -> &str {
        self.access_token().expose_secret()
    }

    /// The refresh token's text, for tests that assert on it.
    #[cfg(test)]
    pub fn exposed_refresh_token(&self) -> Option<&str> {
        match self {
            Self::Pat { .. } => None,
            Self::OAuth { refresh_token, .. } => {
                refresh_token.as_ref().map(ExposeSecret::expose_secret)
            }
        }
    }

    pub fn auth_method(&self) -> AuthMethod {
        match self {
            Self::Pat { .. } => AuthMethod::Pat,
            Self::OAuth { .. } => AuthMethod::OAuth,
        }
    }

    fn encode(&self) -> String {
        serde_json::to_string(&StoredCredential::from(self)).unwrap_or_default()
    }

    /// A value that is not a serialized credential is a bare token from an install that predates sign-in methods.
    fn decode(value: &str) -> Self {
        serde_json::from_str::<StoredCredential>(value)
            .map(Self::from)
            .unwrap_or_else(|_| Self::pat(value))
    }
}

/// Each item belongs to one GitHub account, keyed by its user id.
pub trait CredentialStore: Send + Sync {
    fn get(&self, account_id: i64) -> Result<Option<Credential>, CredentialError>;
    fn set(&self, account_id: i64, credential: &Credential) -> Result<(), CredentialError>;
    /// Deleting a credential that does not exist succeeds.
    fn delete(&self, account_id: i64) -> Result<(), CredentialError>;
}

pub(super) fn record_failure(op: CredentialOp) {
    diagnostics::record(DiagEvent::CredentialFailed { op });
}

fn keychain_user(account_id: i64) -> String {
    format!("{TOKEN_ITEM_STEM}-{account_id}")
}

pub struct KeychainStore {
    service: String,
}

impl KeychainStore {
    pub fn new(service: &str) -> Self {
        Self {
            service: service.to_owned(),
        }
    }

    fn entry(&self, account_id: i64) -> Result<keyring::Entry, CredentialError> {
        keyring::Entry::new(&self.service, &keychain_user(account_id))
            .map_err(|_| CredentialError::Unavailable)
    }

    fn read(&self, account_id: i64) -> Result<Option<Credential>, CredentialError> {
        match self.entry(account_id)?.get_password() {
            Ok(value) => Ok(Some(Credential::decode(&value))),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(CredentialError::Read),
        }
    }

    fn write(&self, account_id: i64, credential: &Credential) -> Result<(), CredentialError> {
        self.entry(account_id)?
            .set_password(&credential.encode())
            .map_err(|_| CredentialError::Write)
    }
}

impl CredentialStore for KeychainStore {
    fn get(&self, account_id: i64) -> Result<Option<Credential>, CredentialError> {
        self.read(account_id)
            .inspect_err(|_| record_failure(CredentialOp::Read))
    }

    fn set(&self, account_id: i64, credential: &Credential) -> Result<(), CredentialError> {
        self.write(account_id, credential)
            .inspect_err(|_| record_failure(CredentialOp::Write))
    }

    fn delete(&self, account_id: i64) -> Result<(), CredentialError> {
        match self.entry(account_id)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err(CredentialError::Delete),
        }
    }
}

/// Plain-text token files for mock mode only, one per account. Mock mode refuses real-shaped tokens
/// before they reach it.
pub struct FileStore {
    dir: PathBuf,
}

impl FileStore {
    pub fn in_dir(data_dir: &Path) -> Self {
        Self {
            dir: data_dir.to_path_buf(),
        }
    }

    pub fn path(&self, account_id: i64) -> PathBuf {
        self.dir
            .join(format!("{MOCK_TOKEN_FILE_STEM}-{account_id}"))
    }

    fn write(&self, account_id: i64, value: &str) -> io::Result<()> {
        let path = self.path(account_id);
        let mut options = OpenOptions::new();
        options.write(true).create(true).truncate(true);
        // Windows has no mode bits to set. The app data folder under `%APPDATA%` inherits the user
        // profile's ACL, which already limits access to the user.
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(PRIVATE_FILE_MODE);
        }
        let mut file = options.open(&path)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&path, fs::Permissions::from_mode(PRIVATE_FILE_MODE))?;
        }
        file.write_all(value.as_bytes())
    }
}

impl CredentialStore for FileStore {
    fn get(&self, account_id: i64) -> Result<Option<Credential>, CredentialError> {
        match fs::read_to_string(self.path(account_id)) {
            Ok(value) if value.trim().is_empty() => Ok(None),
            Ok(value) => Ok(Some(Credential::decode(value.trim()))),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(_) => Err(CredentialError::Read),
        }
        .inspect_err(|_| record_failure(CredentialOp::Read))
    }

    fn set(&self, account_id: i64, credential: &Credential) -> Result<(), CredentialError> {
        self.write(account_id, &credential.encode())
            .map_err(|_| CredentialError::Write)
            .inspect_err(|_| record_failure(CredentialOp::Write))
    }

    fn delete(&self, account_id: i64) -> Result<(), CredentialError> {
        match fs::remove_file(self.path(account_id)) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err(CredentialError::Delete),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::diagnostics::test_log::lines_on_this_thread;

    const ID: i64 = 42;

    /// `Credential` has no `PartialEq`; its stored JSON is what a store must round-trip.
    fn encoded(
        result: Result<Option<Credential>, CredentialError>,
    ) -> Result<Option<String>, CredentialError> {
        result.map(|credential| credential.map(|credential| credential.encode()))
    }

    #[test]
    fn should_round_trip_a_token_through_the_file_store() {
        let dir = tempfile::tempdir().unwrap();
        let store = FileStore::in_dir(dir.path());
        assert_eq!(encoded(store.get(ID)), Ok(None));
        store.set(ID, &Credential::pat("ghp_mock")).unwrap();
        assert_eq!(
            encoded(store.get(ID)),
            Ok(Some(Credential::pat("ghp_mock").encode()))
        );
        store.set(ID, &Credential::pat("ghp_expiring")).unwrap();
        assert_eq!(
            encoded(store.get(ID)),
            Ok(Some(Credential::pat("ghp_expiring").encode()))
        );
        store.delete(ID).unwrap();
        assert_eq!(encoded(store.get(ID)), Ok(None));
        assert!(!store.path(ID).exists());
    }

    #[test]
    fn should_keep_a_separate_credential_for_each_account() {
        let dir = tempfile::tempdir().unwrap();
        let store = FileStore::in_dir(dir.path());
        store.set(42, &Credential::pat("ghp_mock")).unwrap();
        store.set(99, &Credential::pat("ghp_other")).unwrap();
        assert_eq!(
            encoded(store.get(42)),
            Ok(Some(Credential::pat("ghp_mock").encode()))
        );
        assert_eq!(
            encoded(store.get(99)),
            Ok(Some(Credential::pat("ghp_other").encode()))
        );
        assert_eq!(store.path(42), dir.path().join("mock-token-42"));
        store.delete(42).unwrap();
        assert_eq!(encoded(store.get(42)), Ok(None));
        assert_eq!(
            encoded(store.get(99)),
            Ok(Some(Credential::pat("ghp_other").encode()))
        );
    }

    #[test]
    fn should_name_the_keychain_item_after_the_account_id() {
        assert_eq!(keychain_user(42), "github-token-42");
        assert_ne!(keychain_user(42), keychain_user(99));
    }

    #[test]
    fn should_succeed_when_deleting_a_missing_credential() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(FileStore::in_dir(dir.path()).delete(ID), Ok(()));
    }

    #[test]
    fn should_replace_the_token_file_when_it_exists() {
        let dir = tempfile::tempdir().unwrap();
        let store = FileStore::in_dir(dir.path());
        fs::write(store.path(ID), "old").unwrap();
        store.set(ID, &Credential::pat("ghp_mock")).unwrap();
        assert_eq!(
            encoded(store.get(ID)),
            Ok(Some(Credential::pat("ghp_mock").encode()))
        );
    }

    #[cfg(unix)]
    #[test]
    fn should_write_the_token_file_with_mode_0600_even_when_it_exists() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let store = FileStore::in_dir(dir.path());
        fs::write(store.path(ID), "old").unwrap();
        fs::set_permissions(store.path(ID), fs::Permissions::from_mode(0o644)).unwrap();
        store.set(ID, &Credential::pat("ghp_mock")).unwrap();
        let mode = fs::metadata(store.path(ID)).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
    }

    #[test]
    fn should_keep_the_token_out_of_error_messages() {
        let dir = tempfile::tempdir().unwrap();
        let store = FileStore::in_dir(&dir.path().join("missing-dir"));
        let error = store.set(ID, &Credential::pat("ghp_mock")).unwrap_err();
        assert!(!error.to_string().contains("ghp_mock"));
        assert!(!format!("{error:?}").contains("ghp_mock"));
    }

    #[test]
    fn should_record_one_line_for_a_failed_read_or_write_and_none_for_a_missing_entry() {
        let dir = tempfile::tempdir().unwrap();
        let store = FileStore::in_dir(dir.path());
        let missing = lines_on_this_thread(|| {
            assert_eq!(encoded(store.get(ID)), Ok(None));
        });
        assert_eq!(missing, Vec::<String>::new());

        // A folder where the token file belongs can be neither read nor written.
        fs::create_dir(store.path(ID)).unwrap();
        let read = lines_on_this_thread(|| {
            assert_eq!(encoded(store.get(ID)), Err(CredentialError::Read));
        });
        assert_eq!(read, ["WARN credential.failed op=read"]);
        let write = lines_on_this_thread(|| {
            assert_eq!(
                store.set(ID, &Credential::pat("ghp_mock")),
                Err(CredentialError::Write)
            );
        });
        assert_eq!(write, ["WARN credential.failed op=write"]);
    }

    fn oauth(refresh: bool) -> Credential {
        Credential::OAuth {
            access_token: "gho_mock".into(),
            access_expires_at: refresh.then(|| "2026-11-17T14:00:00Z".to_owned()),
            refresh_token: refresh.then(|| "ghr_mock".into()),
            refresh_expires_at: refresh.then(|| "2027-05-17T06:00:00Z".to_owned()),
        }
    }

    #[test]
    fn should_read_a_plain_legacy_string_as_a_pat() {
        let dir = tempfile::tempdir().unwrap();
        let store = FileStore::in_dir(dir.path());
        fs::write(store.path(ID), "ghp_mock\n").unwrap();
        assert_eq!(
            encoded(store.get(ID)),
            Ok(Some(Credential::pat("ghp_mock").encode()))
        );
        fs::write(store.path(ID), "12345").unwrap();
        assert_eq!(
            encoded(store.get(ID)),
            Ok(Some(Credential::pat("12345").encode()))
        );
    }

    #[test]
    fn should_round_trip_each_credential_variant() {
        let dir = tempfile::tempdir().unwrap();
        let store = FileStore::in_dir(dir.path());
        for credential in [Credential::pat("ghp_mock"), oauth(true), oauth(false)] {
            store.set(ID, &credential).unwrap();
            assert_eq!(encoded(store.get(ID)), Ok(Some(credential.encode())));
        }
    }

    #[test]
    fn should_serialize_with_a_method_tag_and_camel_case_fields() {
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&Credential::pat("ghp_mock").encode())
                .unwrap(),
            serde_json::json!({"method": "pat", "token": "ghp_mock"})
        );
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&oauth(true).encode()).unwrap(),
            serde_json::json!({
                "method": "oauth",
                "accessToken": "gho_mock",
                "accessExpiresAt": "2026-11-17T14:00:00Z",
                "refreshToken": "ghr_mock",
                "refreshExpiresAt": "2027-05-17T06:00:00Z"
            })
        );
    }

    #[test]
    fn should_keep_tokens_out_of_debug_output() {
        let text = format!("{:?}{:?}", Credential::pat("ghp_mock"), oauth(true));
        assert!(!text.contains("mock"));
    }
}
