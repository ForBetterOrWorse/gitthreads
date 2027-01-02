use jiff::Timestamp;
use rusqlite::{ErrorCode, OptionalExtension, Transaction, params};
use serde_json::{Value, error::Category};

use super::format::{
    BACKUP_FORMAT, BACKUP_VERSION, Backup, BackupAccount, BackupAlertRule, BackupError,
    BackupNewsPost, BackupPreferences, BackupThread, ImportSummary, OldSwitch,
};
use crate::classify::is_checkable;
use crate::db::threads::{SEEN_REMINDER_LIFETIME, is_newer};
use crate::db::{account, alert_rules, auto_done_filters, news, permissions};
use crate::diagnostics::event::ImportRefusal;
use crate::dto::{
    AlertScope, AttentionCategory, AutoDoneFilterAnyOp, AutoDoneFilterAuthor,
    AutoDoneFilterAuthorName, AutoDoneFilterAuthorValue, AutoDoneFilterCondition,
    AutoDoneFilterConditions, AutoDoneFilterGroup, AutoDoneFilterMatch, AutoDoneFilterStatus,
    AutoDoneFilterType, CanonicalAutoDoneFilter, OwnerType, validate_bot_login,
};
use crate::links::{is_github_url, is_safe_segment};
use crate::news::FeedPost;
use crate::news::parse::is_post_url;
use crate::news::sanitize::sanitize_post_html;
use crate::timestamp::rfc3339_secs;

const AVATAR_PREFIX: &str = "https://avatars.githubusercontent.com/";
/// The group keys of backups made before one group, `repositories`, held every owner.
const OLD_OWNER_GROUPS: [&str; 3] = ["viewer", "organizations", "people"];
/// Turns stored rules of the old owner groups into the one group. When only some of the old groups
/// were On, each known owner of the others is turned Off, so the same repositories alert as before.
const MERGE_OLD_OWNER_GROUPS_SQL: &str = "
WITH owner (login, old_group) AS (
    SELECT login, 'viewer' FROM account
    UNION
    SELECT repo_owner, CASE owner_type WHEN 'User' THEN 'people' ELSE 'organizations' END FROM thread
    WHERE NOT EXISTS (SELECT 1 FROM account WHERE login = repo_owner COLLATE NOCASE)
)
INSERT INTO alert_rule (scope, key, enabled)
SELECT 'owner',
    COALESCE((SELECT key FROM alert_rule WHERE scope = 'owner' AND key = login COLLATE NOCASE), login),
    0
FROM owner
WHERE EXISTS (
        SELECT 1 FROM alert_rule
        WHERE scope = 'group' AND key IN ('viewer', 'organizations', 'people') AND enabled)
    AND NOT EXISTS (SELECT 1 FROM alert_rule WHERE scope = 'group' AND key = old_group AND enabled)
GROUP BY login COLLATE NOCASE
ON CONFLICT (scope, key) DO UPDATE SET enabled = 0;

INSERT INTO alert_rule (scope, key, enabled)
SELECT 'group', 'repositories', MAX(enabled) FROM alert_rule
WHERE scope = 'group' AND key IN ('viewer', 'organizations', 'people')
GROUP BY scope
ON CONFLICT (scope, key) DO UPDATE SET enabled = excluded.enabled;
DELETE FROM alert_rule WHERE scope = 'group' AND key IN ('viewer', 'organizations', 'people');
";
const SVG_AVATAR_PREFIX: &str = "data:image/svg+xml";

/// Which imported URLs are accepted. The caller builds this from its config, so this module needs
/// no config types.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UrlRules {
    /// Accepts `data:image/svg+xml` avatars, which the mock server uses.
    pub allow_data_svg_avatars: bool,
}

/// A failed import: the error the UI shows, and why the file was refused.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportFailure {
    pub error: BackupError,
    /// `None` when the file was not refused, such as when the database fails.
    pub reason: Option<ImportRefusal>,
}

impl ImportFailure {
    pub fn not_refused(error: BackupError) -> Self {
        Self {
            error,
            reason: None,
        }
    }

    fn refused(error: BackupError, reason: ImportRefusal) -> Self {
        Self {
            error,
            reason: Some(reason),
        }
    }

    fn damaged(reason: ImportRefusal) -> Self {
        Self::refused(BackupError::Damaged, reason)
    }
}

/// Parses and checks a backup file. A file that is not JSON or has no backup marker is
/// `NotABackup`, a newer version is `TooNew`, and a marked file with truncated or invalid content
/// is `Damaged`.
pub fn validate(bytes: &[u8], rules: &UrlRules) -> Result<Backup, ImportFailure> {
    let not_a_backup =
        || ImportFailure::refused(BackupError::NotABackup, ImportRefusal::NotABackup);
    let value: Value = serde_json::from_slice(bytes).map_err(|error| {
        if error.classify() == Category::Eof {
            ImportFailure::damaged(ImportRefusal::Truncated)
        } else {
            not_a_backup()
        }
    })?;
    if value.get("format").and_then(Value::as_str) != Some(BACKUP_FORMAT) {
        return Err(not_a_backup());
    }
    match value.get("version").and_then(Value::as_u64) {
        Some(version) if version > u64::from(BACKUP_VERSION) => {
            return Err(ImportFailure::refused(
                BackupError::TooNew,
                ImportRefusal::TooNew,
            ));
        }
        Some(_) => {}
        None => return Err(ImportFailure::damaged(ImportRefusal::Shape)),
    }
    let mut backup: Backup =
        serde_json::from_value(value).map_err(|_| ImportFailure::damaged(ImportRefusal::Shape))?;
    if backup.version < NO_TEAM_REVIEW_ALERT_VERSION {
        drop_team_review_alert(&mut backup);
    }
    if backup.version < OPEN_NEEDS_REPLY_VERSION {
        widen_open_rules(&mut backup);
    }
    check_sidebar_rows(&backup.preferences)?;
    for account in &backup.accounts {
        check_account(account, rules)?;
    }
    Ok(backup)
}

/// From this version on, a team review request has no alert setting, because it never alerts.
const NO_TEAM_REVIEW_ALERT_VERSION: u32 = 4;

fn drop_team_review_alert(backup: &mut Backup) {
    for account in &mut backup.accounts {
        account.alert_rules.retain(|rule| {
            rule.scope != AlertScope::Category
                || rule.key != AttentionCategory::TeamReviewRequested.as_str()
        });
    }
}

/// From this version on, a rule's `open` status covers only threads a person replied to.
const OPEN_NEEDS_REPLY_VERSION: u32 = 6;

/// Adds `new` beside each `open`, which covered every open thread in an older file.
fn widen_open_rules(backup: &mut Backup) {
    let conditions = backup
        .accounts
        .iter_mut()
        .flat_map(|account| &mut account.auto_done_filters)
        .flat_map(|filter| &mut filter.conditions.conditions);
    for condition in conditions {
        if let AutoDoneFilterCondition::Status { values, .. } = condition
            && values.contains(&AutoDoneFilterStatus::Open)
        {
            values.push(AutoDoneFilterStatus::New);
        }
    }
}

fn check_sidebar_rows(preferences: &BackupPreferences) -> Result<(), ImportFailure> {
    let valid = |id: &String| {
        id.split_once(':').is_some_and(|(scope, key)| {
            matches!(scope, "group" | "category" | "owner" | "repo") && !key.is_empty()
        })
    };
    match &preferences.sidebar_rows {
        Some(rows) if !rows.keys().all(valid) => {
            Err(ImportFailure::damaged(ImportRefusal::SidebarRow))
        }
        _ => Ok(()),
    }
}

fn check_account(account: &BackupAccount, rules: &UrlRules) -> Result<(), ImportFailure> {
    if !avatar_allowed(&account.avatar_url, rules) {
        return Err(ImportFailure::damaged(ImportRefusal::Url));
    }
    // Export writes the normalized form, so any other spelling did not come from the app.
    let bots_ok = account.auto_done_bots.iter().all(|bot| {
        validate_bot_login(&bot.login).is_ok_and(|login| login == bot.login)
            && bot
                .rules
                .iter()
                .all(|&switch| switch_facts(switch).0 == AutoDoneFilterGroup::Bots)
    });
    if !bots_ok {
        return Err(ImportFailure::damaged(ImportRefusal::Bot));
    }
    let filters_ok = account
        .auto_done_filters
        .iter()
        .all(|filter| CanonicalAutoDoneFilter::new(filter.conditions.clone()).is_ok());
    if !filters_ok {
        return Err(ImportFailure::damaged(ImportRefusal::AutoDoneRule));
    }
    let alert_rules_ok = account
        .alert_rules
        .iter()
        .all(|rule| is_old_owner_group(rule) || alert_rules::is_valid_key(rule.scope, &rule.key));
    if !alert_rules_ok {
        return Err(ImportFailure::damaged(ImportRefusal::AlertRule));
    }
    account.news_bookmarks.iter().try_for_each(check_post)?;
    account
        .threads
        .iter()
        .try_for_each(|t| check_thread(t, rules))
}

