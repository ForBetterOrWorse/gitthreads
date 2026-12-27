//! Finds stored threads by title, number, or GitHub reference, Done ones included, and suggests the
//! owners and repositories to search inside.

use std::cmp::Reverse;
use std::collections::HashMap;

use rusqlite::Connection;

use crate::db::rows::{Listing, ROW_KEY_SQL, RowMember, Shape, Standing};
use crate::db::threads::{
    QUIET_RUN_SQL, SHOWN_NUMBER_SQL, SHOWN_TITLE_SQL, THREAD_CHECKED_SQL, done_sql, search_rows,
    standing,
};
use crate::dto::{GithubSearch, SearchLevel, Thread};
use crate::error::AppError;
use crate::links::{self, ItemRef};

/// The most rows one search gives.
const LIMIT: usize = 20;

/// The most suggestions one search gives, except when it lists an owner's repositories.
const SUGGESTION_LIMIT: usize = 3;

/// What the user typed, read as one item or as text inside a level.
pub enum Query {
    Item(ItemRef),
    Text {
        text: String,
        level: Option<SearchLevel>,
    },
}

/// What the stored threads answer to a query.
pub struct Found {
    pub threads: Vec<Thread>,
    pub suggestions: Vec<SearchLevel>,
}

impl Query {
    /// Refuses a level whose names are not plain path segments, because it comes from the webview
    /// and goes into the GitHub address.
    pub fn parse(query: &str, level: Option<SearchLevel>) -> Result<Self, AppError> {
        if let Some(level) = &level {
            let mut names = std::iter::once(&level.owner).chain(&level.repo);
            if !names.all(|name| links::is_safe_segment(name)) {
                return Err(AppError::InvalidSearchLevel);
            }
        }
        let query = query.trim();
        let item = links::parse_item(query).or_else(|| {
            // Inside a repository, `#123` names one of its items.
            let level = level.as_ref()?;
            Some(ItemRef {
                owner: level.owner.clone(),
                repo: level.repo.clone()?,
                number: links::parse_number(query.strip_prefix('#')?)?,
                is_discussion: false,
            })
        });
        Ok(match item {
            Some(item) => Self::Item(item),
            None => Self::Text {
                text: query.to_owned(),
                level,
            },
        })
    }

