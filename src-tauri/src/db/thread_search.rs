//! Finds stored threads by title, number, or GitHub reference, Done ones included.

use std::cmp::Reverse;
use std::collections::HashMap;

use rusqlite::Connection;

use crate::db::rows::{Listing, ROW_KEY_SQL, RowMember, Shape, Standing};
use crate::db::threads::{
    QUIET_RUN_SQL, SHOWN_NUMBER_SQL, SHOWN_TITLE_SQL, THREAD_CHECKED_SQL, done_sql, search_rows,
    standing,
};
use crate::dto::{GithubSearch, Thread};
use crate::error::AppError;
use crate::links::{self, ItemRef};

/// The most rows one search gives.
const LIMIT: usize = 20;

/// What the user typed, read as one item or as text.
pub enum Query {
    Item(ItemRef),
    Text(String),
}

impl Query {
    pub fn parse(query: &str) -> Self {
        let query = query.trim();
        links::parse_item(query).map_or_else(|| Self::Text(query.to_owned()), Self::Item)
    }

    /// Where the same search goes on GitHub.
    pub fn github(&self) -> Result<GithubSearch, AppError> {
        Ok(match self {
            Self::Item(item) => GithubSearch {
                url: item.url()?,
                item: Some(item.label()),
            },
            Self::Text(text) => GithubSearch {
                url: links::issue_search_url(text)?,
                item: None,
            },
        })
    }
}

/// The lowercased words of a text query.
fn terms(text: &str) -> Vec<String> {
    text.to_lowercase()
        .split_whitespace()
        .map(str::to_owned)
        .collect()
}

/// Whether every term is part of the title or is the number, as `123` or `#123`. The UI filters its
/// lists by the same rule.
fn matches_terms(title: &str, number: Option<i64>, terms: &[String]) -> bool {
    let title = title.to_lowercase();
    terms.iter().all(|term| {
        let digits = term.strip_prefix('#').unwrap_or(term);
        title.contains(term.as_str())
            || links::parse_number(digits).is_some_and(|wanted| number == Some(wanted))
    })
}

/// What a search reads of every stored notification.
struct Candidate {
    id: String,
    row_key: String,
    repo_full_name: String,
    title: String,
    number: Option<i64>,
    activity_at: String,
    is_run: bool,
    standing: Standing,
}

impl RowMember for Candidate {
    fn id(&self) -> &str {
        &self.id
    }

    fn activity_at(&self) -> &str {
        &self.activity_at
    }

    fn is_run(&self) -> bool {
        self.is_run
    }

    fn standing(&self) -> Standing {
        self.standing
    }
}

fn candidates(conn: &Connection) -> rusqlite::Result<Vec<Candidate>> {
    conn.prepare(&format!(
        "SELECT t.id, {ROW_KEY_SQL}, t.repo_full_name, {SHOWN_TITLE_SQL}, {SHOWN_NUMBER_SQL},
                t.activity_at, t.subject_type = 'CheckSuite', {done} AS done,
                {THREAD_CHECKED_SQL} AS checked, t.bookmarked,
                t.reminder_at IS NOT NULL AS has_reminder, {QUIET_RUN_SQL} AS quiet_run
         FROM thread t
         LEFT JOIN action_queue q ON q.thread_id = t.id",
        done = done_sql(),
    ))?
    .query_map([], |row| {
        Ok(Candidate {
            id: row.get(0)?,
            row_key: row.get(1)?,
            repo_full_name: row.get(2)?,
            title: row.get(3)?,
            number: row.get(4)?,
            // NULL only before the first check, and no row lists or dates from such a thread.
            activity_at: row.get::<_, Option<String>>(5)?.unwrap_or_default(),
            is_run: row.get(6)?,
            standing: standing(row)?,
        })
    })?
    .collect()
}

