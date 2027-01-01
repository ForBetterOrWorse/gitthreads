use std::collections::BTreeMap;

use jiff::Timestamp;
use rusqlite::Connection;
use tauri::{AppHandle, Manager};

use crate::actions::in_account;
use crate::auth::refresh::{AuthError, fresh_access_token};
use crate::auth::token::{check_scopes, inspect_token};
use crate::db::alert_rules;
use crate::db::auto_done_filters::{self, SaveOutcome};
use crate::db::permissions;
use crate::diagnostics::event::DbOp;
use crate::dto::{
    AlertRule, AlertScope, AuthMethod, AutoDoneFilter, AutoDoneFilterAuthorChoice,
    AutoDoneFilterAuthorKind, AutoDoneFilterChoices, AutoDoneFilterConditions,
    AutoDoneFilterOwnerChoice, AutoDoneFilterSave, BotLookup, CanonicalAutoDoneFilter, DeviceCode,
    DeviceSignInFailure, ProjectScopeStatus, ReadProjectChangesSettings, SessionStatus,
    SignInError, StorageCause, validate_bot_login,
};
use crate::error::AppError;
use crate::github::bots;
use crate::state::{AppState, ClosableDb};
use crate::sync::{auto_done, auto_done_overlap};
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

pub fn read_auto_done_rules(db: &ClosableDb) -> Result<Vec<AutoDoneFilter>, AppError> {
    let rows = in_account(db, DbOp::Read, auto_done_filters::list)?;
    Ok(rows.into_iter().map(AutoDoneFilter::from).collect())
}

/// Adds a rule when `id` is `None`, and otherwise replaces that rule's conditions. Refuses new
/// conditions that an On rule already covers, because the saved rule would do nothing.
pub fn write_auto_done_rule(
    db: &ClosableDb,
    id: Option<i64>,
    conditions: AutoDoneFilterConditions,
    now: Timestamp,
) -> Result<AutoDoneFilterSave, AppError> {
    let filter = CanonicalAutoDoneFilter::new(conditions)?;
    in_account(db, DbOp::Write, |conn| {
        let tx = conn.unchecked_transaction()?;
        let rules = auto_done_filters::list(&tx)?;
        // Equal conditions are an unchanged edit, or another rule that `add` and `update` refuse.
        let is_stored = rules
            .iter()
            .any(|rule| rule.conditions == *filter.conditions());
        if !is_stored {
            let covering = rules.iter().find(|rule| {
                rule.enabled
                    && Some(rule.id) != id
                    && auto_done_overlap::covers(&rule.conditions, filter.conditions())
            });
            if let Some(rule) = covering {
                return Ok(AutoDoneFilterSave::CoveredBy { rule_id: rule.id });
            }
        }
        let outcome = match id {
            Some(id) => auto_done_filters::update(&tx, id, &filter, now)?,
            None => auto_done_filters::add(&tx, &filter, now)?,
        };
        let saved = match outcome {
            SaveOutcome::Saved { id } => {
                let row = auto_done_filters::list(&tx)?
                    .into_iter()
                    .find(|row| row.id == id)
                    .expect("a saved rule is stored");
                AutoDoneFilterSave::Saved { rule: row.into() }
            }
            SaveOutcome::AlreadyExists => AutoDoneFilterSave::AlreadyExists,
        };
        tx.commit()?;
        Ok(saved)
    })
}

/// The ids of the On rules to warn about beside a draft of the rule `id`, or of a new one. Leaves out a
/// rule that covers the draft, because saving refuses that draft and names the rule.
pub fn read_auto_done_overlaps(
    db: &ClosableDb,
    id: Option<i64>,
    conditions: AutoDoneFilterConditions,
) -> Result<Vec<i64>, AppError> {
    let filter = CanonicalAutoDoneFilter::new(conditions)?;
    let draft = filter.conditions();
    let rules = in_account(db, DbOp::Read, auto_done_filters::list)?;
    Ok(rules
        .iter()
        .filter(|rule| rule.enabled && Some(rule.id) != id)
        .filter(|rule| !auto_done_overlap::covers(&rule.conditions, draft))
        .filter(|rule| auto_done_overlap::needs_warning(draft, &rule.conditions))
        .map(|rule| rule.id)
        .collect())
}

pub fn count_auto_done_rule_matches(
    db: &ClosableDb,
    conditions: AutoDoneFilterConditions,
) -> Result<u32, AppError> {
    let filter = CanonicalAutoDoneFilter::new(conditions)?;
    in_account(db, DbOp::Read, |conn| {
        auto_done::count_matching_rows(conn, &filter)
    })
}