    /// Where the same search goes on GitHub.
    pub fn github(&self) -> Result<GithubSearch, AppError> {
        Ok(match self {
            Self::Item(item) => GithubSearch {
                url: item.url()?,
                item: Some(item.label()),
            },
            Self::Text { text, level } => {
                let qualifier = level.as_ref().map(|level| match &level.repo {
                    Some(repo) => format!("repo:{}/{repo}", level.owner),
                    // `user:` covers organizations too.
                    None => format!("user:{}", level.owner),
                });
                let searched = match qualifier {
                    Some(qualifier) if text.is_empty() => qualifier,
                    Some(qualifier) => format!("{qualifier} {text}"),
                    None => text.clone(),
                };
                GithubSearch {
                    url: links::issue_search_url(&searched)?,
                    item: None,
                }
            }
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

/// Whether every term is part of the title or the advisory id, or is the number, as `123` or `#123`.
/// The UI filters its lists by the same rule.
fn matches_terms(
    title: &str,
    number: Option<i64>,
    advisory_id: Option<&str>,
    terms: &[String],
) -> bool {
    let title = title.to_lowercase();
    let advisory_id = advisory_id.unwrap_or_default().to_lowercase();
    terms.iter().all(|term| {
        let digits = term.strip_prefix('#').unwrap_or(term);
        title.contains(term.as_str())
            || advisory_id.contains(term.as_str())
            || links::parse_number(digits).is_some_and(|wanted| number == Some(wanted))
    })
}

/// What a search reads of every stored notification.
struct Candidate {
    id: String,
    row_key: String,
    repo_owner: String,
    repo_name: String,
    title: String,
    number: Option<i64>,
    advisory_id: Option<String>,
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
        "SELECT t.id, {ROW_KEY_SQL}, t.repo_owner, t.repo_name, {SHOWN_TITLE_SQL}, {SHOWN_NUMBER_SQL},
                t.activity_at, t.subject_type = 'CheckSuite', {done} AS done,
                {THREAD_CHECKED_SQL} AS checked, t.bookmarked,
                t.reminder_at IS NOT NULL AS has_reminder, {QUIET_RUN_SQL} AS quiet_run,
                t.advisory_id
         FROM thread t
         LEFT JOIN action_queue q ON q.thread_id = t.id",
        done = done_sql(),
    ))?
    .query_map([], |row| {
        Ok(Candidate {
            id: row.get(0)?,
            row_key: row.get(1)?,
            repo_owner: row.get(2)?,
            repo_name: row.get(3)?,
            title: row.get(4)?,
            number: row.get(5)?,
            advisory_id: row.get("advisory_id")?,
            // NULL only before the first check, and no row lists or dates from such a thread.
            activity_at: row.get::<_, Option<String>>(6)?.unwrap_or_default(),
            is_run: row.get(7)?,
            standing: standing(row)?,
        })
    })?
    .collect()
}

/// Whether `candidate` is in the owner or repository `level` names. GitHub names ignore ASCII case.
fn is_inside(candidate: &Candidate, owner: &str, repo: Option<&str>) -> bool {
    candidate.repo_owner.eq_ignore_ascii_case(owner)
        && repo.is_none_or(|repo| candidate.repo_name.eq_ignore_ascii_case(repo))
}

/// `owner`, or `owner/repo`.
fn label(level: &SearchLevel) -> String {
    match &level.repo {
        Some(repo) => format!("{}/{repo}", level.owner),
        None => level.owner.clone(),
    }
}

/// The owners and repositories of `shown` that `text` starts to name inside `level`: a name equal to
/// the typed one first, then alphabetical.
fn suggestions(shown: &[&Candidate], text: &str, level: Option<&SearchLevel>) -> Vec<SearchLevel> {
    // The one owner whose repositories are offered, if any, and what a name must start with.
    let (owner, prefix) = match level {
        Some(SearchLevel { repo: Some(_), .. }) => return Vec::new(),
        Some(level) => (Some(level.owner.as_str()), text),
        None if text.is_empty() => return Vec::new(),
        None => match text.split_once('/') {
            Some((owner, repo)) => (Some(owner), repo),
            None => (None, text),
        },
    };
    let prefix = prefix.to_ascii_lowercase();
    // Each with the name the typed text is compared to.
    let mut named = Vec::new();
    for candidate in shown {
        if owner.is_some_and(|owner| !is_inside(candidate, owner, None)) {
            continue;
        }
        let repository = SearchLevel {
            owner: candidate.repo_owner.clone(),
            repo: Some(candidate.repo_name.clone()),
        };
        named.push((&candidate.repo_name, repository));
        if owner.is_none() {
            let whole_owner = SearchLevel {
                owner: candidate.repo_owner.clone(),
                repo: None,
            };
            named.push((&candidate.repo_owner, whole_owner));
        }
    }
    named.retain(|(name, _)| name.to_ascii_lowercase().starts_with(&prefix));
    named.sort_by_cached_key(|(name, suggestion)| {
        let label = label(suggestion);
        (
            !name.eq_ignore_ascii_case(&prefix),
            label.to_ascii_lowercase(),
            label,
        )
    });
    named.dedup_by(|a, b| label(&a.1).eq_ignore_ascii_case(&label(&b.1)));
    // An owner level with no text lists all of its repositories.
    if level.is_none() || !text.is_empty() {
        named.truncate(SUGGESTION_LIMIT);
    }
    named
        .into_iter()
        .map(|(_, suggestion)| suggestion)
        .collect()
}

/// The rows that match `query`, the ones not Done first, then newest first, `LIMIT` at most, and the
/// suggestions for it. Empty text matches every row of a repository level, and none elsewhere.
pub fn search(conn: &Connection, query: &Query) -> rusqlite::Result<Found> {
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
        .collect();
    let suggestions = match query {
        Query::Item(_) => Vec::new(),
        Query::Text { text, level } => {
            let shown: Vec<_> = found.iter().map(|shape| shape.source).collect();
            suggestions(&shown, text, level.as_ref())
        }
    };
    match query {
        Query::Item(item) => found.retain(|shape| {
            shape.source.number == Some(item.number)
                && is_inside(shape.source, &item.owner, Some(&item.repo))
        }),
        Query::Text { text, level } => {
            let terms = terms(text);
            let lists_all = level.as_ref().is_some_and(|level| level.repo.is_some());
            found.retain(|shape| {
                let source = shape.source;
                (lists_all || !terms.is_empty())
                    && level
                        .as_ref()
                        .is_none_or(|level| is_inside(source, &level.owner, level.repo.as_deref()))
                    && matches_terms(
                        &source.title,
                        source.number,
                        source.advisory_id.as_deref(),
                        &terms,
                    )
            });
        }
    }
    found.sort_by_key(|shape| (shape.is_done(), Reverse(shape.activity_at()), shape.id()));
    let ids: Vec<String> = found
        .iter()
        .take(LIMIT)
        .map(|shape| shape.source.id.clone())
        .collect();
    let mut threads = search_rows(conn, &ids)?;
    // Stable, so each half stays newest first.
    threads.sort_by_key(|row| row.is_done);
    Ok(Found {
        threads,
        suggestions,
    })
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
        issue_in(conn, "o/r", id, title, number, time);
    }

    /// A read issue of the repository `full_name`, whose row key is its id.
    fn issue_in(
        conn: &Connection,
        full_name: &str,
        id: &str,
        title: &str,
        number: i64,
        time: &str,
    ) {
        let (owner, name) = full_name.split_once('/').unwrap();
        conn.execute(
            "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, subject_type, subject_title, subject_number, reason, unread_remote,
                updated_at, activity_at)
             VALUES (?1, ?5, ?6, ?7, 0, 'https://github.com/' || ?5, 'Issue', ?2, ?3, 'author',
                0, ?4, ?4)",
            params![id, title, number, at(time), full_name, owner, name],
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
        find_in(conn, query, None).threads
    }

    fn find_in(conn: &Connection, query: &str, level: Option<&str>) -> Found {
        search(conn, &parse(query, level)).unwrap()
    }

    /// `query` read inside the level written as `owner` or `owner/repo`.
    fn parse(query: &str, level: Option<&str>) -> Query {
        Query::parse(query, level.map(level_of)).unwrap()
    }

    fn level_of(written: &str) -> SearchLevel {
        let (owner, repo) = match written.split_once('/') {
            Some((owner, repo)) => (owner, Some(repo.to_owned())),
            None => (written, None),
        };
        SearchLevel {
            owner: owner.to_owned(),
            repo,
        }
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
            let github = parse(query, None).github().unwrap();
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
                case["advisoryId"].as_str(),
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

    #[test]
    fn should_keep_a_text_search_inside_its_level() {
        let (_dir, conn) = temp_db();
        issue_in(&conn, "Acme/Web", "web", "Bug", 1, "03:00");
        issue_in(&conn, "Acme/api", "api", "Bug", 2, "02:00");
        issue_in(&conn, "other/web", "other", "Bug", 3, "01:00");
        let cases: [(&str, &[&str]); 4] = [
            ("acme", &["web", "api"]),
            ("ACME", &["web", "api"]),
            ("acme/web", &["web"]),
            ("ACME/WEB", &["web"]),
        ];
        for (level, expected) in cases {
            let found = find_in(&conn, "bug", Some(level));
            assert_eq!(ids(&found.threads), expected, "{level}");
        }
    }

    #[test]
    fn should_read_a_number_or_a_link_by_the_level_it_is_typed_in() {
        let (_dir, conn) = temp_db();
        issue_in(&conn, "acme/web", "web", "Crash", 12, "03:00");
        issue_in(&conn, "acme/api", "api", "Crash", 12, "02:00");
        issue_in(&conn, "other/lib", "lib", "Crash", 12, "01:00");
        let link = "https://github.com/other/lib/issues/12";
        let cases: [(&str, &str, Option<&str>, &[&str]); 6] = [
            ("#12", "acme/web", Some("acme/web#12"), &["web"]),
            ("#12", "acme", None, &["web", "api"]),
            ("12", "acme/web", None, &["web"]),
            (link, "acme/web", Some("other/lib#12"), &["lib"]),
            (link, "acme", Some("other/lib#12"), &["lib"]),
            ("other/lib#12", "acme/web", Some("other/lib#12"), &["lib"]),
        ];
        for (query, level, item, expected) in cases {
            let found = find_in(&conn, query, Some(level));
            let github = parse(query, Some(level)).github().unwrap();
            assert_eq!(ids(&found.threads), expected, "{query} in {level}");
            assert_eq!(github.item.as_deref(), item, "{query} in {level}");
        }
    }

    #[test]
    fn should_list_threads_for_empty_text_only_inside_a_repository() {
        let (_dir, conn) = temp_db();
        for n in 10..31 {
            let id = format!("w{n}");
            issue_in(&conn, "acme/web", &id, "Bug", n, &format!("02:{n}"));
        }
        done(&conn, "w30");
        issue_in(&conn, "acme/api", "api", "Bug", 1, "03:00");

        let in_repo = find_in(&conn, "  ", Some("acme/web"));

        let newest: Vec<String> = (10..30).rev().map(|n| format!("w{n}")).collect();
        assert_eq!(ids(&in_repo.threads), newest);
        assert_eq!(find_in(&conn, "", Some("acme")).threads, []);
        assert_eq!(find_in(&conn, "", None).threads, []);
    }

    #[test]
    fn should_suggest_the_owners_and_repositories_the_text_starts_to_name() {
        let (_dir, conn) = temp_db();
        let repos = [
            "Acme/zeta",
            "Acme/Web",
            "Acme/api",
            "Acme/docs",
            "bob/web-kit",
            "dan/web",
            "webby/tools",
            "carol/acorn",
        ];
        for (n, repo) in (1..).zip(repos) {
            issue_in(&conn, repo, repo, "Crash", n, "01:00");
        }
        // A repository with only Done threads, and a second thread of one repository.
        done(&conn, "carol/acorn");
        issue_in(&conn, "Acme/Web", "again", "Crash", 20, "02:00");
        issue_in(&conn, "ghost/unread", "unread", "Crash", 21, "02:00");
        set(&conn, "unread", "activity_at = NULL");
        let cases: [(&str, Option<&str>, &[&str]); 17] = [
            ("ac", None, &["Acme", "carol/acorn"]),
            ("acorn", None, &["carol/acorn"]),
            // `dan/web` is named exactly `web`, so it comes before the alphabetically earlier
            // `bob/web-kit`.
            ("WEB", None, &["Acme/Web", "dan/web", "bob/web-kit"]),
            ("webby", None, &["webby"]),
            ("w", None, &["Acme/Web", "bob/web-kit", "dan/web"]),
            ("acme/", None, &["Acme/api", "Acme/docs", "Acme/Web"]),
            ("ACME/we", None, &["Acme/Web"]),
            ("bob/web", None, &["bob/web-kit"]),
            ("acm/we", None, &[]),
            ("gho", None, &[]),
            ("", None, &[]),
            (
                "",
                Some("acme"),
                &["Acme/api", "Acme/docs", "Acme/Web", "Acme/zeta"],
            ),
            ("Z", Some("acme"), &["Acme/zeta"]),
            ("acme", Some("acme"), &[]),
            ("web", Some("acme/web"), &[]),
            ("", Some("acme/web"), &[]),
            ("Acme/Web#2", None, &[]),
        ];
        for (query, level, expected) in cases {
            let found = find_in(&conn, query, level);
            let labels: Vec<String> = found.suggestions.iter().map(label).collect();
            assert_eq!(labels, expected, "{query} in {level:?}");
        }
    }

    #[test]
    fn should_search_github_inside_the_level() {
        let cases = [
            ("crash", "o/r", "repo%3Ao%2Fr+crash"),
            ("crash", "o", "user%3Ao+crash"),
            ("", "o/r", "repo%3Ao%2Fr"),
            ("", "o", "user%3Ao"),
            ("#12", "o", "user%3Ao+%2312"),
        ];
        for (query, level, encoded) in cases {
            let github = parse(query, Some(level)).github().unwrap();
            assert_eq!(
                github.url,
                format!("https://github.com/search?q={encoded}&type=issues"),
                "{query} in {level}"
            );
        }
    }

    #[test]
    fn should_refuse_a_level_that_is_not_plain_names() {
        let cases = [
            ("", None),
            ("o r", None),
            ("..", Some("r")),
            ("o", Some("")),
            ("o", Some("r is:open")),
            ("o", Some("r/x")),
        ];
        for (owner, repo) in cases {
            let level = SearchLevel {
                owner: owner.to_owned(),
                repo: repo.map(str::to_owned),
            };
            for query in ["crash", "o/r#7"] {
                assert!(
                    matches!(
                        Query::parse(query, Some(level.clone())),
                        Err(AppError::InvalidSearchLevel)
                    ),
                    "{level:?} {query}"
                );
            }
        }
    }
}
