use jiff::Timestamp;
use rusqlite::{Connection, Row, types::Type};

use super::format::{
    BACKUP_FORMAT, BACKUP_VERSION, Backup, BackupAccount, BackupAlertRule, BackupAttentionEvent,
    BackupAutoDoneFilter, BackupNewsPost, BackupPreferences, BackupReadProjectChanges,
    BackupThread,
};
use crate::db::{account, alert_rules, auto_done_filters, news, permissions};
use crate::dto::{AlertScope, AttentionCategory, CloseReason, SubjectState, SubjectType};
use crate::timestamp::rfc3339_secs;

fn conversion_error(index: usize, message: &'static str) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(index, Type::Text, message.into())
}

/// Builds a backup of the active account. `preferences` are written as given.
pub fn build(conn: &Connection, preferences: BackupPreferences) -> rusqlite::Result<Backup> {
    let row = account::get(conn)?.expect("an open database has an account row");
    let accounts = vec![read_account(conn, &row.account)?];
    Ok(Backup {
        format: BACKUP_FORMAT.to_owned(),
        version: BACKUP_VERSION,
        exported_at: rfc3339_secs(Timestamp::now()),
        preferences,
        accounts,
    })
}

fn read_account(
    conn: &Connection,
    account: &crate::dto::Account,
) -> rusqlite::Result<BackupAccount> {
    let project_changes = permissions::read(conn)?;
    Ok(BackupAccount {
        id: account.id,
        login: account.login.clone(),
        avatar_url: account.avatar_url.clone(),
        alert_rules: read_alert_rules(conn)?,
        auto_done_filters: read_auto_done_filters(conn)?,
        auto_done_rules: Vec::new(),
        auto_done_bots: Vec::new(),
        read_project_changes: Some(BackupReadProjectChanges {
            enabled: project_changes.enabled,
            turned_off_by_app: project_changes.turned_off_by_app,
        }),
        threads: read_threads(conn)?,
        attention_events: read_attention_events(conn)?,
        news_bookmarks: read_news_bookmarks(conn)?,
    })
}