fn is_old_owner_group(rule: &BackupAlertRule) -> bool {
    rule.scope == AlertScope::Group && OLD_OWNER_GROUPS.contains(&rule.key.as_str())
}

fn check_post(post: &BackupNewsPost) -> Result<(), ImportFailure> {
    if !is_post_url(&post.url) {
        return Err(ImportFailure::damaged(ImportRefusal::Url));
    }
    if post.published_at.parse::<Timestamp>().is_err() {
        return Err(ImportFailure::damaged(ImportRefusal::Shape));
    }
    Ok(())
}

fn check_thread(thread: &BackupThread, rules: &UrlRules) -> Result<(), ImportFailure> {
    let urls_ok = is_github_url(&thread.repo_html_url)
        && thread.subject_html_url.as_deref().is_none_or(is_github_url)
        && (thread.repo_owner_avatar_url.is_empty()
            || avatar_allowed(&thread.repo_owner_avatar_url, rules));
    if !urls_ok {
        return Err(ImportFailure::damaged(ImportRefusal::Url));
    }
    // These become part of request paths, so a crafted value could send a request elsewhere.
    if thread.id.is_empty() || !thread.id.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(ImportFailure::damaged(ImportRefusal::ThreadId));
    }
    if !is_safe_segment(&thread.repo_owner) || !is_safe_segment(&thread.repo_name) {
        return Err(ImportFailure::damaged(ImportRefusal::RepoName));
    }
    if OwnerType::from_db(&thread.owner_type).is_err() {
        return Err(ImportFailure::damaged(ImportRefusal::OwnerType));
    }
    let is_time = |text: &str| text.parse::<Timestamp>().is_ok();
    // The app adds the lifetime to the seen time, so a time too late for that is no real one.
    let is_seen_time = |text: &str| {
        text.parse::<Timestamp>()
            .is_ok_and(|time| time.checked_add(SEEN_REMINDER_LIFETIME).is_ok())
    };
    let reminder_ok = thread.reminder_at.as_deref().is_none_or(is_time)
        && thread.reminder_seen_at.as_deref().is_none_or(is_seen_time);
    if !reminder_ok {
        return Err(ImportFailure::damaged(ImportRefusal::ReminderTime));
    }
    Ok(())
}

fn avatar_allowed(url: &str, rules: &UrlRules) -> bool {
    url.starts_with(AVATAR_PREFIX)
        || (rules.allow_data_svg_avatars && url.starts_with(SVG_AVATAR_PREFIX))
}

/// Whose threads a switch covers, which subject type, and what happened to the thread.
fn switch_facts(
    switch: OldSwitch,
) -> (
    AutoDoneFilterGroup,
    AutoDoneFilterType,
    AutoDoneFilterStatus,
) {
    use AutoDoneFilterGroup::{Bots, People, You};
    use AutoDoneFilterStatus::{Closed, Merged, New};
    use AutoDoneFilterType::{Issue, PullRequest};
    match switch {
        OldSwitch::YourPrMerged => (You, PullRequest, Merged),
        OldSwitch::YourPrClosed => (You, PullRequest, Closed),
        OldSwitch::YourIssueClosed => (You, Issue, Closed),
        OldSwitch::OtherPrOpened => (People, PullRequest, New),
        OldSwitch::OtherPrMerged => (People, PullRequest, Merged),
        OldSwitch::OtherPrClosed => (People, PullRequest, Closed),
        OldSwitch::OtherIssueOpened => (People, Issue, New),
        OldSwitch::OtherIssueClosed => (People, Issue, Closed),
        OldSwitch::BotPrOpened => (Bots, PullRequest, New),
        OldSwitch::BotPrMerged => (Bots, PullRequest, Merged),
        OldSwitch::BotPrClosed => (Bots, PullRequest, Closed),
        OldSwitch::BotIssueOpened => (Bots, Issue, New),
        OldSwitch::BotIssueClosed => (Bots, Issue, Closed),
    }
}

/// The rule that covers what a switch covered, for the authors given.
fn switch_rule(
    switch: OldSwitch,
    author: AutoDoneFilterAuthorValue,
    except: &[AutoDoneFilterAuthorName],
) -> CanonicalAutoDoneFilter {
    let (_, subject_type, status) = switch_facts(switch);
    let mut conditions = vec![
        AutoDoneFilterCondition::Author(AutoDoneFilterAuthor::Any {
            values: vec![author],
        }),
        AutoDoneFilterCondition::Type {
            op: AutoDoneFilterAnyOp::Any,
            values: vec![subject_type],
        },
        AutoDoneFilterCondition::Status {
            op: AutoDoneFilterAnyOp::Any,
            values: vec![status],
        },
    ];
    if !except.is_empty() {
        conditions.push(AutoDoneFilterCondition::Author(
            AutoDoneFilterAuthor::None {
                values: except.to_vec(),
            },
        ));
    }
    CanonicalAutoDoneFilter::new(AutoDoneFilterConditions {
        matching: AutoDoneFilterMatch::All,
        conditions,
    })
    .expect("a switch names one subject type, and validate() accepted every bot login")
}

/// The switches of a backup made before version 5, as rules. The Bots switches leave out the bots
/// that have their own.
fn merge_switches(
    tx: &Transaction,
    account: &BackupAccount,
    now: Timestamp,
) -> rusqlite::Result<()> {
    let listed: Vec<AutoDoneFilterAuthorName> = account
        .auto_done_bots
        .iter()
        .map(|bot| AutoDoneFilterAuthorName::Bot(bot.login.clone()))
        .collect();
    for setting in &account.auto_done_rules {
        let group = switch_facts(setting.rule).0;
        let except: &[_] = if group == AutoDoneFilterGroup::Bots {
            &listed
        } else {
            &[]
        };
        let filter = switch_rule(
            setting.rule,
            AutoDoneFilterAuthorValue::Group(group),
            except,
        );
        if setting.enabled {
            auto_done_filters::upsert(tx, &filter, true, now)?;
        } else {
            auto_done_filters::turn_off_equal(tx, &filter)?;
        }
    }
    for bot in &account.auto_done_bots {
        for &switch in &bot.rules {
            let author = AutoDoneFilterAuthorValue::Bot(bot.login.clone());
            auto_done_filters::upsert(tx, &switch_rule(switch, author, &[]), true, now)?;
        }
    }
    Ok(())
}

fn earlier(a: Option<String>, b: Option<&String>) -> Option<String> {
    match (a, b) {
        (Some(a), Some(b)) => Some(if is_newer(&a, b) { b.clone() } else { a }),
        (Some(a), None) => Some(a),
        (None, b) => b.cloned(),
    }
}

/// A constraint failure comes from the data (an attention event with no thread). Anything else is
/// the database failing.
fn map_db(error: rusqlite::Error) -> ImportFailure {
    match error.sqlite_error_code() {
        Some(ErrorCode::ConstraintViolation) => ImportFailure::damaged(ImportRefusal::Constraint),
        _ => ImportFailure::not_refused(BackupError::Other),
    }
}

/// Merges a validated backup into the database inside the caller's transaction. The caller rolls
/// back when this returns an error. A backup made for another account is refused before any write.
/// A rule the backup turns on gets `now` as its start time, so an import never sweeps old threads.
pub fn merge(
    tx: &Transaction,
    backup: &Backup,
    now: Timestamp,
) -> Result<ImportSummary, ImportFailure> {
    let signed_in = account::get(tx)
        .map_err(map_db)?
        .expect("an open account database holds its account row")
        .account;
    if backup.accounts.iter().any(|a| a.id != signed_in.id) {
        return Err(ImportFailure::refused(
            BackupError::OtherAccount {
                signed_in: signed_in.login,
            },
            ImportRefusal::OtherAccount,
        ));
    }
    for account in &backup.accounts {
        merge_account(tx, account, now).map_err(map_db)?;
    }
    Ok(ImportSummary {
        preferences: backup.preferences.clone(),
    })
}

