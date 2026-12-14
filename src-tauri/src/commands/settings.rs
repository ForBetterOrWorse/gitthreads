use chrono::Utc;
use tauri::{AppHandle, Manager};

use crate::actions::in_account;
use crate::auth::refresh::fresh_access_token;
use crate::db::alert_rules::{self, GROUP_KEYS};
use crate::db::{auto_done_bots, auto_done_rules};
use crate::dto::{
    AlertRule, AlertScope, AttentionCategory, AutoDoneBot, AutoDoneRule, AutoDoneSetting,
    BotLookup, validate_bot_login,
};
use crate::error::AppError;
use crate::github::bots;
use crate::state::{AppState, ClosableDb};

/// The scope's keys are fixed except for owners and repos, which are any login or `owner/name`.
fn validate(scope: AlertScope, key: &str) -> Result<(), AppError> {
    let valid = match scope {
        AlertScope::Group => GROUP_KEYS.contains(&key),
        AlertScope::Category => key.parse::<AttentionCategory>().is_ok(),
        AlertScope::Owner => !key.is_empty(),
        AlertScope::Repo => key
            .split_once('/')
            .is_some_and(|(owner, name)| !owner.is_empty() && !name.is_empty()),
    };
    if valid {
        Ok(())
    } else {
        Err(AppError::InvalidAlertRule)
    }
}

pub fn read_alert_rules(db: &ClosableDb) -> Result<Vec<AlertRule>, AppError> {
    in_account(db, alert_rules::list)
}

/// Writes nothing unless every rule is valid, and then every rule or none.
pub fn write_alert_rules(db: &ClosableDb, rules: &[AlertRule]) -> Result<(), AppError> {
    for rule in rules {
        validate(rule.scope, &rule.key)?;
    }
    in_account(db, |conn| alert_rules::set_all(conn, rules))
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
    let on = in_account(&app.state::<AppState>().db, auto_done_rules::list)?;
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
    in_account(&app.state::<AppState>().db, |conn| {
        auto_done_rules::set(conn, rule, enabled, Utc::now())
    })
}

/// Each listed bot with its five switches in `AutoDoneRule::ALL` order, each On or Off.
#[tauri::command]
pub async fn get_auto_done_bots(app: AppHandle) -> Result<Vec<AutoDoneBot>, AppError> {
    let rows = in_account(&app.state::<AppState>().db, auto_done_bots::list)?;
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
    in_account(&app.state::<AppState>().db, |conn| {
        auto_done_bots::add(conn, &login, Utc::now())
    })
}

#[tauri::command]
pub async fn remove_auto_done_bot(app: AppHandle, login: String) -> Result<(), AppError> {
    let login = validate_bot_login(&login)?;
    in_account(&app.state::<AppState>().db, |conn| {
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
    in_account(&app.state::<AppState>().db, |conn| {
        auto_done_bots::set(conn, &login, rule, enabled, Utc::now())
    })
}

/// The bots that opened any stored thread, as normalized logins in order.
#[tauri::command]
pub async fn known_bots(app: AppHandle) -> Result<Vec<String>, AppError> {
    in_account(&app.state::<AppState>().db, |conn| {
        conn.prepare(
            "SELECT DISTINCT bot_login FROM thread WHERE bot_login IS NOT NULL ORDER BY bot_login",
        )?
        .query_map([], |row| row.get(0))?
        .collect()
    })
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
    use crate::dto::Account;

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
        for key in GROUP_KEYS {
            write_alert_rules(&db, &[rule(AlertScope::Group, key, false)]).unwrap();
        }
        for category in AttentionCategory::ALL {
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
}