/// Leaves out a stored rule whose key no longer has a row, so the backup imports again.
fn read_alert_rules(conn: &Connection) -> rusqlite::Result<Vec<BackupAlertRule>> {
    let mut stmt =
        conn.prepare("SELECT scope, key, enabled FROM alert_rule ORDER BY scope, key")?;
    let rules = stmt
        .query_map([], |row| {
            let scope: AlertScope = row
                .get::<_, String>(0)?
                .parse()
                .map_err(|_| conversion_error(0, "unknown alert scope"))?;
            Ok(BackupAlertRule {
                scope,
                key: row.get(1)?,
                enabled: row.get(2)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rules
        .into_iter()
        .filter(|rule| alert_rules::is_valid_key(rule.scope, &rule.key))
        .collect())
}

fn read_auto_done_filters(conn: &Connection) -> rusqlite::Result<Vec<BackupAutoDoneFilter>> {
    Ok(auto_done_filters::list(conn)?
        .into_iter()
        .map(|row| BackupAutoDoneFilter {
            conditions: row.conditions,
            enabled: row.enabled,
        })
        .collect())
}

fn optional_enum<T>(
    row: &Row,
    index: usize,
    parse: impl Fn(&str) -> Result<T, crate::dto::ParseEnumError>,
) -> rusqlite::Result<Option<T>> {
    row.get::<_, Option<String>>(index)?
        .map(|text| parse(&text).map_err(|_| conversion_error(index, "unknown enum value")))
        .transpose()
}

/// Leaves out workflow waits, which are not notifications of GitHub's.
fn read_threads(conn: &Connection) -> rusqlite::Result<Vec<BackupThread>> {
    let mut stmt = conn.prepare(
        "SELECT id, repo_full_name, repo_owner, repo_name, repo_private, repo_html_url,
                subject_type, subject_title, subject_url, subject_number, reason,
                unread_remote, local_unread, updated_at, last_read_at, bookmarked, bookmarked_at,
                is_done, subject_html_url, unread_since, repo_owner_avatar_url, owner_type,
                is_author, subject_state, close_reason, is_draft, unsubscribed, reminder_at,
                reminder_seen_at, never_read_before
         FROM thread WHERE workflow_wait = 0 ORDER BY id",
    )?;
    stmt.query_map([], |row| {
        Ok(BackupThread {
            id: row.get(0)?,
            repo_full_name: row.get(1)?,
            repo_owner: row.get(2)?,
            repo_name: row.get(3)?,
            repo_private: row.get(4)?,
            repo_html_url: row.get(5)?,
            subject_type: SubjectType::from_api(&row.get::<_, String>(6)?),
            subject_title: row.get(7)?,
            subject_url: row.get(8)?,
            subject_number: row.get(9)?,
            reason: row.get(10)?,
            unread_remote: row.get(11)?,
            local_unread: row.get(12)?,
            updated_at: row.get(13)?,
            last_read_at: row.get(14)?,
            bookmarked: row.get(15)?,
            bookmarked_at: row.get(16)?,
            is_done: row.get(17)?,
            subject_html_url: row.get(18)?,
            unread_since: row.get(19)?,
            repo_owner_avatar_url: row.get(20)?,
            owner_type: row.get(21)?,
            is_author: row.get(22)?,
            subject_state: optional_enum(row, 23, SubjectState::from_db)?,
            close_reason: optional_enum(row, 24, CloseReason::from_db)?,
            is_draft: row.get(25)?,
            unsubscribed: row.get(26)?,
            reminder_at: row.get(27)?,
            reminder_seen_at: row.get(28)?,
            never_read_before: row.get(29)?,
        })
    })?
    .collect()
}

fn read_attention_events(conn: &Connection) -> rusqlite::Result<Vec<BackupAttentionEvent>> {
    let mut stmt = conn.prepare(
        "SELECT thread_id, event_id, category, created_at, read, cleared, fragment
         FROM attention_event ORDER BY thread_id, event_id",
    )?;
    stmt.query_map([], |row| {
        let category: AttentionCategory = row
            .get::<_, String>(2)?
            .parse()
            .map_err(|_| conversion_error(2, "unknown category"))?;
        Ok(BackupAttentionEvent {
            thread_id: row.get(0)?,
            event_id: row.get(1)?,
            category,
            created_at: row.get(3)?,
            read: row.get(4)?,
            cleared: row.get(5)?,
            fragment: row.get(6)?,
        })
    })?
    .collect()
}

fn read_news_bookmarks(conn: &Connection) -> rusqlite::Result<Vec<BackupNewsPost>> {
    news::list(conn)?
        .into_iter()
        .filter(|post| post.bookmarked)
        .map(|post| {
            let body = news::body(conn, &post.guid)?.unwrap_or_default();
            Ok(BackupNewsPost {
                body_html: body.as_str().to_owned(),
                guid: post.guid,
                source: post.source,
                title: post.title,
                url: post.url,
                published_at: post.published_at,
                kind: post.kind,
                labels: post.labels,
                read: post.read,
                done: post.done,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use serde::Serialize;

    use super::*;
    use crate::db::test_support::{YOUR_PR_MERGED, add_auto_done_rule, temp_db};

    /// The `thread` columns a backup leaves out, because the app rebuilds them.
    const REBUILT_THREAD_COLUMNS: &[&str] = &[
        "activity_at",
        "advisory_checked_for",
        "advisory_id",
        "author_association",
        "author_avatar_url",
        "author_login",
        "bot_avatar_url",
        "bot_login",
        "can_write_base",
        "check_status",
        "checked_for",
        "ci_from_viewer_pr",
        "ci_outcome",
        "ci_passed_since",
        "ci_pr_checked_for",
        "ci_pr_number",
        "ci_pr_title",
        "ci_run_commit_headline",
        "ci_run_head_sha",
        "ci_run_html_url",
        "ci_run_id",
        "ci_run_match",
        "ci_run_number",
        "ci_run_started_at",
        "deployment_checked_for",
        "deployment_environment",
        "deployment_run_number",
        "deployment_workflow",
        "first_new_anchor",
        "first_new_fragment",
        "has_person_reply",
        "head_branch_deletable",
        "head_branch_exists",
        "head_oid",
        "labels",
        "latest_comment_body",
        "opened_at",
        "opened_by_bot",
        "reminder_is_due",
        "revive_pending",
        "workflow_wait",
    ];

    fn snake_case(camel: &str) -> String {
        camel
            .chars()
            .flat_map(|c| {
                let underscore = c.is_ascii_uppercase().then_some('_');
                underscore.into_iter().chain([c.to_ascii_lowercase()])
            })
            .collect()
    }

    #[test]
    fn should_leave_workflow_waits_out() {
        let (_dir, conn) = temp_db();
        conn.execute(
            "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, subject_type, subject_title, reason, unread_remote, updated_at,
                workflow_wait)
             VALUES ('1', 'o/r', 'o', 'r', 0, 'https://github.com/o/r', 'Issue', 'Title',
                'mention', 1, '2026-01-01T00:00:00Z', 0),
                ('wait', 'o/r', 'o', 'r', 0, 'https://github.com/o/r', 'CheckSuite', 'Title',
                'ci_activity', 1, '2026-01-01T00:00:00Z', 1)",
            [],
        )
        .unwrap();

        let ids: Vec<String> = read_threads(&conn)
            .unwrap()
            .into_iter()
            .map(|thread| thread.id)
            .collect();

        assert_eq!(ids, ["1"]);
    }

    fn exported_fields(row: &impl Serialize) -> Vec<String> {
        let value = serde_json::to_value(row).unwrap();
        value
            .as_object()
            .unwrap()
            .keys()
            .map(|field| snake_case(field))
            .collect()
    }

    /// One row in each table whose rows hold something only the user has.
    fn add_one_row_each(conn: &Connection) {
        conn.execute_batch(
            "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, subject_type, subject_title, reason, unread_remote, updated_at)
             VALUES ('1', 'octo/repo', 'octo', 'repo', 0, 'https://github.com/octo/repo', 'Issue',
                'Title', 'mention', 1, '2026-01-01T00:00:00Z');
             INSERT INTO attention_event (thread_id, event_id, category, created_at)
             VALUES ('1', 'e1', 'mention', '2026-01-01T00:00:00Z');
             INSERT INTO alert_rule (scope, key, enabled) VALUES ('repo', 'octo/repo', 0);
             INSERT INTO news_post (guid, source, title, url, published_at, labels, body_html,
                bookmarked)
             VALUES ('g1', 'changelog', 'Title', 'https://github.blog/changelog/1',
                '2026-01-01T00:00:00Z', '[]', '<p>Body</p>', 1);",
        )
        .unwrap();
        add_auto_done_rule(conn, YOUR_PR_MERGED, Timestamp::UNIX_EPOCH);
    }

    #[test]
    fn should_export_or_exclude_every_column_of_the_tables_with_user_data() {
        let (_dir, conn) = temp_db();
        add_one_row_each(&conn);
        let cases: [(&str, Vec<String>, &[&str]); 5] = [
            (
                "thread",
                exported_fields(&read_threads(&conn).unwrap()[0]),
                REBUILT_THREAD_COLUMNS,
            ),
            (
                "attention_event",
                exported_fields(&read_attention_events(&conn).unwrap()[0]),
                // An activity check reads the teams from GitHub.
                &["teams"],
            ),
            (
                "alert_rule",
                exported_fields(&read_alert_rules(&conn).unwrap()[0]),
                &[],
            ),
            (
                "auto_done_filter",
                exported_fields(&read_auto_done_filters(&conn).unwrap()[0]),
                // An imported rule gets its own id, and acts only on activity after the import.
                &["id", "active_since"],
            ),
            (
                "news_post",
                exported_fields(&read_news_bookmarks(&conn).unwrap()[0]),
                // Every exported post is bookmarked, and an import marks the posts it adds as seen.
                &["bookmarked", "seen"],
            ),
        ];

        for (table, exported, left_out) in cases {
            let mut accounted = exported;
            accounted.extend(left_out.iter().map(|&column| column.to_owned()));
            accounted.sort();
            let mut columns: Vec<String> = conn
                .prepare("SELECT name FROM pragma_table_info(?1)")
                .unwrap()
                .query_map([table], |row| row.get(0))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap();
            columns.sort();

            // A column missing on the left is neither exported nor listed. One extra on the left is
            // both, or is listed and does not exist.
            assert_eq!(accounted, columns, "{table}");
        }
    }
}