fn merge_account(
    tx: &Transaction,
    account: &BackupAccount,
    now: Timestamp,
) -> rusqlite::Result<()> {
    if let Some(setting) = account.read_project_changes {
        permissions::import(tx, setting.enabled, setting.turned_off_by_app)?;
    }
    for rule in &account.alert_rules {
        alert_rules::set(tx, rule.scope, &rule.key, rule.enabled)?;
    }
    for filter in &account.auto_done_filters {
        let canonical = CanonicalAutoDoneFilter::new(filter.conditions.clone())
            .expect("validate() accepted every rule");
        auto_done_filters::upsert(tx, &canonical, filter.enabled, now)?;
    }
    merge_switches(tx, account, now)?;
    for thread in &account.threads {
        merge_thread(tx, thread)?;
    }
    // After the threads, because they name the owners.
    tx.execute_batch(MERGE_OLD_OWNER_GROUPS_SQL)?;
    for event in &account.attention_events {
        tx.execute(
            "INSERT INTO attention_event
                (thread_id, event_id, category, created_at, read, cleared, fragment)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT (thread_id, event_id) DO UPDATE SET
                read = read OR excluded.read, cleared = cleared OR excluded.cleared",
            params![
                event.thread_id,
                event.event_id,
                event.category.as_str(),
                event.created_at,
                event.read,
                event.cleared,
                event.fragment,
            ],
        )?;
    }
    for post in &account.news_bookmarks {
        merge_post(tx, post)?;
    }
    Ok(())
}

fn merge_post(tx: &Transaction, post: &BackupNewsPost) -> rusqlite::Result<()> {
    let feed_post = FeedPost {
        source: post.source,
        guid: post.guid.clone(),
        title: post.title.clone(),
        url: post.url.clone(),
        published_at: post
            .published_at
            .parse()
            .expect("validate() accepted every publication time"),
        kind: post.kind.clone(),
        labels: post.labels.clone(),
        body_html: sanitize_post_html(&post.body_html),
    };
    news::import_bookmark(tx, &feed_post, post.read, post.done)
}

fn merge_thread(tx: &Transaction, t: &BackupThread) -> rusqlite::Result<()> {
    merge_thread_state(tx, t)?;
    if let Some(due_at) = &t.reminder_at {
        // SQL compares these times as text, so they take the stored form.
        let stored = |text: &String| {
            let time = text
                .parse()
                .expect("validate() accepted every reminder time");
            rfc3339_secs(time)
        };
        let seen_at = t.reminder_seen_at.as_ref().map(stored);
        // A reminder that was due but not seen comes due again.
        tx.execute(
            "UPDATE thread SET reminder_at = ?2, reminder_is_due = ?3, reminder_seen_at = ?4
             WHERE id = ?1 AND reminder_at IS NULL",
            params![t.id, stored(due_at), seen_at.is_some(), seen_at],
        )?;
    }
    Ok(())
}

