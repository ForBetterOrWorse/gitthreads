use jiff::Timestamp;
use rusqlite::Connection;
use tauri::{AppHandle, Manager};

use crate::actions::in_account;
use crate::auth::refresh::{AuthError, fresh_access_token};
use crate::auth::token::{check_scopes, inspect_token};
use crate::db::alert_rules;
use crate::db::permissions;
use crate::db::{auto_done_bots, auto_done_rules};
use crate::diagnostics::event::DbOp;
use crate::dto::{
    AlertRule, AlertScope, AuthMethod, AutoDoneBot, AutoDoneRule, AutoDoneSetting, BotLookup,
    DeviceCode, DeviceSignInFailure, KnownBot, ProjectScopeStatus, ReadProjectChangesSettings,
    SessionStatus, SignInError, StorageCause, validate_bot_login,
};
use crate::error::AppError;
use crate::github::bots;
use crate::state::{AppState, ClosableDb};
use tauri::Emitter;

pub const READ_PROJECT_CHANGES_CHANGED_EVENT: &str = "read-project-changes-changed";

fn validate(scope: AlertScope, key: &str) -> Result<(), AppError> {
    if alert_rules::is_valid_key(scope, key) {
        Ok(())
    } else {
        Err(AppError::InvalidAlertRule)
    }
}

pub fn read_alert_rules(db: &ClosableDb) -> Result<Vec<AlertRule>, AppError> {
    in_account(db, DbOp::Read, alert_rules::list)
}

/// Writes nothing unless every rule is valid, and then every rule or none.
pub fn write_alert_rules(db: &ClosableDb, rules: &[AlertRule]) -> Result<(), AppError> {
    for rule in rules {
        validate(rule.scope, &rule.key)?;
    }
    in_account(db, DbOp::Write, |conn| alert_rules::set_all(conn, rules))
}

/// Every group and category rule with its default applied, then every stored owner and
/// repo rule. An owner or repo with no rule is On.
#[tauri::command]
pub async fn get_alert_rules(app: AppHandle) -> Result<Vec<AlertRule>, AppError> {
    read_alert_rules(&app.state::<AppState>().db)
}

/// The rules one switch press changes: the switch, and the rows above or below it that follow it.
/// The poller reads them on its next tick.
#[tauri::command]
pub async fn set_alert_rules(app: AppHandle, rules: Vec<AlertRule>) -> Result<(), AppError> {
    write_alert_rules(&app.state::<AppState>().db, &rules)
}

/// All 13 auto-done switches in `AutoDoneRule::ALL` order, each On or Off.
#[tauri::command]
pub async fn get_auto_done_rules(app: AppHandle) -> Result<Vec<AutoDoneSetting>, AppError> {
    let on = in_account(
        &app.state::<AppState>().db,
        DbOp::Read,
        auto_done_rules::list,
    )?;
    Ok(AutoDoneRule::ALL
        .into_iter()
        .map(|rule| AutoDoneSetting {
            rule,
            enabled: on.iter().any(|row| row.rule == rule),
        })
        .collect())
}

/// Turning a switch on starts it now, so it acts only on activity from now on. Turning on a
/// switch that is already On keeps its start time.
#[tauri::command]
pub async fn set_auto_done_rule(
    app: AppHandle,
    rule: AutoDoneRule,
    enabled: bool,
) -> Result<(), AppError> {
    in_account(&app.state::<AppState>().db, DbOp::Write, |conn| {
        auto_done_rules::set(conn, rule, enabled, Timestamp::now())
    })
}

#[tauri::command]
pub async fn get_read_project_changes(
    app: AppHandle,
) -> Result<ReadProjectChangesSettings, AppError> {
    in_account(&app.state::<AppState>().db, DbOp::Read, permissions::read)
}