/// The rows that match `query`, the ones not Done first, then newest first, `LIMIT` at most.
pub fn search(conn: &Connection, query: &Query) -> rusqlite::Result<Vec<Thread>> {
    let terms = match query {
        Query::Item(_) => Vec::new(),
        Query::Text(text) => terms(text),
    };
    if matches!(query, Query::Text(_)) && terms.is_empty() {
        return Ok(Vec::new());
    }
    let mut by_key: HashMap<String, Vec<Candidate>> = HashMap::new();
    for candidate in candidates(conn)? {
        by_key
            .entry(candidate.row_key.clone())
            .or_default()
            .push(candidate);
    }
    // The order and the title come from the same choice the row is built with.
    let mut found: Vec<_> = by_key
        .values_mut()
        .filter_map(|members| Shape::of(members, Listing::Search))
        .filter(|shape| {
            let source = shape.source;
            match query {
                Query::Item(item) => {
                    source.number == Some(item.number)
                        && source
                            .repo_full_name
                            .eq_ignore_ascii_case(&format!("{}/{}", item.owner, item.repo))
                }
                Query::Text(_) => matches_terms(&source.title, source.number, &terms),
            }
        })
        .collect();
    found.sort_by_key(|shape| (shape.is_done(), Reverse(shape.activity_at()), shape.id()));
    let ids: Vec<String> = found
        .iter()
        .take(LIMIT)
        .map(|shape| shape.source.id.clone())
        .collect();
    let mut rows = search_rows(conn, &ids)?;
    // Stable, so each half stays newest first.
    rows.sort_by_key(|row| row.is_done);
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use jiff::Timestamp;
    use rusqlite::params;

    use super::*;
    use crate::db::action_queue::{self, Origin, Wanted};
    use crate::db::test_support::temp_db;
    use crate::db::threads::{list_for_ui, list_for_ui_ids};

    fn at(time: &str) -> String {
        format!("2026-11-16T{time}:00Z")
    }

    /// A read issue of `o/r`, whose row key is its id.
    fn issue(conn: &Connection, id: &str, title: &str, number: i64, time: &str) {
        conn.execute(
            "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, subject_type, subject_title, subject_number, reason, unread_remote,
                updated_at, activity_at)
             VALUES (?1, 'o/r', 'o', 'r', 0, 'https://github.com/o/r', 'Issue', ?2, ?3, 'author',
                0, ?4, ?4)",
            params![id, title, number, at(time)],
        )
        .unwrap();
    }

    /// The own notification of pull request 7.
    fn own(conn: &Connection, time: &str) {
        issue(conn, "own", "Add search", 7, time);
        set(conn, "own", "subject_type = 'PullRequest'");
    }

    /// A successful, so quiet, CI notification of pull request 7.
    fn run(conn: &Connection, id: &str, time: &str) {
        conn.execute(
            "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, subject_type, subject_title, reason, unread_remote, updated_at,
                activity_at, ci_pr_number, ci_pr_title, ci_pr_checked_for, ci_outcome)
             VALUES (?1, 'o/r', 'o', 'r', 0, 'https://github.com/o/r', 'CheckSuite',
                'Build workflow run succeeded for search branch', 'ci_activity', 0, ?2, ?2, 7,
                'Add search', ?2, 'success')",
            params![id, at(time)],
        )
        .unwrap();
    }

    fn set(conn: &Connection, id: &str, assignment: &str) {
        conn.execute(
            &format!("UPDATE thread SET {assignment} WHERE id = ?1"),
            params![id],
        )
        .unwrap();
    }

    fn done(conn: &Connection, id: &str) {
        set(conn, id, "is_done = 1");
    }

    fn find(conn: &Connection, query: &str) -> Vec<Thread> {
        search(conn, &Query::parse(query)).unwrap()
    }

    fn ids(rows: &[Thread]) -> Vec<&str> {
        rows.iter().map(|row| row.id.as_str()).collect()
    }

    #[test]
    fn should_send_each_query_form_to_its_github_page() {
        let item =
            |label: &'static str, path: &str| (Some(label), format!("https://github.com/{path}"));
        let text = |encoded: &str| {
            (
                None,
                format!("https://github.com/search?q={encoded}&type=issues"),
            )
        };
        let cases = [
            (
                "https://github.com/o/r/issues/7",
                item("o/r#7", "o/r/issues/7"),
            ),
            (
                "https://github.com/o/r/pull/7",
                item("o/r#7", "o/r/issues/7"),
            ),
            (
                "https://github.com/o/r/pull/7/files",
                item("o/r#7", "o/r/issues/7"),
            ),
            (
                "https://github.com/o/r/pull/7?diff=split",
                item("o/r#7", "o/r/issues/7"),
            ),
            (
                "https://github.com/o/r/issues/7#issuecomment-99",
                item("o/r#7", "o/r/issues/7"),
            ),
            (
                "https://github.com/o/r/discussions/3#discussioncomment-9",
                item("o/r#3", "o/r/discussions/3"),
            ),
            (
                "  my-org/my.repo_1#123 ",
                item("my-org/my.repo_1#123", "my-org/my.repo_1/issues/123"),
            ),
            (
                "https://gitlab.com/o/r/issues/7",
                text("https%3A%2F%2Fgitlab.com%2Fo%2Fr%2Fissues%2F7"),
            ),
            (
                "https://github.com.evil.example/o/r/issues/7",
                text("https%3A%2F%2Fgithub.com.evil.example%2Fo%2Fr%2Fissues%2F7"),
            ),
            (
                "https://github.com/o/r/issues/7 crash",
                text("https%3A%2F%2Fgithub.com%2Fo%2Fr%2Fissues%2F7+crash"),
            ),
            ("../r#1", text("..%2Fr%231")),
            ("o/r?x#1", text("o%2Fr%3Fx%231")),
            ("o/r#+7", text("o%2Fr%23%2B7")),
            ("#123", text("%23123")),
            ("a&b=c 100%", text("a%26b%3Dc+100%25")),
        ];
        for (query, (label, url)) in cases {
            let github = Query::parse(query).github().unwrap();
            assert_eq!(github.item.as_deref(), label, "{query}");
            assert_eq!(github.url, url, "{query}");
        }
    }

    #[test]
    fn should_agree_with_the_ui_on_which_threads_match() {
        let fixture: serde_json::Value =
            serde_json::from_str(include_str!("../../../src/test/thread-search-fixture.json"))
                .unwrap();
        for case in fixture.as_array().unwrap() {
            let matched = matches_terms(
                case["title"].as_str().unwrap(),
                case["number"].as_i64(),
                &terms(case["query"].as_str().unwrap()),
            );
            assert_eq!(matched, case["matches"].as_bool().unwrap(), "{case}");
        }
    }

    #[test]
    fn should_find_the_item_a_link_or_reference_names() {
        let (_dir, conn) = temp_db();
        issue(&conn, "101", "Crash", 12, "06:00");
        issue(&conn, "102", "Mentions 12", 120, "07:00");
        run(&conn, "r1", "08:00");
        let cases: [(&str, &[&str]); 5] = [
            ("O/R#12", &["101"]),
            ("https://github.com/o/r/issues/12#issuecomment-1", &["101"]),
            ("https://github.com/o/r/pull/7/files", &["r1"]),
            ("o/other#12", &[]),
            ("o/r#101", &[]),
        ];
        for (query, expected) in cases {
            assert_eq!(ids(&find(&conn, query)), expected, "{query}");
        }
    }

    #[test]
    fn should_give_one_row_for_a_pull_request_and_its_ci_notifications() {
        let (_dir, conn) = temp_db();
        own(&conn, "06:00");
        run(&conn, "r1", "07:00");
        run(&conn, "r2", "08:00");

        let rows = find(&conn, "add search");

        assert_eq!(ids(&rows), ["own"]);
        assert_eq!(rows[0].notification_ids, ["own", "r1", "r2"]);
    }

    #[test]
    fn should_keep_a_not_done_row_ahead_of_newer_done_ones_at_the_limit() {
        let (_dir, conn) = temp_db();
        issue(&conn, "open", "Bug", 1, "01:00");
        for n in 10..31 {
            issue(&conn, &format!("d{n}"), "Bug", n, &format!("02:{n}"));
            done(&conn, &format!("d{n}"));
        }
        // A queued Done counts as Done, so this older one is past the limit.
        issue(&conn, "queued", "Bug", 2, "00:30");
        action_queue::set_wanted(
            &conn,
            "queued",
            Wanted::Done,
            Origin::User,
            Timestamp::UNIX_EPOCH,
        )
        .unwrap();

        let rows = find(&conn, "bug");

        let mut expected = vec!["open".to_owned()];
        expected.extend((12..31).rev().map(|n| format!("d{n}")));
        assert_eq!(ids(&rows), expected);
    }

    #[test]
    fn should_cut_at_the_limit_by_the_time_each_row_shows() {
        let (_dir, conn) = temp_db();
        for n in 10..29 {
            issue(&conn, &format!("d{n}"), "Add search", n, "10:00");
            done(&conn, &format!("d{n}"));
        }
        // The Done pull request shows its own time, not its later run's.
        own(&conn, "06:00");
        done(&conn, "own");
        run(&conn, "r1", "09:00");
        issue(&conn, "between", "Add search", 2, "07:00");
        done(&conn, "between");

        let rows = find(&conn, "add search");

        assert_eq!(rows.len(), 20);
        assert_eq!(rows[19].id, "between");
    }

    #[test]
    fn should_find_done_threads_no_list_shows() {
        let (_dir, conn) = temp_db();
        issue(&conn, "101", "Old crash", 12, "06:00");
        done(&conn, "101");
        own(&conn, "05:00");
        done(&conn, "own");
        run(&conn, "r1", "07:00");
        let stored = ["101", "own", "r1"].map(str::to_owned);
        assert_eq!(list_for_ui(&conn).unwrap(), []);
        assert_eq!(list_for_ui_ids(&conn, &stored).unwrap(), []);

        let issue_rows = find(&conn, "crash");
        let pull_rows = find(&conn, "o/r#7");

        assert_eq!(ids(&issue_rows), ["101"]);
        assert!(issue_rows[0].is_done);
        assert_eq!(ids(&pull_rows), ["own"]);
        assert_eq!(pull_rows[0].notification_ids, ["own", "r1"]);
        assert!(pull_rows[0].is_done);
        assert!(!pull_rows[0].can_unsubscribe);
    }

    #[test]
    fn should_treat_a_queued_done_as_done() {
        let (_dir, conn) = temp_db();
        issue(&conn, "open", "Bug", 1, "01:00");
        issue(&conn, "queued", "Bug", 2, "02:00");
        action_queue::set_wanted(
            &conn,
            "queued",
            Wanted::Done,
            Origin::User,
            Timestamp::UNIX_EPOCH,
        )
        .unwrap();

        let rows = find(&conn, "bug");

        assert_eq!(ids(&rows), ["open", "queued"]);
        assert!(rows[1].is_done);
    }

    #[test]
    fn should_leave_out_a_thread_the_activity_check_has_not_read() {
        let (_dir, conn) = temp_db();
        issue(&conn, "101", "Bug", 1, "01:00");
        set(&conn, "101", "activity_at = NULL");

        assert_eq!(find(&conn, "bug"), []);
    }
}
