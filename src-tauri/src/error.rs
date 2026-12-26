use serde::{Serialize, Serializer};

use crate::auth::credentials::CredentialError;
use crate::db::OpenError;

/// Internal failures. Commands return them to the UI as their message string.
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("database error: {0}")]
    Database(#[from] rusqlite::Error),
    #[error(transparent)]
    Credential(#[from] CredentialError),
    #[error("file system error: {0}")]
    Io(#[from] std::io::Error),
    #[error("only http and https links can be opened")]
    InvalidLink,
    #[error("could not open the link")]
    OpenLink,
    #[error("could not copy the link")]
    CopyLink,
    #[error("the thread has no GitHub page to open")]
    ThreadNotFound,
    #[error("only github.com pages can be opened for a thread")]
    ForeignLink,
    #[error("a newer version of GitThreads saved the data file")]
    DataNewerThanApp,
    #[error("no account is signed in")]
    SignedOut,
    #[error("the alert rule is not valid")]
    InvalidAlertRule,
    #[error("the Auto-done rule is not valid")]
    InvalidAutoDoneFilter,
    #[error("the reminder time is not valid")]
    InvalidReminderTime,
    #[error("the search level is not valid")]
    InvalidSearchLevel,
    #[error("Use only letters, numbers, and hyphens.")]
    InvalidBotLogin,
    #[error("a whole-thread item is read through its thread")]
    WholeThreadAttention,
}

impl From<OpenError> for AppError {
    fn from(error: OpenError) -> Self {
        match error {
            OpenError::SchemaTooNew { .. } => Self::DataNewerThanApp,
            OpenError::Sqlite(error) => Self::Database(error),
        }
    }
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn should_serialize_as_the_message_string() {
        assert_eq!(
            serde_json::to_value(AppError::SignedOut).unwrap(),
            "no account is signed in"
        );
        assert_eq!(
            serde_json::to_value(AppError::Credential(CredentialError::Write)).unwrap(),
            "could not save the credential"
        );
    }
}