/// Everything but the reminder.
fn merge_thread_state(tx: &Transaction, t: &BackupThread) -> rusqlite::Result<()> {
    let existing: Option<(String, bool, Option<String>)> = tx
        .query_row(
            "SELECT updated_at, bookmarked, bookmarked_at FROM thread
             WHERE id = ?1",
            params![t.id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    let Some((local_updated_at, local_bookmarked, local_bookmarked_at)) = existing else {
        tx.execute(
            "INSERT INTO thread (
                id, repo_full_name, repo_owner, repo_name, repo_private, repo_html_url,
                subject_type, subject_title, subject_url, subject_number, reason,
                unread_remote, local_unread, updated_at, last_read_at, bookmarked, bookmarked_at,
                is_done, subject_html_url, unread_since, repo_owner_avatar_url, owner_type,
                is_author, subject_state, close_reason, is_draft, unsubscribed, checked_for,
                activity_at, never_read_before
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16,
                       ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, NULL, ?28, ?29)",
            params![
                t.id,
                t.repo_full_name,
                t.repo_owner,
                t.repo_name,
                t.repo_private,
                t.repo_html_url,
                t.subject_type.as_str(),
                t.subject_title,
                t.subject_url,
                t.subject_number,
                t.reason,
                t.unread_remote,
                t.local_unread,
                t.updated_at,
                t.last_read_at,
                t.bookmarked,
                t.bookmarked_at,
                t.is_done,
                t.subject_html_url,
                t.unread_since,
                t.repo_owner_avatar_url,
                t.owner_type,
                t.is_author,
                t.subject_state.map(|state| state.as_str()),
                t.close_reason.map(|reason| reason.as_str()),
                t.is_draft,
                t.unsubscribed,
                // The same rule as `threads::insert_from_notification`.
                (t.is_done || !is_checkable(t.subject_type)).then_some(&t.updated_at),
                t.never_read_before,
            ],
        )?;
        return Ok(());
    };
    let backup_wins = is_newer(&t.updated_at, &local_updated_at);
    tx.execute(
        "UPDATE thread SET
            bookmarked = ?2, bookmarked_at = ?3,
            local_unread = CASE WHEN ?4 THEN ?5 ELSE local_unread END,
            unread_since = CASE WHEN ?4 THEN ?6 ELSE unread_since END,
            never_read_before = CASE WHEN ?4 THEN ?9 ELSE never_read_before END,
            unsubscribed = CASE WHEN ?4 THEN ?7 ELSE unsubscribed END,
            is_done = CASE WHEN ?4 THEN ?8 ELSE is_done END,
            activity_at = CASE WHEN ?4 AND ?8 THEN COALESCE(activity_at, updated_at)
                ELSE activity_at END
         WHERE id = ?1",
        params![
            t.id,
            local_bookmarked || t.bookmarked,
            earlier(local_bookmarked_at, t.bookmarked_at.as_ref()),
            backup_wins,
            t.local_unread,
            t.unread_since,
            t.unsubscribed,
            t.is_done,
            t.never_read_before,
        ],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use rusqlite::Connection;
    use serde_json::json;

    use super::*;
    use crate::alerts::AlertRules;
    use crate::backup::export::build;
    use crate::backup::format::ColorMode;
    use crate::db::test_support::temp_db;
    use crate::db::threads;
    use crate::dto::{Account, ProjectScopeStatus};

    const RULES: UrlRules = UrlRules {
        allow_data_svg_avatars: false,
    };
    fn prefs() -> BackupPreferences {
        BackupPreferences {
            color_mode: ColorMode::DarkDimmed,
            single_key_shortcuts: false,
            sidebar_rows: None,
            shortcut_keys: None,
            zoom: None,
        }
    }

    fn add_account(conn: &Connection, id: i64, login: &str) {
        account::upsert(
            conn,
            &Account {
                id,
                login: login.to_owned(),
                avatar_url: "https://avatars.githubusercontent.com/u/1".to_owned(),
            },
        )
        .unwrap();
    }

    fn add_thread(conn: &Connection, id: &str, updated_at: &str) {
        conn.execute(
            "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, subject_type, subject_title, reason, unread_remote, updated_at,
                repo_owner_avatar_url, subject_html_url, subject_state, latest_comment_body, checked_for)
             VALUES (?1, 'octo/repo', 'octo', 'repo', 1, 'https://github.com/octo/repo',
                'PullRequest', 'Private title', 'mention', 1, ?2,
                'https://avatars.githubusercontent.com/u/9', 'https://github.com/octo/repo/pull/1',
                'open', 'a comment', ?2)",
            params![id, updated_at],
        )
        .unwrap();
    }

    fn add_event(conn: &Connection, thread_id: &str, event_id: &str) {
        conn.execute(
            "INSERT INTO attention_event (thread_id, event_id, category, created_at, fragment)
             VALUES (?1, ?2, 'mention', '2026-01-01T00:00:00Z', 'issuecomment-1')",
            params![thread_id, event_id],
        )
        .unwrap();
    }

    fn populated() -> (tempfile::TempDir, Connection) {
        let (dir, conn) = temp_db();
        add_account(&conn, 1, "octo");
        add_thread(&conn, "101", "2026-01-02T00:00:00Z");
        add_thread(&conn, "102", "2026-01-03T00:00:00Z");
        conn.execute(
            "UPDATE thread SET bookmarked = 1, bookmarked_at = '2026-01-05T00:00:00Z',
                local_unread = 1, unread_since = '2026-01-01T12:00:00Z', unsubscribed = 1
             WHERE id = '101'",
            [],
        )
        .unwrap();
        conn.execute(
            "UPDATE thread SET never_read_before = 1 WHERE id = '102'",
            [],
        )
        .unwrap();
        add_event(&conn, "101", "e1");
        conn.execute("UPDATE attention_event SET read = 1, cleared = 1", [])
            .unwrap();
        alert_rules::set(&conn, crate::dto::AlertScope::Group, "your-prs", true).unwrap();
        alert_rules::set(&conn, crate::dto::AlertScope::Repo, "octo/repo", false).unwrap();
        add_filter(&conn, &narrowed_filter("stale"), true, now());
        add_filter(&conn, &narrowed_filter("wontfix"), false, now());
        (dir, conn)
    }

    fn now() -> Timestamp {
        "2026-02-03T04:05:06Z".parse().unwrap()
    }

    fn filter(conditions: Value) -> CanonicalAutoDoneFilter {
        let document = json!({ "match": "all", "conditions": conditions });
        CanonicalAutoDoneFilter::new(serde_json::from_value(document).unwrap()).unwrap()
    }

    fn narrowed_filter(label: &str) -> CanonicalAutoDoneFilter {
        filter(json!([
            { "field": "author", "op": "any", "values": [{ "person": "hubot-fan" }] },
            { "field": "label", "op": "any", "values": [label] },
            { "field": "type", "op": "any", "values": ["issue", "pull-request"] },
            { "field": "repository", "op": "any", "values": [{ "repo": "octo/repo" }] },
        ]))
    }

    fn add_filter(
        conn: &Connection,
        filter: &CanonicalAutoDoneFilter,
        enabled: bool,
        at: Timestamp,
    ) {
        auto_done_filters::upsert(conn, filter, enabled, at).unwrap();
    }

    /// Each stored rule's conditions as written, its state, and its start time.
    fn stored_filters(conn: &Connection) -> Vec<(String, bool, String)> {
        conn.prepare("SELECT conditions, enabled, active_since FROM auto_done_filter ORDER BY id")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    }

    fn stored(filter: &CanonicalAutoDoneFilter, enabled: bool, at: &str) -> (String, bool, String) {
        (filter.to_json(), enabled, at.to_owned())
    }

    /// A backup file as an app older than version 5 wrote it, with no threads.
    fn old_file(version: u32, account_fields: Value) -> Value {
        let mut account = json!({
            "id": 1,
            "login": "octo",
            "avatarUrl": "https://avatars.githubusercontent.com/u/1",
            "alertRules": [],
            "threads": [],
            "attentionEvents": [],
        });
        account
            .as_object_mut()
            .unwrap()
            .extend(account_fields.as_object().unwrap().clone());
        json!({
            "format": "gitthreads-backup",
            "version": version,
            "exportedAt": "2026-01-01T00:00:00Z",
            "preferences": { "colorMode": "auto", "singleKeyShortcuts": true },
            "accounts": [account],
        })
    }

    fn export_bytes(conn: &Connection, prefs: BackupPreferences) -> Vec<u8> {
        serde_json::to_vec(&build(conn, prefs).unwrap()).unwrap()
    }

    fn refusal(error: BackupError, reason: ImportRefusal) -> ImportFailure {
        ImportFailure {
            error,
            reason: Some(reason),
        }
    }

    fn damaged(reason: ImportRefusal) -> ImportFailure {
        refusal(BackupError::Damaged, reason)
    }

    fn merge_into(conn: &mut Connection, backup: &Backup) -> Result<ImportSummary, ImportFailure> {
        let tx = conn.transaction().unwrap();
        let summary = merge(&tx, backup, now())?;
        tx.commit().unwrap();
        Ok(summary)
    }

    fn count(conn: &Connection, table: &str) -> i64 {
        conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
            .unwrap()
    }

    #[test]
    fn should_round_trip_into_an_empty_database() {
        for prefs in [
            prefs(),
            BackupPreferences {
                color_mode: ColorMode::Auto,
                single_key_shortcuts: true,
                sidebar_rows: Some(BTreeMap::from([
                    ("category:team-review-requested".to_owned(), true),
                    ("repo:octo/repo".to_owned(), false),
                ])),
                shortcut_keys: None,
                zoom: Some(125),
            },
        ] {
            let (_a, source) = populated();
            let bytes = export_bytes(&source, prefs.clone());
            let (_b, mut target) = temp_db();
            add_account(&target, 1, "octo");

            let backup = validate(&bytes, &RULES).unwrap();
            let summary = merge_into(&mut target, &backup).unwrap();

            assert_eq!(summary.preferences, prefs);
            let exported = build(&target, prefs.clone()).unwrap();
            let original = build(&source, prefs).unwrap();
            assert_eq!(exported.accounts, original.accounts);
            let t1 = &exported.accounts[0].threads[0];
            assert!(t1.bookmarked && t1.local_unread && t1.unsubscribed);
            assert!(exported.accounts[0].threads[1].never_read_before);
            assert_eq!(t1.bookmarked_at.as_deref(), Some("2026-01-05T00:00:00Z"));
            assert!(exported.accounts[0].attention_events[0].read);
            assert!(exported.accounts[0].attention_events[0].cleared);
            assert_eq!(exported.accounts[0].alert_rules.len(), 2);
        }
    }

    #[test]
    fn should_round_trip_an_activity_rule() {
        let rule = filter(json!([
            { "field": "author", "op": "any", "values": [{ "group": "people" }] },
            { "field": "type", "op": "any", "values": ["pull-request"] },
            { "field": "activity", "op": "any", "values": ["team-review-requested"] },
        ]));
        let (_a, source) = temp_db();
        add_account(&source, 1, "octo");
        add_filter(&source, &rule, true, now());
        let bytes = export_bytes(&source, prefs());
        let (_b, mut target) = temp_db();
        add_account(&target, 1, "octo");

        merge_into(&mut target, &validate(&bytes, &RULES).unwrap()).unwrap();

        assert_eq!(
            stored_filters(&target),
            [stored(&rule, true, "2026-02-03T04:05:06Z")]
        );
    }

    fn news_file(url: &str) -> Value {
        old_file(
            BACKUP_VERSION,
            json!({ "newsBookmarks": [{
                "guid": "p1",
                "source": "changelog",
                "title": "Service retired",
                "url": url,
                "publishedAt": "2026-01-02T00:00:00Z",
                "kind": "Retired",
                "labels": ["Actions"],
                "bodyHtml": "<p>Body</p><script>alert(1)</script>",
                "read": true,
                "done": true,
            }] }),
        )
    }

    #[test]
    fn should_restore_a_news_bookmark_with_a_sanitized_body_and_export_it_again() {
        let (_dir, mut conn) = temp_db();
        add_account(&conn, 1, "octo");
        let bytes = serde_json::to_vec(&news_file("https://github.blog/changelog/p1")).unwrap();
        let backup = validate(&bytes, &RULES).unwrap();

        merge_into(&mut conn, &backup).unwrap();

        let exported = build(&conn, prefs()).unwrap();
        let expected = BackupNewsPost {
            body_html: "<p>Body</p>".to_owned(),
            ..backup.accounts[0].news_bookmarks[0].clone()
        };
        assert_eq!(exported.accounts[0].news_bookmarks, [expected]);
        assert!(!news::has_unseen(&conn).unwrap());
    }

    #[test]
    fn should_only_add_the_bookmark_to_a_news_post_already_stored() {
        let (_dir, mut conn) = temp_db();
        add_account(&conn, 1, "octo");
        let bytes = serde_json::to_vec(&news_file("https://github.blog/changelog/p1")).unwrap();
        let backup = validate(&bytes, &RULES).unwrap();
        merge_into(&mut conn, &backup).unwrap();
        conn.execute(
            "UPDATE news_post SET bookmarked = 0, done = 0, title = 'Local title'",
            [],
        )
        .unwrap();

        merge_into(&mut conn, &backup).unwrap();

        let posts = news::list(&conn).unwrap();
        assert_eq!(posts[0].title, "Local title");
        assert!(posts[0].bookmarked && !posts[0].done);
    }

    #[test]
    fn should_refuse_a_news_bookmark_that_links_outside_githubs_blog() {
        let bytes = serde_json::to_vec(&news_file("https://evil.example/p1")).unwrap();
        assert_eq!(validate(&bytes, &RULES), Err(damaged(ImportRefusal::Url)));
    }

    #[test]
    fn should_insert_threads_without_the_rebuilt_columns() {
        let (_a, source) = populated();
        let backup = validate(&export_bytes(&source, prefs()), &RULES).unwrap();
        let (_b, mut target) = temp_db();
        add_account(&target, 1, "octo");

        merge_into(&mut target, &backup).unwrap();

        let (checked_for, body): (Option<String>, Option<String>) = target
            .query_row(
                "SELECT checked_for, latest_comment_body FROM thread WHERE id = '101'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!((checked_for, body), (None, None));
    }

    #[test]
    fn should_change_nothing_when_merged_a_second_time() {
        let (_a, source) = populated();
        let backup = validate(&export_bytes(&source, prefs()), &RULES).unwrap();
        let (_b, mut target) = temp_db();
        add_account(&target, 1, "octo");

        merge_into(&mut target, &backup).unwrap();
        let first = build(&target, prefs()).unwrap().accounts;
        merge_into(&mut target, &backup).unwrap();

        assert_eq!(build(&target, prefs()).unwrap().accounts, first);
    }

    #[test]
    fn should_keep_local_read_state_when_the_local_thread_is_newer() {
        let (_a, source) = populated();
        let backup = validate(&export_bytes(&source, prefs()), &RULES).unwrap();
        let (_b, mut target) = temp_db();
        add_account(&target, 1, "octo");
        add_thread(&target, "101", "2026-02-01T00:00:00Z");

        merge_into(&mut target, &backup).unwrap();

        let (unread, since, unsub): (bool, Option<String>, bool) = target
            .query_row(
                "SELECT local_unread, unread_since, unsubscribed FROM thread WHERE id = '101'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!((unread, since, unsub), (false, None, false));
    }

    #[test]
    fn should_take_the_backup_read_state_when_the_backup_thread_is_newer() {
        let (_a, source) = populated();
        let backup = validate(&export_bytes(&source, prefs()), &RULES).unwrap();
        let (_b, mut target) = temp_db();
        add_account(&target, 1, "octo");
        add_thread(&target, "101", "2025-12-01T00:00:00Z");
        add_thread(&target, "102", "2025-12-01T00:00:00Z");

        merge_into(&mut target, &backup).unwrap();

        let never_read_before: bool = target
            .query_row(
                "SELECT never_read_before FROM thread WHERE id = '102'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(never_read_before);
        let (unread, unsub): (bool, bool) = target
            .query_row(
                "SELECT local_unread, unsubscribed FROM thread WHERE id = '101'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert!(unread && unsub);
    }

    #[test]
    fn should_keep_a_mark_as_unread_made_after_the_export_when_updated_at_is_equal() {
        let (_a, mut source) = populated();
        let backup = validate(&export_bytes(&source, prefs()), &RULES).unwrap();
        // Thread 102 was exported read. Mark as unread leaves updated_at alone.
        source
            .execute("UPDATE thread SET local_unread = 1 WHERE id = '102'", [])
            .unwrap();

        merge_into(&mut source, &backup).unwrap();

        let unread: bool = source
            .query_row(
                "SELECT local_unread FROM thread WHERE id = '102'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(unread);
    }

    #[test]
    fn should_or_bookmarks_and_event_flags_and_keep_the_earlier_bookmark_time() {
        let (_a, source) = populated();
        let backup = validate(&export_bytes(&source, prefs()), &RULES).unwrap();
        let (_b, mut target) = temp_db();
        add_account(&target, 1, "octo");
        add_thread(&target, "101", "2026-01-02T00:00:00Z");
        add_thread(&target, "102", "2026-01-03T00:00:00Z");
        add_event(&target, "101", "e1");
        target
            .execute(
                "UPDATE thread SET bookmarked = 1, bookmarked_at = '2026-01-04T00:00:00Z' WHERE id = '102'",
                [],
            )
            .unwrap();
        target
            .execute(
                "UPDATE thread SET bookmarked_at = '2026-01-09T00:00:00Z', bookmarked = 1 WHERE id = '101'",
                [],
            )
            .unwrap();

        merge_into(&mut target, &backup).unwrap();

        let t = |id: &str| -> (bool, Option<String>) {
            target
                .query_row(
                    "SELECT bookmarked, bookmarked_at FROM thread WHERE id = ?1",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .unwrap()
        };
        assert_eq!(t("101"), (true, Some("2026-01-05T00:00:00Z".to_owned())));
        assert_eq!(t("102"), (true, Some("2026-01-04T00:00:00Z".to_owned())));
        let (read, cleared): (bool, bool) = target
            .query_row("SELECT read, cleared FROM attention_event", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert!(read && cleared);
    }

    #[test]
    fn should_add_reminders_the_user_does_not_have_and_keep_local_ones() {
        const IN_BACKUP: &str = "2026-01-20T11:00:00.500+02:00";
        const SEEN_IN_BACKUP: &str = "2026-01-21T08:00:00Z";
        const LOCAL: &str = "2026-03-01T09:00:00Z";
        type Stored = (Option<String>, bool, Option<String>);
        type Time = Option<&'static str>;
        let some = |text: &str| Some(text.to_owned());
        // (name, in the backup, seen in the backup, stored before, expected)
        let cases: [(&str, Time, Time, Time, Stored); 5] = [
            (
                "not seen, in the past",
                Some(IN_BACKUP),
                None,
                None,
                (some("2026-01-20T09:00:00Z"), false, None),
            ),
            (
                "seen",
                Some(IN_BACKUP),
                Some(SEEN_IN_BACKUP),
                None,
                (some("2026-01-20T09:00:00Z"), true, some(SEEN_IN_BACKUP)),
            ),
            (
                "both have one",
                Some(IN_BACKUP),
                Some(SEEN_IN_BACKUP),
                Some(LOCAL),
                (some(LOCAL), false, None),
            ),
            (
                "only the local one",
                None,
                None,
                Some(LOCAL),
                (some(LOCAL), false, None),
            ),
            ("neither", None, None, None, (None, false, None)),
        ];
        for (name, reminder, seen, local, expected) in cases {
            let (_a, source) = populated();
            let mut value = value_of(&source);
            let thread = &mut value["accounts"][0]["threads"][0];
            thread["reminderAt"] = json!(reminder);
            thread["reminderSeenAt"] = json!(seen);
            let backup = validate_value(&value).unwrap();
            let (_b, mut target) = temp_db();
            add_account(&target, 1, "octo");
            if local.is_some() {
                add_thread(&target, "101", "2026-01-02T00:00:00Z");
                target
                    .execute("UPDATE thread SET reminder_at = ?1", [local])
                    .unwrap();
            }

            merge_into(&mut target, &backup).unwrap();

            let stored: Stored = target
                .query_row(
                    "SELECT reminder_at, reminder_is_due, reminder_seen_at
                     FROM thread WHERE id = '101'",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .unwrap();
            assert_eq!(stored, expected, "{name}");
        }
    }

    #[test]
    fn should_import_a_thread_of_a_version_4_backup_with_no_reminder() {
        let (_a, mut conn) = populated();
        let mut value = value_of(&conn);
        value["version"] = json!(4);
        for thread in value["accounts"][0]["threads"].as_array_mut().unwrap() {
            let thread = thread.as_object_mut().unwrap();
            thread.remove("reminderAt").unwrap();
            thread.remove("reminderSeenAt").unwrap();
            thread.remove("neverReadBefore").unwrap();
        }
        let at = "2026-03-01T09:00:00Z".parse().unwrap();
        threads::set_reminder(&conn, &["101".to_owned()], at).unwrap();

        merge_into(&mut conn, &validate_value(&value).unwrap()).unwrap();

        let reminders: Vec<Option<String>> = build(&conn, prefs()).unwrap().accounts[0]
            .threads
            .iter()
            .map(|thread| thread.reminder_at.clone())
            .collect();
        assert_eq!(reminders, [Some("2026-03-01T09:00:00Z".to_owned()), None]);
    }

    #[test]
    fn should_replace_alert_rules_by_key_and_keep_local_only_keys() {
        let (_a, source) = populated();
        let backup = validate(&export_bytes(&source, prefs()), &RULES).unwrap();
        let (_b, mut target) = temp_db();
        add_account(&target, 1, "octo");
        alert_rules::set(&target, crate::dto::AlertScope::Group, "your-prs", false).unwrap();
        alert_rules::set(&target, crate::dto::AlertScope::Owner, "local-only", false).unwrap();

        merge_into(&mut target, &backup).unwrap();

        let rules = build(&target, prefs())
            .unwrap()
            .accounts
            .remove(0)
            .alert_rules;
        let enabled = |key: &str| rules.iter().find(|r| r.key == key).map(|r| r.enabled);
        assert_eq!(enabled("your-prs"), Some(true));
        assert_eq!(enabled("octo/repo"), Some(false));
        assert_eq!(enabled("local-only"), Some(false));
    }

    #[test]
    fn should_keep_the_same_owners_alerting_when_an_older_backup_has_three_owner_groups() {
        // Whether the user's repositories, organizations, and people were On. The same ones alert after.
        for on in [
            [false, false, false],
            [true, true, true],
            [true, false, false],
            [false, true, false],
            [false, true, true],
        ] {
            let (_dir, mut conn) = temp_db();
            add_account(&conn, 1, "octo");
            add_thread(&conn, "1", "2026-01-02T00:00:00Z");
            add_thread(&conn, "2", "2026-01-02T00:00:00Z");
            conn.execute_batch(
                "UPDATE thread SET repo_owner = 'acme', owner_type = 'Organization' WHERE id = '1';
                 UPDATE thread SET repo_owner = 'bob', owner_type = 'User' WHERE id = '2';",
            )
            .unwrap();
            let file = old_file(
                4,
                json!({ "alertRules": [
                    { "scope": "group", "key": "viewer", "enabled": on[0] },
                    { "scope": "group", "key": "organizations", "enabled": on[1] },
                    { "scope": "group", "key": "people", "enabled": on[2] },
                    { "scope": "owner", "key": "Bob", "enabled": true },
                ] }),
            );

            merge_into(&mut conn, &validate_value(&file).unwrap()).unwrap();

            let rules = AlertRules::from_rows(&alert_rules::list(&conn).unwrap());
            let alerting = ["octo", "acme", "bob"].map(|owner| rules.resolve_repo(owner, "x/y"));
            assert_eq!(alerting, on);
        }
    }

    #[test]
    fn should_round_trip_auto_done_rules_in_order_with_their_state() {
        let (_a, source) = populated();
        let backup = validate(&export_bytes(&source, prefs()), &RULES).unwrap();
        let (_b, mut target) = temp_db();
        add_account(&target, 1, "octo");

        merge_into(&mut target, &backup).unwrap();

        assert_eq!(
            stored_filters(&target),
            [
                stored(&narrowed_filter("stale"), true, "2026-02-03T04:05:06Z"),
                stored(&narrowed_filter("wontfix"), false, "2026-02-03T04:05:06Z"),
            ]
        );
    }

    #[test]
    fn should_take_the_files_state_and_restart_only_rules_it_adds_or_turns_on() {
        let (_a, source) = temp_db();
        add_account(&source, 1, "octo");
        add_filter(&source, &narrowed_filter("on-both"), true, now());
        add_filter(&source, &narrowed_filter("turned-on"), true, now());
        add_filter(&source, &narrowed_filter("turned-off"), false, now());
        add_filter(&source, &narrowed_filter("added"), true, now());
        let mut value = value_of(&source);
        // A hand-edited file spells a name differently from the stored rule.
        value["accounts"][0]["autoDoneFilters"][0]["conditions"]["conditions"][1]["values"] =
            json!(["On-Both"]);
        let backup = validate_value(&value).unwrap();
        let (_b, mut target) = temp_db();
        add_account(&target, 1, "octo");
        let before: Timestamp = "2026-01-01T00:00:00Z".parse().unwrap();
        add_filter(&target, &narrowed_filter("local-only"), true, before);
        add_filter(&target, &narrowed_filter("on-both"), true, before);
        add_filter(&target, &narrowed_filter("turned-on"), false, before);
        add_filter(&target, &narrowed_filter("turned-off"), true, before);

        merge_into(&mut target, &backup).unwrap();

        let (kept, imported) = ("2026-01-01T00:00:00Z", "2026-02-03T04:05:06Z");
        assert_eq!(
            stored_filters(&target),
            [
                stored(&narrowed_filter("local-only"), true, kept),
                stored(&narrowed_filter("on-both"), true, kept),
                stored(&narrowed_filter("turned-on"), true, imported),
                stored(&narrowed_filter("turned-off"), false, kept),
                stored(&narrowed_filter("added"), true, imported),
            ]
        );
    }

    #[test]
    fn should_convert_the_switches_of_a_version_4_backup() {
        let on = ["your-pr-merged", "other-issue-opened", "bot-issue-closed"];
        let switches: Vec<Value> = [
            "your-pr-merged",
            "your-pr-closed",
            "your-issue-closed",
            "other-pr-opened",
            "other-pr-merged",
            "other-pr-closed",
            "other-issue-opened",
            "other-issue-closed",
            "bot-pr-opened",
            "bot-pr-merged",
            "bot-pr-closed",
            "bot-issue-opened",
            "bot-issue-closed",
        ]
        .into_iter()
        .map(|rule| json!({ "rule": rule, "enabled": on.contains(&rule) }))
        .collect();
        let value = old_file(
            4,
            json!({
                "autoDoneRules": switches,
                "autoDoneBots": [
                    { "login": "renovate", "rules": ["bot-pr-merged"] },
                    { "login": "dependabot", "rules": [] },
                ],
            }),
        );
        let backup = validate_value(&value).unwrap();
        let (_b, mut target) = temp_db();
        add_account(&target, 1, "octo");
        let before: Timestamp = "2026-01-01T00:00:00Z".parse().unwrap();
        // Equal to the file's Off switch `your-pr-closed`.
        let your_closed = filter(json!([
            { "field": "author", "op": "any", "values": [{ "group": "you" }] },
            { "field": "type", "op": "any", "values": ["pull-request"] },
            { "field": "status", "op": "any", "values": ["closed"] },
        ]));
        add_filter(&target, &your_closed, true, before);
        // The file's listed bot has this switch Off.
        let renovate_closed = filter(json!([
            { "field": "author", "op": "any", "values": [{ "bot": "renovate" }] },
            { "field": "type", "op": "any", "values": ["pull-request"] },
            { "field": "status", "op": "any", "values": ["closed"] },
        ]));
        add_filter(&target, &renovate_closed, true, before);

        merge_into(&mut target, &backup).unwrap();

        let imported = |conditions: &str| {
            (
                format!(r#"{{"match":"all","conditions":[{conditions}]}}"#),
                true,
                "2026-02-03T04:05:06Z".to_owned(),
            )
        };
        assert_eq!(
            stored_filters(&target),
            [
                stored(&your_closed, false, "2026-01-01T00:00:00Z"),
                stored(&renovate_closed, true, "2026-01-01T00:00:00Z"),
                imported(
                    r#"{"field":"author","op":"any","values":[{"group":"you"}]},{"field":"type","op":"any","values":["pull-request"]},{"field":"status","op":"any","values":["merged"]}"#
                ),
                imported(
                    r#"{"field":"author","op":"any","values":[{"group":"people"}]},{"field":"type","op":"any","values":["issue"]},{"field":"status","op":"any","values":["new"]}"#
                ),
                imported(
                    r#"{"field":"author","op":"any","values":[{"group":"bots"}]},{"field":"author","op":"none","values":[{"bot":"dependabot"},{"bot":"renovate"}]},{"field":"type","op":"any","values":["issue"]},{"field":"status","op":"any","values":["closed"]}"#
                ),
                imported(
                    r#"{"field":"author","op":"any","values":[{"bot":"renovate"}]},{"field":"type","op":"any","values":["pull-request"]},{"field":"status","op":"any","values":["merged"]}"#
                ),
            ]
        );
    }

    #[test]
    fn should_cover_open_threads_without_replies_for_an_open_rule_of_a_version_5_backup() {
        let with_status = |statuses: Value| {
            json!([
                { "field": "author", "op": "any", "values": [{ "group": "bots" }] },
                { "field": "type", "op": "any", "values": ["pull-request"] },
                { "field": "status", "op": "any", "values": statuses },
            ])
        };
        for (version, expected) in [(5, json!(["new", "open"])), (6, json!(["open"]))] {
            let value = old_file(
                version,
                json!({ "autoDoneFilters": [{
                    "conditions": { "match": "all", "conditions": with_status(json!(["open"])) },
                    "enabled": true,
                }] }),
            );
            let backup = validate_value(&value).unwrap();
            let (_b, mut target) = temp_db();
            add_account(&target, 1, "octo");

            merge_into(&mut target, &backup).unwrap();

            assert_eq!(
                stored_filters(&target),
                [stored(
                    &filter(with_status(expected)),
                    true,
                    "2026-02-03T04:05:06Z"
                )],
                "version {version}"
            );
        }
    }

    #[test]
    fn should_import_a_version_2_backup_with_no_bots() {
        let value = old_file(
            2,
            json!({ "autoDoneRules": [{ "rule": "bot-pr-opened", "enabled": true }] }),
        );
        let backup = validate_value(&value).unwrap();
        let (_b, mut target) = temp_db();
        add_account(&target, 1, "octo");

        merge_into(&mut target, &backup).unwrap();

        let bots_opened = filter(json!([
            { "field": "author", "op": "any", "values": [{ "group": "bots" }] },
            { "field": "type", "op": "any", "values": ["pull-request"] },
            { "field": "status", "op": "any", "values": ["new"] },
        ]));
        assert_eq!(
            stored_filters(&target),
            [stored(&bots_opened, true, "2026-02-03T04:05:06Z")]
        );
    }

    #[test]
    fn should_refuse_an_invalid_auto_done_rule() {
        let (_a, conn) = populated();
        let invalid = [
            // Nothing narrows it.
            json!([
                { "field": "author", "op": "any", "values": [{ "group": "you" }] },
                { "field": "type", "op": "any", "values": ["issue", "pull-request"] },
            ]),
            json!([
                { "field": "author", "op": "any", "values": [{ "person": "bad name" }] },
                { "field": "label", "op": "any", "values": ["stale"] },
                { "field": "type", "op": "any", "values": ["issue", "pull-request"] },
            ]),
        ];
        for conditions in invalid {
            let mut value = value_of(&conn);
            value["accounts"][0]["autoDoneFilters"][0]["conditions"]["conditions"] =
                conditions.clone();
            assert_eq!(
                validate_value(&value),
                Err(damaged(ImportRefusal::AutoDoneRule)),
                "{conditions}"
            );
        }
    }

    #[test]
    fn should_refuse_a_bot_with_a_bad_login_or_a_non_bot_switch() {
        let (_a, conn) = populated();
        let bad_bots = [
            json!({ "login": "Dependabot[bot]", "rules": [] }),
            json!({ "login": "", "rules": [] }),
            json!({ "login": "bad name", "rules": [] }),
            json!({ "login": "dependabot", "rules": ["your-pr-merged"] }),
        ];
        for bot in bad_bots {
            let mut value = value_of(&conn);
            value["accounts"][0]["autoDoneBots"] = json!([bot]);
            assert_eq!(
                validate_value(&value),
                Err(damaged(ImportRefusal::Bot)),
                "{bot}"
            );
        }
    }

    #[test]
    fn should_round_trip_the_read_project_changes_setting() {
        let (_a, source) = populated();
        permissions::set_scope_status(&source, ProjectScopeStatus::Granted).unwrap();
        permissions::set_enabled(&source, true).unwrap();
        let backup = validate(&export_bytes(&source, prefs()), &RULES).unwrap();
        let (_b, mut target) = temp_db();
        add_account(&target, 1, "octo");
        permissions::set_scope_status(&target, ProjectScopeStatus::Granted).unwrap();

        merge_into(&mut target, &backup).unwrap();

        assert!(permissions::read(&target).unwrap().enabled);
    }

    #[test]
    fn should_keep_the_read_project_changes_setting_when_a_version_3_backup_has_none() {
        let (_a, source) = populated();
        let mut value = value_of(&source);
        value["version"] = json!(3);
        value["accounts"][0]
            .as_object_mut()
            .unwrap()
            .remove("readProjectChanges")
            .unwrap();
        let backup = validate_value(&value).unwrap();
        let (_b, mut target) = temp_db();
        add_account(&target, 1, "octo");
        permissions::set_scope_status(&target, ProjectScopeStatus::Granted).unwrap();
        permissions::set_enabled(&target, true).unwrap();

        merge_into(&mut target, &backup).unwrap();

        assert!(permissions::read(&target).unwrap().enabled);
    }

    #[test]
    fn should_refuse_another_accounts_backup_and_write_nothing() {
        let (_a, source) = populated();
        let backup = validate(&export_bytes(&source, prefs()), &RULES).unwrap();
        let (_b, mut target) = temp_db();
        add_account(&target, 2, "other");
        add_thread(&target, "o1", "2026-01-02T00:00:00Z");
        let before = build(&target, prefs()).unwrap().accounts;
        let changes_before = target.total_changes();

        let result = merge_into(&mut target, &backup);

        assert_eq!(
            result,
            Err(refusal(
                BackupError::OtherAccount {
                    signed_in: "other".to_owned()
                },
                ImportRefusal::OtherAccount
            ))
        );
        assert_eq!(target.total_changes(), changes_before);
        assert_eq!(build(&target, prefs()).unwrap().accounts, before);
        assert_eq!(count(&target, "account"), 1);
        assert_eq!(count(&target, "thread"), 1);
        assert_eq!(count(&target, "attention_event"), 0);
        assert_eq!(count(&target, "alert_rule"), 0);
    }

    #[test]
    fn should_refuse_a_backup_that_holds_the_signed_in_account_and_another() {
        let (_a, source) = populated();
        let mut backup = validate(&export_bytes(&source, prefs()), &RULES).unwrap();
        let mut other = backup.accounts[0].clone();
        other.id = 2;
        other.login = "other".to_owned();
        backup.accounts.push(other);
        let (_b, mut target) = temp_db();
        add_account(&target, 1, "octo");
        let changes_before = target.total_changes();

        let result = merge_into(&mut target, &backup);

        assert_eq!(
            result,
            Err(refusal(
                BackupError::OtherAccount {
                    signed_in: "octo".to_owned()
                },
                ImportRefusal::OtherAccount
            ))
        );
        assert_eq!(target.total_changes(), changes_before);
        assert_eq!(count(&target, "account"), 1);
        assert_eq!(count(&target, "thread"), 0);
    }

    #[test]
    fn should_leave_the_credential_out_of_the_export() {
        let (_a, conn) = populated();
        let token = "ghp_fixture_secret_token";
        // A past date, so the export's own `exportedAt` never matches it.
        account::set_token_expires_at(&conn, Some("2001-02-03T00:00:00Z")).unwrap();

        let text = String::from_utf8(export_bytes(&conn, prefs())).unwrap();

        assert!(!text.contains(token));
        assert!(!text.contains("\"token"));
        assert!(!text.contains("2001-02-03"));
    }

    #[test]
    fn should_report_not_a_backup_for_a_file_that_is_not_one() {
        let inputs: [(&str, &[u8]); 3] = [
            ("a file that is not json", b"hello, world"),
            (
                "an object without the marker",
                br#"{"name": "package", "version": 1}"#,
            ),
            ("an array", b"[1, 2]"),
        ];
        for (name, bytes) in inputs {
            assert_eq!(
                validate(bytes, &RULES),
                Err(refusal(BackupError::NotABackup, ImportRefusal::NotABackup)),
                "case {name}"
            );
        }
    }

    fn value_of(conn: &Connection) -> Value {
        serde_json::from_slice(&export_bytes(conn, prefs())).unwrap()
    }

    fn validate_value(value: &Value) -> Result<Backup, ImportFailure> {
        validate(&serde_json::to_vec(value).unwrap(), &RULES)
    }

    #[test]
    fn should_report_too_new_for_a_newer_version() {
        let (_a, conn) = populated();
        let mut value = value_of(&conn);
        value["version"] = json!(BACKUP_VERSION + 1);
        value["accounts"] = json!("a shape this version cannot read");
        assert_eq!(
            validate_value(&value),
            Err(refusal(BackupError::TooNew, ImportRefusal::TooNew))
        );
    }

    #[test]
    fn should_report_damaged_for_a_truncated_backup() {
        let (_a, conn) = populated();
        let bytes = export_bytes(&conn, prefs());
        assert_eq!(
            validate(&bytes[..bytes.len() / 2], &RULES),
            Err(damaged(ImportRefusal::Truncated))
        );
    }

    #[test]
    fn should_report_damaged_for_a_bad_enum_value_or_a_missing_preference() {
        use ImportRefusal::{OwnerType, ReminderTime, Shape};

        let (_a, conn) = populated();
        type Edit = fn(&mut Value);
        let paths: [(Edit, ImportRefusal); 10] = [
            (
                |v| v["accounts"][0]["threads"][0]["reminderAt"] = json!("tomorrow"),
                ReminderTime,
            ),
            (
                |v| v["accounts"][0]["threads"][0]["reminderSeenAt"] = json!("tomorrow"),
                ReminderTime,
            ),
            (
                |v| {
                    v["accounts"][0]["threads"][0]["reminderSeenAt"] =
                        json!("9999-12-30T00:00:00Z");
                },
                ReminderTime,
            ),
            (|v| v["preferences"]["colorMode"] = json!("sepia"), Shape),
            (
                |v| v["accounts"][0]["threads"][0]["subjectType"] = json!("Nope"),
                Shape,
            ),
            (
                |v| v["accounts"][0]["threads"][0]["ownerType"] = json!("organization"),
                OwnerType,
            ),
            (
                |v| v["accounts"][0]["attentionEvents"][0]["category"] = json!("nope"),
                Shape,
            ),
            (
                |v| v["accounts"][0]["alertRules"][0]["scope"] = json!("nope"),
                Shape,
            ),
            (
                |v| {
                    v["preferences"]
                        .as_object_mut()
                        .unwrap()
                        .remove("singleKeyShortcuts");
                },
                Shape,
            ),
            (
                |v| {
                    v.as_object_mut().unwrap().remove("version");
                },
                Shape,
            ),
        ];
        for (case, (edit, reason)) in paths.into_iter().enumerate() {
            let mut value = value_of(&conn);
            edit(&mut value);
            assert_eq!(validate_value(&value), Err(damaged(reason)), "case {case}");
        }
    }

    #[test]
    fn should_import_a_backup_without_sidebar_rows_as_none() {
        let (_a, conn) = populated();
        let mut value = value_of(&conn);
        value["version"] = json!(1);
        value["preferences"]
            .as_object_mut()
            .unwrap()
            .remove("sidebarRows");

        let backup = validate_value(&value).unwrap();

        assert_eq!(backup.preferences.sidebar_rows, None);
    }

    #[test]
    fn should_keep_shortcut_keys_and_import_a_backup_without_them_as_none() {
        let (_a, conn) = populated();
        let keys = BTreeMap::from([
            ("done".to_owned(), Some("g e".to_owned())),
            ("read".to_owned(), None),
        ]);
        let preferences = BackupPreferences {
            shortcut_keys: Some(keys.clone()),
            ..prefs()
        };
        let bytes = export_bytes(&conn, preferences);

        let backup = validate(&bytes, &RULES).unwrap();
        assert_eq!(backup.preferences.shortcut_keys, Some(keys));

        let mut value = value_of(&conn);
        value["preferences"]
            .as_object_mut()
            .unwrap()
            .remove("shortcutKeys");

        let backup = validate_value(&value).unwrap();
        assert_eq!(backup.preferences.shortcut_keys, None);
    }

    #[test]
    fn should_import_a_backup_without_a_zoom_level_as_none() {
        let (_a, conn) = populated();
        let mut value = value_of(&conn);
        value["preferences"].as_object_mut().unwrap().remove("zoom");

        let backup = validate_value(&value).unwrap();
        assert_eq!(backup.preferences.zoom, None);
    }

    #[test]
    fn should_report_damaged_for_an_alert_rule_key_without_a_row() {
        let (_a, conn) = populated();
        let keys = [
            ("category", "team-review-requested"),
            ("category", "nope"),
            ("group", "archived"),
            ("repo", "web"),
        ];
        for (scope, key) in keys {
            let mut value = value_of(&conn);
            value["accounts"][0]["alertRules"] =
                json!([{ "scope": scope, "key": key, "enabled": true }]);
            assert_eq!(
                validate_value(&value),
                Err(damaged(ImportRefusal::AlertRule)),
                "{scope}:{key}"
            );
        }
    }

    #[test]
    fn should_export_a_backup_that_imports_again_with_a_stored_team_review_rule() {
        let (_a, conn) = populated();
        alert_rules::set(
            &conn,
            crate::dto::AlertScope::Category,
            "team-review-requested",
            false,
        )
        .unwrap();
        let backup = validate_value(&value_of(&conn)).unwrap();
        assert!(
            backup.accounts[0]
                .alert_rules
                .iter()
                .all(|rule| rule.key != "team-review-requested")
        );
    }

    #[test]
    fn should_report_damaged_for_an_invalid_sidebar_row_id() {
        let (_a, conn) = populated();
        for id in ["bogus:x", "repo:", "no-colon", ":x"] {
            let mut value = value_of(&conn);
            value["preferences"]["sidebarRows"] = json!({ id: true });
            assert_eq!(
                validate_value(&value),
                Err(damaged(ImportRefusal::SidebarRow)),
                "{id}"
            );
        }
    }

    #[test]
    fn should_report_damaged_for_a_foreign_url() {
        let (_a, conn) = populated();
        let edits: [fn(&mut Value); 4] = [
            |v| v["accounts"][0]["avatarUrl"] = json!("https://evil.example/me.png"),
            |v| v["accounts"][0]["threads"][0]["repoHtmlUrl"] = json!("https://evil.example/x"),
            |v| v["accounts"][0]["threads"][0]["subjectHtmlUrl"] = json!("javascript:alert(1)"),
            |v| {
                v["accounts"][0]["threads"][0]["repoOwnerAvatarUrl"] =
                    json!("https://evil.example/a.png")
            },
        ];
        for edit in edits {
            let mut value = value_of(&conn);
            edit(&mut value);
            assert_eq!(validate_value(&value), Err(damaged(ImportRefusal::Url)));
        }
    }

    #[test]
    fn should_report_damaged_for_a_thread_id_or_repo_name_that_is_not_one() {
        let (_a, conn) = populated();
        use ImportRefusal::{RepoName, ThreadId};

        let cases = [
            ("id", "../../repos/octo/repo/git/refs/heads/main", ThreadId),
            ("id", "", ThreadId),
            ("repoOwner", "octo/repo", RepoName),
            ("repoOwner", "..", RepoName),
            ("repoName", "repo/../other", RepoName),
            ("repoName", "repo?per_page=1", RepoName),
        ];
        for (field, text, reason) in cases {
            let mut value = value_of(&conn);
            value["accounts"][0]["threads"][0][field] = json!(text);
            assert_eq!(
                validate_value(&value),
                Err(damaged(reason)),
                "{field}: {text}"
            );
        }
    }

    #[test]
    fn should_allow_data_svg_avatars_only_when_the_rules_say_so() {
        let (_a, conn) = populated();
        let mut value = value_of(&conn);
        value["accounts"][0]["threads"][0]["repoOwnerAvatarUrl"] =
            json!("data:image/svg+xml,<svg/>");
        let bytes = serde_json::to_vec(&value).unwrap();
        assert_eq!(validate(&bytes, &RULES), Err(damaged(ImportRefusal::Url)));
        let mock = UrlRules {
            allow_data_svg_avatars: true,
        };
        assert!(validate(&bytes, &mock).is_ok());
    }

    #[test]
    fn should_accept_an_empty_owner_avatar() {
        let (_a, conn) = populated();
        let mut value = value_of(&conn);
        value["accounts"][0]["threads"][0]["repoOwnerAvatarUrl"] = json!("");
        assert!(validate_value(&value).is_ok());
    }

    #[test]
    fn should_list_an_imported_bookmark_that_no_activity_check_will_read() {
        type Step = fn(&Transaction, &[String]) -> rusqlite::Result<()>;
        struct Case {
            name: &'static str,
            /// The `updated_at` of a row already there, which has no `activity_at`.
            local: Option<&'static str>,
            subject_type: &'static str,
            done: bool,
            /// Runs after the import. The thread waits for its check until then.
            then: Option<Step>,
        }
        let case = |name, local, subject_type, done, then| Case {
            name,
            local,
            subject_type,
            done,
            then,
        };
        let cases = [
            case("inserted Done", None, "PullRequest", true, None),
            case("inserted with no check", None, "Release", false, None),
            case(
                "updated to Done",
                Some("2025-12-01T00:00:00Z"),
                "PullRequest",
                true,
                None,
            ),
            case(
                "dropped by GitHub",
                None,
                "PullRequest",
                false,
                Some(threads::drop_unlisted_in_tx),
            ),
            case(
                "marked Done on GitHub",
                None,
                "PullRequest",
                false,
                Some(|tx, ids| threads::mark_done_on_github_in_tx(tx, ids)),
            ),
        ];
        for case in cases {
            let (_a, source) = temp_db();
            add_account(&source, 1, "octo");
            add_thread(&source, "101", "2026-01-02T00:00:00Z");
            source
                .execute(
                    "UPDATE thread SET bookmarked = 1, subject_type = ?1, is_done = ?2",
                    params![case.subject_type, case.done],
                )
                .unwrap();
            let backup = validate(&export_bytes(&source, prefs()), &RULES).unwrap();
            let (_b, mut target) = temp_db();
            add_account(&target, 1, "octo");
            if let Some(updated_at) = case.local {
                add_thread(&target, "101", updated_at);
            }
            let listed = |conn: &Connection| -> Vec<String> {
                let rows = threads::list_for_ui(conn).unwrap();
                rows.into_iter().map(|thread| thread.id).collect()
            };

            merge_into(&mut target, &backup).unwrap();

            if let Some(step) = case.then {
                assert!(listed(&target).is_empty(), "{}: before", case.name);
                let tx = target.transaction().unwrap();
                step(&tx, &["101".to_owned()]).unwrap();
                tx.commit().unwrap();
            }
            assert_eq!(listed(&target), ["101"], "{}", case.name);
        }
    }

    #[test]
    fn should_report_damaged_and_roll_back_for_an_attention_event_with_no_thread() {
        let (_a, conn) = populated();
        let mut value = value_of(&conn);
        value["accounts"][0]["attentionEvents"][0]["threadId"] = json!("missing");
        let backup = validate_value(&value).unwrap();
        let (_b, mut target) = temp_db();
        add_account(&target, 1, "octo");

        let tx = target.transaction().unwrap();
        let result = merge(&tx, &backup, now());
        drop(tx);

        assert_eq!(result, Err(damaged(ImportRefusal::Constraint)));
        assert_eq!(count(&target, "thread"), 0);
        assert_eq!(count(&target, "alert_rule"), 0);
    }
}