/// Every rule, oldest first.
#[tauri::command]
pub async fn get_auto_done_rules(app: AppHandle) -> Result<Vec<AutoDoneFilter>, AppError> {
    read_auto_done_rules(&app.state::<AppState>().db)
}

/// Adds a rule that is On and active from now when `id` is `None`, and otherwise replaces that
/// rule's conditions.
#[tauri::command]
pub async fn save_auto_done_rule(
    app: AppHandle,
    id: Option<i64>,
    conditions: AutoDoneFilterConditions,
) -> Result<AutoDoneFilterSave, AppError> {
    write_auto_done_rule(
        &app.state::<AppState>().db,
        id,
        conditions,
        Timestamp::now(),
    )
}

/// A rule turned On acts only on activity from now on. One already On keeps its time.
#[tauri::command]
pub async fn set_auto_done_rule_enabled(
    app: AppHandle,
    id: i64,
    enabled: bool,
) -> Result<(), AppError> {
    in_account(&app.state::<AppState>().db, DbOp::Write, |conn| {
        auto_done_filters::set_enabled(conn, id, enabled, Timestamp::now())
    })
}

#[tauri::command]
pub async fn delete_auto_done_rule(app: AppHandle, id: i64) -> Result<(), AppError> {
    in_account(&app.state::<AppState>().db, DbOp::Write, |conn| {
        auto_done_filters::remove(conn, id)
    })
}

#[tauri::command]
pub async fn get_auto_done_choices(app: AppHandle) -> Result<AutoDoneFilterChoices, AppError> {
    in_account(
        &app.state::<AppState>().db,
        DbOp::Read,
        read_auto_done_choices,
    )
}

/// How many inbox rows the conditions match now.
#[tauri::command]
pub async fn count_auto_done_matches(
    app: AppHandle,
    conditions: AutoDoneFilterConditions,
) -> Result<u32, AppError> {
    count_auto_done_rule_matches(&app.state::<AppState>().db, conditions)
}