/// Turns off the feature locally, or enables it after checking the current credential. Browser
/// sign-in starts a device flow and returns its code; completion updates the setting in Rust.
#[tauri::command]
pub async fn set_read_project_changes(
    app: AppHandle,
    enabled: bool,
) -> Result<Option<DeviceCode>, SignInError> {
    let state = app.state::<AppState>();
    let before =
        in_account(&state.db, DbOp::Read, permissions::read).map_err(|_| SignInError::Storage {
            cause: StorageCause::Other,
        })?;
    if !enabled {
        in_account(&state.db, DbOp::Write, |conn| {
            permissions::set_enabled(conn, false)
        })
        .map_err(|_| SignInError::Storage {
            cause: StorageCause::Other,
        })?;
        emit_if_settings_changed(&app, &state.db, before);
        return Ok(None);
    }

    if before.enabled {
        return Ok(None);
    }

    let session = state.session.read().await.clone();
    if session.status != SessionStatus::SignedIn {
        return Err(SignInError::Invalid);
    }
    match session.auth_method {
        Some(AuthMethod::OAuth) => {
            crate::commands::device_sign_in::start_project_permission_device_sign_in(app)
                .await
                .map(Some)
                .map_err(device_failure_as_sign_in_error)
        }
        Some(AuthMethod::Pat) => {
            let account = session.account.ok_or(SignInError::Invalid)?;
            let token = fresh_access_token(&state.auth)
                .await
                .map_err(auth_failure_as_sign_in_error)?;
            let info = inspect_token(&state.github, &state.config, &token).await?;
            if info.account.id != account.id {
                return Err(SignInError::OtherAccount {
                    signed_in: account.login,
                    attempted: info.account.login,
                });
            }
            let has_project_scope = info
                .granted_scopes
                .iter()
                .any(|scope| scope == "read:project");
            let scope_status = if has_project_scope {
                check_scopes(&info.granted_scopes)?;
                ProjectScopeStatus::Granted
            } else if info.granted_scopes.iter().any(|scope| scope == "project") {
                ProjectScopeStatus::WriteAccess
            } else {
                check_scopes(&info.granted_scopes)?;
                ProjectScopeStatus::Missing
            };
            in_account(&state.db, DbOp::Write, |conn| {
                permissions::set_scope_status(conn, scope_status)?;
                if scope_status == ProjectScopeStatus::Granted {
                    permissions::set_enabled(conn, true)?;
                }
                Ok(())
            })
            .map_err(|_| SignInError::Storage {
                cause: StorageCause::Other,
            })?;
            emit_if_settings_changed(&app, &state.db, before);
            Ok(None)
        }
        None => Err(SignInError::Invalid),
    }
}

pub(crate) fn emit_if_settings_changed(
    app: &AppHandle,
    db: &ClosableDb,
    before: ReadProjectChangesSettings,
) {
    if in_account(db, DbOp::Read, permissions::read).is_ok_and(|after| after != before) {
        let _ = app.emit(READ_PROJECT_CHANGES_CHANGED_EVENT, ());
    }
}

fn auth_failure_as_sign_in_error(error: AuthError) -> SignInError {
    match error {
        AuthError::SignedOut | AuthError::Rejected => SignInError::Invalid,
        AuthError::Network => SignInError::Offline,
        AuthError::Storage(_) => SignInError::Storage {
            cause: StorageCause::CredentialStore,
        },
    }
}

fn device_failure_as_sign_in_error(error: DeviceSignInFailure) -> SignInError {
    match error {
        DeviceSignInFailure::Offline => SignInError::Offline,
        DeviceSignInFailure::RateLimited { resume_at } => SignInError::RateLimited { resume_at },
        DeviceSignInFailure::ServerError => SignInError::ServerError,
        DeviceSignInFailure::Storage { cause } => SignInError::Storage { cause },
        DeviceSignInFailure::OtherAccount {
            signed_in,
            attempted,
        } => SignInError::OtherAccount {
            signed_in,
            attempted,
        },
        // Only a finished flow can be denied, expire, or return other scopes, and those end
        // through the device sign-in failed event, not this command.
        DeviceSignInFailure::ScopeMismatch
        | DeviceSignInFailure::Denied
        | DeviceSignInFailure::Expired
        | DeviceSignInFailure::Disabled
        | DeviceSignInFailure::Other => SignInError::ServerError,
    }
}

/// Each listed bot with its five switches in `AutoDoneRule::ALL` order, each On or Off.
#[tauri::command]
pub async fn get_auto_done_bots(app: AppHandle) -> Result<Vec<AutoDoneBot>, AppError> {
    let rows = in_account(
        &app.state::<AppState>().db,
        DbOp::Read,
        auto_done_bots::list,
    )?;
    Ok(rows
        .into_iter()
        .map(|bot| AutoDoneBot {
            rules: AutoDoneRule::ALL
                .into_iter()
                .filter(|rule| rule.is_bot_rule())
                .map(|rule| AutoDoneSetting {
                    rule,
                    enabled: bot.rules.iter().any(|(on, _)| *on == rule),
                })
                .collect(),
            login: bot.login,
        })
        .collect())
}

