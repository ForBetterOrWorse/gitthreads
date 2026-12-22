use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use thiserror::Error;
use ts_rs::TS;

use crate::dto::{
    AlertScope, AttentionCategory, AutoDoneRule, CloseReason, SubjectState, SubjectType,
};

pub const BACKUP_FORMAT: &str = "gitthreads-backup";
pub const BACKUP_VERSION: u32 = 4;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Backup {
    /// Must equal `BACKUP_FORMAT`.
    pub format: String,
    /// A version above `BACKUP_VERSION` is refused.
    pub version: u32,
    /// RFC 3339.
    pub exported_at: String,
    pub preferences: BackupPreferences,
    /// Export writes exactly one account (the signed-in one). Import accepts only that account.
    pub accounts: Vec<BackupAccount>,
}

/// The webview's color mode setting.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum ColorMode {
    Auto,
    Light,
    Dark,
    DarkDimmed,
}

/// The current value of every device setting, defaults included.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct BackupPreferences {
    pub color_mode: ColorMode,
    pub single_key_shortcuts: bool,
    /// Sidebar rows whose On/Off state differs from the default, keyed by rule id (`scope:key`).
    /// Export always writes it. A backup without it leaves the current choices alone.
    pub sidebar_rows: Option<BTreeMap<String, bool>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupReadProjectChanges {
    pub enabled: bool,
    pub turned_off_by_app: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupAccount {
    pub id: i64,
    pub login: String,
    pub avatar_url: String,
    pub alert_rules: Vec<BackupAlertRule>,
    /// Export writes all 13 rules. A backup without the field leaves the local rules alone.
    #[serde(default)]
    pub auto_done_rules: Vec<BackupAutoDoneRule>,
    /// Every listed bot with its On switches. A backup without the field (version 2) lists no
    /// bots, and import never removes a bot.
    #[serde(default)]
    pub auto_done_bots: Vec<BackupAutoDoneBot>,
    /// The Read project changes setting, and whether the app turned it off after losing its scope.
    /// Missing in backups made before version 4, and then import keeps the current setting.
    #[serde(default)]
    pub read_project_changes: Option<BackupReadProjectChanges>,
    pub threads: Vec<BackupThread>,
    pub attention_events: Vec<BackupAttentionEvent>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupAlertRule {
    pub scope: AlertScope,
    pub key: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupAutoDoneRule {
    pub rule: AutoDoneRule,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupAutoDoneBot {
    /// Normalized login, such as `dependabot`.
    pub login: String,
    /// The Bots switches that are On. Only `is_bot_rule()` rules are valid.
    pub rules: Vec<AutoDoneRule>,
}

/// Every `thread` column except `latest_comment_body`, `checked_for`, `first_new_fragment`,
/// `first_new_anchor`, `ci_pr_number`, `ci_pr_checked_for`, `head_branch_exists`, `head_branch_deletable`,
/// `opened_by_bot`, the `author_*` columns, `can_write_base`, `check_status`, and the `ci_run_*` match
/// columns, which the next sync rebuilds.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupThread {
    pub id: String,
    pub repo_full_name: String,
    pub repo_owner: String,
    pub repo_name: String,
    pub repo_private: bool,
    pub repo_html_url: String,
    pub subject_type: SubjectType,
    pub subject_title: String,
    pub subject_url: Option<String>,
    pub subject_number: Option<i64>,
    pub reason: String,
    pub unread_remote: bool,
    pub local_unread: bool,
    pub updated_at: String,
    pub last_read_at: Option<String>,
    pub bookmarked: bool,
    pub bookmarked_at: Option<String>,
    pub is_done: bool,
    pub subject_html_url: Option<String>,
    pub unread_since: Option<String>,
    pub repo_owner_avatar_url: String,
    /// GitHub's `owner.type` as the database stores it (`User` or `Organization`).
    pub owner_type: String,
    pub is_author: bool,
    pub subject_state: Option<SubjectState>,
    pub close_reason: Option<CloseReason>,
    pub is_draft: bool,
    pub unsubscribed: bool,
}

/// Every `attention_event` column except `teams`, which a check derives from GitHub.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupAttentionEvent {
    pub thread_id: String,
    pub event_id: String,
    pub category: AttentionCategory,
    pub created_at: String,
    pub read: bool,
    pub cleared: bool,
    pub fragment: Option<String>,
}

/// Why an import failed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Error, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum BackupError {
    /// Not JSON, or JSON without the backup marker.
    #[error("the file is not a GitThreads backup")]
    NotABackup,
    /// A newer GitThreads made the backup.
    #[error("the backup was made by a newer version")]
    TooNew,
    /// The marker is present but the content is truncated or fails validation.
    #[error("the backup is damaged")]
    Damaged,
    /// The backup holds an account other than the signed-in one. Nothing was written.
    #[serde(rename_all = "camelCase")]
    #[error("the backup is not for {signed_in}")]
    OtherAccount {
        /// The signed-in account's login.
        signed_in: String,
    },
    /// Reading the file or the merge transaction failed for a reason other than the data.
    #[error("the import failed")]
    Other,
}

/// Why an export failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Error, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum ExportError {
    #[error("the disk is full")]
    DiskFull,
    #[error("no access to that location")]
    NoAccess,
    #[error("the export failed")]
    Other,
}

impl ExportError {
    /// Maps the kind of the error from writing the file.
    pub fn from_io_kind(kind: std::io::ErrorKind) -> Self {
        match kind {
            std::io::ErrorKind::StorageFull => ExportError::DiskFull,
            std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::ReadOnlyFilesystem => {
                ExportError::NoAccess
            }
            _ => ExportError::Other,
        }
    }
}

/// What an import changed that the caller shows or applies.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct ImportSummary {
    pub preferences: BackupPreferences,
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::ErrorKind;

    #[test]
    fn should_map_io_error_kinds_to_export_errors() {
        assert_eq!(
            ExportError::from_io_kind(ErrorKind::StorageFull),
            ExportError::DiskFull
        );
        assert_eq!(
            ExportError::from_io_kind(ErrorKind::PermissionDenied),
            ExportError::NoAccess
        );
        assert_eq!(
            ExportError::from_io_kind(ErrorKind::ReadOnlyFilesystem),
            ExportError::NoAccess
        );
        assert_eq!(
            ExportError::from_io_kind(ErrorKind::NotFound),
            ExportError::Other
        );
    }

    #[test]
    fn should_serialize_color_modes_with_their_setting_names() {
        let names: Vec<String> = [
            ColorMode::Auto,
            ColorMode::Light,
            ColorMode::Dark,
            ColorMode::DarkDimmed,
        ]
        .iter()
        .map(|mode| serde_json::to_string(mode).unwrap())
        .collect();
        assert_eq!(
            names,
            ["\"auto\"", "\"light\"", "\"dark\"", "\"dark_dimmed\""]
        );
    }
}