/// The On rules to warn about while the user edits the rule `id`, or a new one when it is `None`.
#[tauri::command]
pub async fn check_auto_done_overlaps(
    app: AppHandle,
    id: Option<i64>,
    conditions: AutoDoneFilterConditions,
) -> Result<Vec<i64>, AppError> {
    read_auto_done_overlaps(&app.state::<AppState>().db, id, conditions)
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

fn read_auto_done_choices(conn: &Connection) -> rusqlite::Result<AutoDoneFilterChoices> {
    let labels = distinct_ignoring_case(
        conn,
        "SELECT label.value FROM thread t, json_each(t.labels) label ORDER BY label.value",
    )?;
    let repositories = distinct_ignoring_case(
        conn,
        "SELECT repo_full_name FROM thread ORDER BY repo_full_name",
    )?;
    let owners = conn
        .prepare(
            "SELECT repo_owner, MAX(repo_owner_avatar_url), MAX(owner_type = 'Organization')
             FROM thread
             GROUP BY repo_owner COLLATE NOCASE",
        )?
        .query_map([], |row| {
            Ok(AutoDoneFilterOwnerChoice {
                login: row.get(0)?,
                avatar_url: row.get(1)?,
                is_organization: row.get(2)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    // One login is one GitHub account, so any of its threads has the right avatar.
    let mut authors = conn
        .prepare(
            "SELECT bot_login IS NOT NULL AS is_bot, COALESCE(bot_login, author_login) AS login,
                    MAX(CASE WHEN bot_login IS NULL THEN author_avatar_url ELSE bot_avatar_url END)
             FROM thread
             WHERE NOT is_author AND COALESCE(bot_login, author_login) IS NOT NULL
             GROUP BY is_bot, login COLLATE NOCASE",
        )?
        .query_map([], |row| {
            Ok(AutoDoneFilterAuthorChoice {
                kind: if row.get(0)? {
                    AutoDoneFilterAuthorKind::Bot
                } else {
                    AutoDoneFilterAuthorKind::Person
                },
                login: row.get(1)?,
                avatar_url: row.get::<_, Option<String>>(2)?.unwrap_or_default(),
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    authors.sort_by_cached_key(|author| {
        let is_bot = author.kind == AutoDoneFilterAuthorKind::Bot;
        (author.login.to_lowercase(), is_bot)
    });
    Ok(AutoDoneFilterChoices {
        labels,
        repositories,
        owners,
        authors,
    })
}

/// The text column of `sql`, one spelling per name ignoring case (the first), sorted ignoring case.
fn distinct_ignoring_case(conn: &Connection, sql: &str) -> rusqlite::Result<Vec<String>> {
    let mut names = BTreeMap::new();
    let mut stmt = conn.prepare(sql)?;
    for name in stmt.query_map([], |row| row.get::<_, String>(0))? {
        let name = name?;
        names.entry(name.to_lowercase()).or_insert(name);
    }
    Ok(names.into_values().collect())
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
    use crate::db::action_queue::{self, Origin, Wanted};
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
            rule(AlertScope::Group, "repositories", false),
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

    /// Stores an inbox thread of `Acme/Web`, then sets `change` on it.
    fn thread(conn: &Connection, id: &str, change: &str) {
        conn.execute(
            "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, subject_type, subject_title, reason, unread_remote, updated_at,
                activity_at, subject_state)
             VALUES (?1, 'Acme/Web', 'Acme', 'Web', 0, 'https://github.com/Acme/Web',
                'PullRequest', 'Title', 'subscribed', 0, '2026-01-02T00:00:00Z',
                '2026-01-02T00:00:00Z', 'open')",
            [id],
        )
        .unwrap();
        if !change.is_empty() {
            conn.execute(&format!("UPDATE thread SET {change} WHERE id = ?1"), [id])
                .unwrap();
        }
    }

    #[test]
    fn should_offer_each_label_repository_and_other_author_once() {
        let (_dir, conn) = temp_db();
        for (id, change) in [
            (
                "1",
                r#"author_login = 'Zed', author_avatar_url = 'https://avatars/zed',
                   labels = '["bug","Étude"]', repo_owner_avatar_url = 'https://avatars/acme'"#,
            ),
            (
                "2",
                r#"author_login = 'zed', labels = '["Bug","étude","Area"]',
                   repo_full_name = 'acme/web'"#,
            ),
            (
                "3",
                "author_login = 'renovate', bot_login = 'renovate',
                 bot_avatar_url = 'https://avatars/renovate'",
            ),
            ("4", "author_login = 'amy', repo_full_name = 'acme/Api'"),
            ("5", "author_login = 'me', is_author = 1"),
            (
                "6",
                "author_login = 'mybot', bot_login = 'mybot', is_author = 1",
            ),
            ("7", ""),
        ] {
            thread(&conn, id, change);
        }

        let choices = read_auto_done_choices(&conn).unwrap();

        let author = |kind, login: &str, avatar_url: &str| AutoDoneFilterAuthorChoice {
            kind,
            login: login.to_owned(),
            avatar_url: avatar_url.to_owned(),
        };
        use AutoDoneFilterAuthorKind::{Bot, Person};
        assert_eq!(
            choices.authors,
            [
                author(Person, "amy", ""),
                author(Bot, "renovate", "https://avatars/renovate"),
                author(Person, "Zed", "https://avatars/zed"),
            ]
        );
        assert_eq!(choices.labels, ["Area", "Bug", "Étude"]);
        assert_eq!(choices.repositories, ["acme/Api", "Acme/Web"]);
        assert_eq!(
            choices.owners,
            [AutoDoneFilterOwnerChoice {
                login: "Acme".to_owned(),
                avatar_url: "https://avatars/acme".to_owned(),
                is_organization: true,
            }]
        );
    }

    #[test]
    fn should_count_each_matching_inbox_row_once() {
        let (_dir, db) = signed_in_db();
        {
            let guard = db.lock().unwrap();
            let conn = guard.as_ref().unwrap();
            let pull_request = "subject_number = 7";
            let run = "subject_type = 'CheckSuite', ci_pr_number = 7,
                       ci_pr_checked_for = '2026-01-02T00:00:00Z'";
            thread(conn, "own", pull_request);
            thread(conn, "run-1", run);
            thread(conn, "run-2", run);
            thread(conn, "mentioned", "");
            thread(conn, "done", "is_done = 1");
            thread(conn, "bookmarked-done", "is_done = 1, bookmarked = 1");
            thread(conn, "queued", "");
            thread(conn, "other-repo", "repo_full_name = 'acme/api'");
            conn.execute_batch(
                "INSERT INTO attention_event (thread_id, event_id, category, created_at)
                 VALUES ('mentioned', 'e1', 'mention', '2026-01-02T00:00:00Z')",
            )
            .unwrap();
            conn.execute_batch(r#"UPDATE thread SET labels = '["Bug"]'"#)
                .unwrap();
            action_queue::set_wanted(conn, "queued", Wanted::Done, Origin::User, Timestamp::now())
                .unwrap();
        }
        let conditions = serde_json::from_value(serde_json::json!({
            "match": "all",
            "conditions": [
                {"field": "author", "op": "any", "values": [{"group": "people"}]},
                {"field": "repository", "op": "any", "values": [{"repo": "Acme/Web"}]},
                {"field": "label", "op": "any", "values": ["Bug"]},
                {"field": "type", "op": "any", "values": ["issue", "pull-request"]},
            ],
        }))
        .unwrap();

        // The pull request with its runs, and the mentioned thread.
        assert_eq!(count_auto_done_rule_matches(&db, conditions).unwrap(), 2);
    }

    /// Closed threads of other people, with `more` conditions.
    fn closed_rule(more: &[serde_json::Value]) -> AutoDoneFilterConditions {
        let mut conditions = vec![
            serde_json::json!({"field": "author", "op": "any", "values": [{"group": "people"}]}),
            serde_json::json!({"field": "type", "op": "any", "values": ["issue", "pull-request"]}),
            serde_json::json!({"field": "status", "op": "any", "values": ["closed"]}),
        ];
        conditions.extend_from_slice(more);
        serde_json::from_value(serde_json::json!({"match": "all", "conditions": conditions}))
            .unwrap()
    }

    fn except_label(label: &str) -> serde_json::Value {
        serde_json::json!({"field": "label", "op": "none", "values": [label]})
    }

    fn save_rule(
        db: &ClosableDb,
        id: Option<i64>,
        conditions: AutoDoneFilterConditions,
    ) -> AutoDoneFilterSave {
        write_auto_done_rule(db, id, conditions, Timestamp::now()).unwrap()
    }

    fn saved_id(outcome: AutoDoneFilterSave) -> i64 {
        match outcome {
            AutoDoneFilterSave::Saved { rule } => rule.id,
            other => panic!("not saved: {other:?}"),
        }
    }

    fn turn_off(db: &ClosableDb, id: i64) {
        in_account(db, DbOp::Write, |conn| {
            auto_done_filters::set_enabled(conn, id, false, Timestamp::now())
        })
        .unwrap();
    }

    #[test]
    fn should_refuse_a_new_or_changed_rule_that_an_on_rule_covers() {
        let (_dir, db) = signed_in_db();
        let narrow = saved_id(save_rule(&db, None, closed_rule(&[except_label("bug")])));
        let wide = saved_id(save_rule(&db, None, closed_rule(&[])));
        let before = read_auto_done_rules(&db).unwrap();
        let covered = AutoDoneFilterSave::CoveredBy { rule_id: wide };
        let draft = || closed_rule(&[except_label("wip")]);

        assert_eq!(save_rule(&db, None, draft()), covered);
        assert_eq!(save_rule(&db, Some(narrow), draft()), covered);
        assert_eq!(read_auto_done_rules(&db).unwrap(), before);

        // Saving the covered rule unchanged, and narrowing the covering rule itself.
        saved_id(save_rule(
            &db,
            Some(narrow),
            closed_rule(&[except_label("bug")]),
        ));
        saved_id(save_rule(&db, Some(wide), draft()));
    }

    #[test]
    fn should_refuse_only_an_equal_rule_when_the_other_rule_is_off() {
        let (_dir, db) = signed_in_db();
        let wide = saved_id(save_rule(&db, None, closed_rule(&[])));
        turn_off(&db, wide);

        assert_eq!(
            save_rule(&db, None, closed_rule(&[])),
            AutoDoneFilterSave::AlreadyExists
        );
        saved_id(save_rule(&db, None, closed_rule(&[except_label("bug")])));
    }

    #[test]
    fn should_report_overlaps_with_the_other_on_rules_that_do_not_cover_the_draft() {
        let (_dir, db) = signed_in_db();
        let narrow = saved_id(save_rule(&db, None, closed_rule(&[except_label("bug")])));
        let off = saved_id(save_rule(&db, None, closed_rule(&[except_label("wip")])));
        turn_off(&db, off);
        let of = |id, conditions| read_auto_done_overlaps(&db, id, conditions).unwrap();
        assert_eq!(of(None, closed_rule(&[])), [narrow]);
        assert!(of(Some(narrow), closed_rule(&[])).is_empty());
        let covered = closed_rule(&[except_label("bug"), except_label("wip")]);
        assert!(of(None, covered).is_empty());
    }
}