/// Lists a bot. Its switches start On where the matching Bots switch is On.
#[tauri::command]
pub async fn add_auto_done_bot(app: AppHandle, login: String) -> Result<(), AppError> {
    let login = validate_bot_login(&login)?;
    in_account(&app.state::<AppState>().db, DbOp::Write, |conn| {
        auto_done_bots::add(conn, &login, Timestamp::now())
    })
}

#[tauri::command]
pub async fn remove_auto_done_bot(app: AppHandle, login: String) -> Result<(), AppError> {
    let login = validate_bot_login(&login)?;
    in_account(&app.state::<AppState>().db, DbOp::Write, |conn| {
        auto_done_bots::remove(conn, &login)
    })
}

#[tauri::command]
pub async fn set_auto_done_bot_rule(
    app: AppHandle,
    login: String,
    rule: AutoDoneRule,
    enabled: bool,
) -> Result<(), AppError> {
    let login = validate_bot_login(&login)?;
    if !rule.is_bot_rule() {
        return Err(AppError::NotBotRule);
    }
    in_account(&app.state::<AppState>().db, DbOp::Write, |conn| {
        auto_done_bots::set(conn, &login, rule, enabled, Timestamp::now())
    })
}

/// The bots that opened any stored thread, each with its avatar, in login order. A bot whose
/// threads have not been rechecked yet has an empty avatar.
#[tauri::command]
pub async fn known_bots(app: AppHandle) -> Result<Vec<KnownBot>, AppError> {
    in_account(&app.state::<AppState>().db, DbOp::Read, read_known_bots)
}

fn read_known_bots(conn: &Connection) -> rusqlite::Result<Vec<KnownBot>> {
    // One login is one GitHub account, so any of its threads has the right avatar.
    conn.prepare(
        "SELECT bot_login, MAX(bot_avatar_url) FROM thread
         WHERE bot_login IS NOT NULL GROUP BY bot_login ORDER BY bot_login",
    )?
    .query_map([], |row| {
        Ok(KnownBot {
            login: row.get(0)?,
            avatar_url: row.get::<_, Option<String>>(1)?.unwrap_or_default(),
        })
    })?
    .collect()
}

