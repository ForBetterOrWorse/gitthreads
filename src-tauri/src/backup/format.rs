use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use thiserror::Error;
use ts_rs::TS;

use crate::dto::{
    AlertScope, AttentionCategory, AutoDoneFilterConditions, CloseReason, SubjectState, SubjectType,
};
use crate::news::Source;

pub const BACKUP_FORMAT: &str = "gitthreads-backup";
/// Any change to what an export writes raises it. `pnpm db:migration` says which version a change needs.
pub const BACKUP_VERSION: u32 = 7;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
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
    /// Keyboard shortcuts that differ from the defaults, keyed by action, with `None` for no key.
    /// Export always writes it. A backup without it leaves the current keys alone. Rust doesn't
    /// check it, because only the webview knows the actions and keys, and it drops bad ones on
    /// import.
    pub shortcut_keys: Option<BTreeMap<String, Option<String>>>,
    /// The zoom level in percent. Export always writes it. A backup without it leaves the current
    /// level alone. Rust doesn't check it, because the webview knows the levels it offers.
    pub zoom: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct BackupReadProjectChanges {
    pub enabled: bool,
    pub turned_off_by_app: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct BackupAccount {
    pub id: i64,
    pub login: String,
    pub avatar_url: String,
    pub alert_rules: Vec<BackupAlertRule>,
    /// Every Auto-done rule, oldest first. Backups made before version 5 have switches instead. Import
    /// never removes a rule.
    #[serde(default)]
    pub auto_done_filters: Vec<BackupAutoDoneFilter>,
    /// The Auto-done switches of backups made before version 5.
    #[serde(default, skip_serializing)]
    #[cfg_attr(test, ts(skip))]
    pub(super) auto_done_rules: Vec<BackupAutoDoneRule>,
    /// The bots with their own switches in backups made before version 5. Version 2 has none.
    #[serde(default, skip_serializing)]
    #[cfg_attr(test, ts(skip))]
    pub(super) auto_done_bots: Vec<BackupAutoDoneBot>,
    /// The Read project changes setting, and whether the app turned it off after losing its scope.
    /// Missing in backups made before version 4, and then import keeps the current setting.
    #[serde(default)]
    pub read_project_changes: Option<BackupReadProjectChanges>,
    pub threads: Vec<BackupThread>,
    pub attention_events: Vec<BackupAttentionEvent>,
    /// Missing in a backup made before news posts had bookmarks.
    #[serde(default)]
    pub news_bookmarks: Vec<BackupNewsPost>,
}

/// One bookmarked news post, whole, because its feed lists only recent posts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct BackupNewsPost {
    pub guid: String,
    pub source: Source,
    pub title: String,
    pub url: String,
    pub published_at: String,
    pub kind: Option<String>,
    pub labels: Vec<String>,
    /// Untrusted text, because anyone can edit a backup file. Import sanitizes it again.
    pub body_html: String,
    pub read: bool,
    pub done: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct BackupAlertRule {
    pub scope: AlertScope,
    pub key: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub struct BackupAutoDoneFilter {
    pub conditions: AutoDoneFilterConditions,
    pub enabled: bool,
}

/// One Auto-done switch of a backup made before version 5.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(super) enum OldSwitch {
    YourPrMerged,
    YourPrClosed,
    YourIssueClosed,
    OtherPrOpened,
    OtherPrMerged,
    OtherPrClosed,
    OtherIssueOpened,
    OtherIssueClosed,
    BotPrOpened,
    BotPrMerged,
    BotPrClosed,
    BotIssueOpened,
    BotIssueClosed,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct BackupAutoDoneRule {
    pub(super) rule: OldSwitch,
    pub(super) enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct BackupAutoDoneBot {
    /// Normalized login, such as `dependabot`.
    pub(super) login: String,
    /// The bot's On switches. Only the `bot-*` ones are valid.
    pub(super) rules: Vec<OldSwitch>,
}

/// The `thread` columns a backup carries: what only the user has, and what a row needs to show before
/// a sync sees it. The other columns are left out because the app rebuilds them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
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
    /// Missing in a backup made before the app had reminders, as is `reminder_seen_at`.
    pub reminder_at: Option<String>,
    /// Kept so that an import doesn't alert again for a reminder the user has seen.
    pub reminder_seen_at: Option<String>,
    pub is_done: bool,
    pub subject_html_url: Option<String>,
    pub unread_since: Option<String>,
    /// Missing in a backup made before the app stored it.
    #[serde(default)]
    pub never_read_before: bool,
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
#[cfg_attr(test, derive(TS))]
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
    use crate::db::alert_rules;
    use crate::dto::OwnerType;
    use std::io::ErrorKind;
    use ts_rs::{Config, TypeVisitor};

    /// The declaration of each type a backup file is made of, by name.
    struct Declarations {
        config: Config,
        found: BTreeMap<String, String>,
    }

    impl TypeVisitor for Declarations {
        fn visit<T: TS + 'static + ?Sized>(&mut self) {
            // Only declared types have a path. The rest are numbers, strings, lists, and maps.
            if T::output_path().is_none() || self.found.contains_key(&T::ident(&self.config)) {
                return;
            }
            let declaration = without_comments(&T::decl(&self.config));
            self.found.insert(T::ident(&self.config), declaration);
            T::visit_dependencies(self);
        }
    }

    fn without_comments(declaration: &str) -> String {
        let mut text = String::new();
        let mut rest = declaration;
        while let Some((before, comment)) = rest.split_once("/**") {
            text.push_str(before);
            rest = comment.split_once("*/").expect("a comment ends").1;
        }
        text.push_str(rest);
        text.split_whitespace().collect::<Vec<_>>().join(" ")
    }

    /// Every field of a backup file and every value a field can hold, one type per line.
    fn describe_format() -> String {
        let mut types = Declarations {
            config: Config::default(),
            found: BTreeMap::new(),
        };
        types.visit::<Backup>();
        // `ownerType` is text in the file, and import accepts only these values.
        types.visit::<OwnerType>();
        // An alert rule's key is text too, and import refuses a group or category it doesn't know.
        let alert_keys = alert_rules::defaults()
            .into_iter()
            .map(|rule| format!("alert rule {}:{}", rule.scope.as_str(), rule.key));
        let mut lines: Vec<String> = types.found.into_values().chain(alert_keys).collect();
        lines.push(String::new());
        lines.join("\n")
    }

    #[test]
    fn should_match_the_listed_format_of_the_current_version() {
        let path = format!(
            "{}/src/backup/samples/v{BACKUP_VERSION}.format.txt",
            env!("CARGO_MANIFEST_DIR")
        );
        let format = describe_format();
        if std::env::var_os("GITTHREADS_UPDATE_BACKUP_FORMAT").is_some() {
            std::fs::write(&path, &format).unwrap();
        }
        let listed = std::fs::read_to_string(&path).unwrap_or_default();
        let changed: Vec<String> = [(&listed, &format, '-'), (&format, &listed, '+')]
            .into_iter()
            .flat_map(|(from, other, sign)| {
                from.lines()
                    .filter(|line| !other.lines().any(|known| known == *line))
                    .map(move |line| format!("{sign} {line}"))
            })
            .collect();
        assert!(
            listed == format,
            "The backup format differs from {path}. Run `pnpm db:migration` to see which version \
             this change needs, and set BACKUP_VERSION to it. Then update that version's sample, and \
             its list with `GITTHREADS_UPDATE_BACKUP_FORMAT=1 cargo test --manifest-path \
             src-tauri/Cargo.toml should_match_the_listed_format`.\n{}",
            changed.join("\n")
        );
    }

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