/// Asks GitHub whether the login is a bot account. Every failure to ask is `Unavailable`.
#[tauri::command]
pub async fn look_up_bot(app: AppHandle, login: String) -> Result<BotLookup, AppError> {
    let login = validate_bot_login(&login)?;
    let state = app.state::<AppState>();
    let Ok(token) = fresh_access_token(&state.auth).await else {
        return Ok(BotLookup::Unavailable);
    };
    Ok(bots::look_up_bot(&state.github, &token, &login).await)
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;
    use crate::db::account;
    use crate::db::test_support::temp_db;
    use crate::dto::{Account, AttentionCategory};

    fn signed_in_db() -> (tempfile::TempDir, ClosableDb) {
        let (dir, conn) = temp_db();
        account::upsert(
            &conn,
            &Account {
                id: 7,
                login: "octo".to_owned(),
                avatar_url: "https://avatars/7".to_owned(),
            },
        )
        .unwrap();
        (dir, Mutex::new(Some(conn)))
    }

    fn rule(scope: AlertScope, key: &str, enabled: bool) -> AlertRule {
        AlertRule {
            scope,
            key: key.to_owned(),
            enabled,
        }
    }

    #[test]
    fn should_read_back_written_rules() {
        let (_dir, db) = signed_in_db();
        write_alert_rules(&db, &[rule(AlertScope::Category, "assign", false)]).unwrap();
        write_alert_rules(&db, &[rule(AlertScope::Repo, "acme/web", false)]).unwrap();
        let rules = read_alert_rules(&db).unwrap();
        assert!(rules.contains(&rule(AlertScope::Category, "assign", false)));
        assert!(rules.contains(&rule(AlertScope::Repo, "acme/web", false)));
    }

    #[test]
    fn should_accept_every_valid_rule_shape() {
        let (_dir, db) = signed_in_db();
        for key in alert_rules::GROUP_KEYS {
            write_alert_rules(&db, &[rule(AlertScope::Group, key, false)]).unwrap();
        }
        for category in AttentionCategory::ALL
            .into_iter()
            .filter(|category| category.is_alertable())
        {
            write_alert_rules(&db, &[rule(AlertScope::Category, category.as_str(), false)])
                .unwrap();
        }
        write_alert_rules(&db, &[rule(AlertScope::Owner, "acme", true)]).unwrap();
        write_alert_rules(&db, &[rule(AlertScope::Repo, "acme/web", true)]).unwrap();
    }

    #[test]
    fn should_reject_invalid_rules() {
        let (_dir, db) = signed_in_db();
        let invalid = [
            (AlertScope::Group, "archived"),
            (AlertScope::Group, "merged-and-closed"),
            (AlertScope::Category, "mentions"),
            (AlertScope::Category, "authored-pr"),
            (AlertScope::Category, "team-review-requested"),
            (AlertScope::Owner, ""),
            (AlertScope::Repo, "web"),
            (AlertScope::Repo, "acme/"),
            (AlertScope::Repo, "/web"),
        ];
        for (scope, key) in invalid {
            assert!(
                matches!(
                    write_alert_rules(&db, &[rule(scope, key, true)]),
                    Err(AppError::InvalidAlertRule)
                ),
                "{scope:?} {key:?}"
            );
        }
        assert_eq!(read_alert_rules(&db).unwrap(), alert_rules::defaults());
    }

    #[test]
    fn should_write_no_rule_of_a_press_when_one_is_invalid() {
        let (_dir, db) = signed_in_db();
        let press = [
            rule(AlertScope::Repo, "acme/web", false),
            rule(AlertScope::Owner, "acme", false),
            rule(AlertScope::Repo, "web", false),
        ];
        assert!(matches!(
            write_alert_rules(&db, &press),
            Err(AppError::InvalidAlertRule)
        ));
        assert_eq!(read_alert_rules(&db).unwrap(), alert_rules::defaults());
    }

    #[test]
    fn should_write_every_rule_of_a_press() {
        let (_dir, db) = signed_in_db();
        let press = [
            rule(AlertScope::Repo, "acme/web", false),
            rule(AlertScope::Owner, "acme", false),
            rule(AlertScope::Group, "organizations", false),
        ];
        write_alert_rules(&db, &press).unwrap();
        let rules = read_alert_rules(&db).unwrap();
        for written in &press {
            assert!(rules.contains(written), "{written:?}");
        }
    }

    #[test]
    fn should_fail_when_signed_out() {
        let db: ClosableDb = Mutex::new(None);
        assert!(matches!(read_alert_rules(&db), Err(AppError::SignedOut)));
        assert!(matches!(
            write_alert_rules(&db, &[rule(AlertScope::Owner, "acme", true)]),
            Err(AppError::SignedOut)
        ));
    }

    #[test]
    fn should_return_each_known_bot_with_its_avatar() {
        let (_dir, conn) = temp_db();
        for (id, bot, avatar) in [
            ("1", "renovate", "https://avatars/renovate"),
            ("2", "dependabot", "https://avatars/dependabot"),
            ("3", "renovate", "https://avatars/renovate"),
        ] {
            conn.execute(
                "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                    repo_html_url, subject_type, subject_title, reason, unread_remote,
                    updated_at, bot_login, bot_avatar_url)
                 VALUES (?1, 'acme/web', 'acme', 'web', 0, 'https://github.com/acme/web',
                    'PullRequest', 'Title', 'author', 0, '2026-11-16T06:00:00Z', ?2, ?3)",
                rusqlite::params![id, bot, avatar],
            )
            .unwrap();
        }
        let bots = read_known_bots(&conn).unwrap();
        assert_eq!(
            bots,
            vec![
                KnownBot {
                    login: "dependabot".to_owned(),
                    avatar_url: "https://avatars/dependabot".to_owned(),
                },
                KnownBot {
                    login: "renovate".to_owned(),
                    avatar_url: "https://avatars/renovate".to_owned(),
                },
            ]
        );
    }
}
