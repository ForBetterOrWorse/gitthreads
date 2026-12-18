use std::sync::atomic::AtomicBool;

use chrono::{DateTime, Utc};
use secrecy::SecretString;
use tokio::time::Instant;

use super::activity_check::{CheckError, CheckRun, record_run_failure, with_db};
use crate::conversation::ci_run::{
    CiMatch, PrLink, RawPull, RawRunsResponse, head_search_path, pr_for_branch,
    pr_from_head_search, resolve_match, runs_request_path,
};
use crate::db::account;
use crate::db::threads::{self, CiLinkThread};
use crate::diagnostics::event::CheckKind;
use crate::github::GitHubClient;
use crate::github::limits::RequestError;
use crate::state::ClosableDb;

/// The most CI threads one run looks up, so a first sync with many CI threads spreads over a few
/// ticks.
pub const LINK_LIMIT: usize = 10;

/// What the runs request found for a thread: the open pull request its branch belongs to, if
/// exactly one does, and the run its notification was about. The match is `None` when the
/// `updated_at` or the matched run's link is unreadable, so opening the thread reads the runs
/// itself.
struct Found {
    pr_number: Option<i64>,
    ci_match: Option<CiMatch>,
}

async fn find_pr(
    client: &GitHubClient,
    token: &SecretString,
    viewer_login: &str,
    thread: &CiLinkThread,
) -> Result<Found, RequestError> {
    let runs_path = runs_request_path(&thread.repo_owner, &thread.repo_name, &thread.title.branch);
    let runs: RawRunsResponse = client
        .rest_get("CiRuns", &runs_path, token, None)
        .await?
        .json()?;
    let ci_match = DateTime::parse_from_rfc3339(&thread.updated_at)
        .ok()
        .and_then(|at| {
            resolve_match(
                &thread.title,
                viewer_login,
                at.with_timezone(&Utc),
                &runs.workflow_runs,
            )
            .ok()
        });
    let link = pr_for_branch(
        &thread.title,
        viewer_login,
        &thread.repo_full_name,
        &runs.workflow_runs,
    );
    let link = match link {
        PrLink::Fork { owner } => {
            let path = head_search_path(
                &thread.repo_owner,
                &thread.repo_name,
                &owner,
                &thread.title.branch,
            );
            let pulls: Vec<RawPull> = client
                .rest_get("CiPulls", &path, token, None)
                .await?
                .json()?;
            pr_from_head_search(&pulls)
        }
        other => other,
    };
    let pr_number = match link {
        PrLink::One(number) => Some(number),
        PrLink::None | PrLink::Many | PrLink::Fork { .. } => None,
    };
    Ok(Found {
        pr_number,
        ci_match,
    })
}

/// Errors tied to one thread's branch: not found, forbidden, an unreadable body, or a client error
/// GitHub answers for that branch alone (such as 410, 422, or 451). 401, 403, and 404 never reach
/// `Http`: they map to `Unauthorized`, `Forbidden`, and `NotFound`. A server error ends the run and
/// the thread is retried on the next tick.
fn is_branch_scoped(error: &RequestError) -> bool {
    match error {
        RequestError::NotFound | RequestError::Forbidden(_) => true,
        RequestError::Http { status, .. } => *status == 200 || (400..500).contains(status),
        _ => false,
    }
}

/// Looks up the pull request of up to `LINK_LIMIT` CI threads whose `updated_at` was not looked up
/// yet, one thread at a time. The run ends early when the app is stopping or `deadline` has passed
/// (not checked before the first request). `Offline`, `RateLimited`, and `Unauthorized` end the
/// run and leave the thread queued; a failure tied to one thread (not found, forbidden, an
/// unreadable body, a 4xx for its branch) marks it looked up with no link. `changed` is set when a thread's link changed.
pub async fn run_links(
    client: &GitHubClient,
    token: &SecretString,
    db: &ClosableDb,
    stopped: &AtomicBool,
    deadline: Instant,
) -> CheckRun {
    let mut run = CheckRun::default();
    run.error = link_threads(client, token, db, stopped, deadline, &mut run.changed)
        .await
        .err();
    record_run_failure(CheckKind::CiRun, run.error.as_ref());
    run
}

async fn link_threads(
    client: &GitHubClient,
    token: &SecretString,
    db: &ClosableDb,
    stopped: &AtomicBool,
    deadline: Instant,
    changed: &mut bool,
) -> Result<(), CheckError> {
    let (login, queue) = with_db(db, stopped, |conn| {
        let login = account::get(conn)?.map(|row| row.account.login);
        let queue = match login {
            Some(_) => threads::ci_link_queue(conn, LINK_LIMIT)?,
            None => Vec::new(),
        };
        Ok((login, queue))
    })?;
    let Some(login) = login else {
        return Ok(());
    };
    for (index, thread) in queue.iter().enumerate() {
        if index > 0 && Instant::now() >= deadline {
            return Ok(());
        }
        let found = match find_pr(client, token, &login, thread).await {
            Ok(found) => found,
            Err(error) if is_branch_scoped(&error) => Found {
                pr_number: None,
                ci_match: None,
            },
            Err(error) => return Err(CheckError::Request(error)),
        };
        *changed |= with_db(db, stopped, |conn| {
            threads::store_ci_link(
                conn,
                &thread.id,
                found.pr_number,
                found.ci_match.as_ref(),
                &thread.updated_at,
            )
        })?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use rusqlite::{Connection, params};
    use serde_json::{Value, json};
    use tempfile::TempDir;
    use wiremock::matchers::{method, path, query_param};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    use super::*;
    use crate::db::test_support::temp_db;
    use crate::dto::Account;
    use crate::github::test_support::mock_client;
    use crate::state::lock_db;

    const TOKEN: &str = "ghp_mock";
    const BRANCH: &str = "feat/login-form";
    const UPDATED_AT: &str = "2026-11-16T06:00:00Z";

    fn title() -> String {
        format!("Notification test workflow run failed for {BRANCH} branch")
    }

    fn insert_thread(conn: &Connection, id: &str, title: &str, updated_at: &str) {
        conn.execute(
            "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, subject_type, subject_title, reason, unread_remote, updated_at)
             VALUES (?1, 'o/r', 'o', 'r', 0, 'https://github.com/o/r', 'CheckSuite', ?2,
                'ci_activity', 1, ?3)",
            params![id, title, updated_at],
        )
        .unwrap();
    }

    fn db_with(threads: &[(&str, &str, &str)]) -> (TempDir, ClosableDb) {
        let (dir, conn) = temp_db();
        crate::db::account::upsert(
            &conn,
            &Account {
                id: 1,
                login: "mockuser".to_owned(),
                avatar_url: String::new(),
            },
        )
        .unwrap();
        for (id, title, updated_at) in threads {
            insert_thread(&conn, id, title, updated_at);
        }
        (dir, Mutex::new(Some(conn)))
    }

    fn column(db: &ClosableDb, id: &str, column: &str) -> Option<String> {
        lock_db(db)
            .as_ref()
            .unwrap()
            .query_row(
                &format!("SELECT CAST({column} AS TEXT) FROM thread WHERE id = ?1"),
                params![id],
                |row| row.get(0),
            )
            .unwrap()
    }

    fn run_json(prs: Value, head_repo: &str) -> Value {
        json!({
            "id": 1, "name": "Notification test", "head_branch": BRANCH, "conclusion": "failure",
            "updated_at": UPDATED_AT, "run_attempt": 1, "run_number": 1,
            "triggering_actor": {"login": "mockuser"},
            "html_url": "https://github.com/o/r/actions/runs/1", "head_sha": "abc",
            "pull_requests": prs,
            "head_repository": {"full_name": head_repo, "owner": {"login": head_repo.split('/').next().unwrap()}}
        })
    }

    fn same_repo_pr(number: i64) -> Value {
        json!([{
            "number": number,
            "head": {"ref": BRANCH},
            "base": {"repo": {"url": "https://api.github.com/repos/o/r"}}
        }])
    }

    async fn mount_runs(server: &MockServer, body: ResponseTemplate) {
        Mock::given(method("GET"))
            .and(path("/repos/o/r/actions/runs"))
            .and(query_param("branch", BRANCH))
            .respond_with(body)
            .mount(server)
            .await;
    }

    fn runs_of(run: Value) -> ResponseTemplate {
        ResponseTemplate::new(200).set_body_json(json!({"workflow_runs": [run]}))
    }

    async fn run(server: &MockServer, db: &ClosableDb) -> CheckRun {
        run_links(
            &mock_client(&server.uri()),
            &SecretString::from(TOKEN),
            db,
            &AtomicBool::new(false),
            Instant::now() + std::time::Duration::from_secs(60),
        )
        .await
    }

    #[tokio::test]
    async fn should_store_the_pull_request_a_same_repo_run_lists() {
        let server = MockServer::start().await;
        mount_runs(&server, runs_of(run_json(same_repo_pr(42), "o/r"))).await;
        let (_dir, db) = db_with(&[("1", &title(), UPDATED_AT)]);

        let result = run(&server, &db).await;

        assert!(result.error.is_none());
        assert!(result.changed);
        assert_eq!(column(&db, "1", "ci_pr_number").as_deref(), Some("42"));
        assert_eq!(
            column(&db, "1", "ci_pr_checked_for").as_deref(),
            Some(UPDATED_AT)
        );
    }

    #[tokio::test]
    async fn should_store_the_run_match_it_computed_for_the_updated_at() {
        let other_actor = {
            let mut run = run_json(json!([]), "o/r");
            run["triggering_actor"] = json!({"login": "someone"});
            run
        };
        let mut second = run_json(json!([]), "o/r");
        second["id"] = json!(2);
        let cases: [(Vec<Value>, &str); 3] = [
            (vec![run_json(same_repo_pr(42), "o/r")], "one"),
            (vec![other_actor], "none"),
            (vec![run_json(json!([]), "o/r"), second], "many"),
        ];
        for (runs, kind) in cases {
            let server = MockServer::start().await;
            mount_runs(
                &server,
                ResponseTemplate::new(200).set_body_json(json!({"workflow_runs": runs})),
            )
            .await;
            let (_dir, db) = db_with(&[("1", &title(), UPDATED_AT)]);

            run(&server, &db).await;

            assert_eq!(
                column(&db, "1", "ci_run_match").as_deref(),
                Some(kind),
                "{kind}"
            );
            let expected = |value: &str| (kind == "one").then(|| value.to_owned());
            assert_eq!(column(&db, "1", "ci_run_id"), expected("1"), "{kind}");
            assert_eq!(column(&db, "1", "ci_run_number"), expected("1"), "{kind}");
            assert_eq!(
                column(&db, "1", "ci_run_html_url"),
                expected("https://github.com/o/r/actions/runs/1"),
                "{kind}"
            );
            assert_eq!(
                column(&db, "1", "ci_run_head_sha"),
                expected("abc"),
                "{kind}"
            );
        }
    }

    #[tokio::test]
    async fn should_store_no_match_when_the_matched_run_links_off_github() {
        let server = MockServer::start().await;
        let mut foreign = run_json(same_repo_pr(42), "o/r");
        foreign["html_url"] = json!("https://evil.example/o/r/actions/runs/1");
        mount_runs(&server, runs_of(foreign)).await;
        let (_dir, db) = db_with(&[("1", &title(), UPDATED_AT)]);

        run(&server, &db).await;

        assert_eq!(column(&db, "1", "ci_pr_number").as_deref(), Some("42"));
        assert_eq!(column(&db, "1", "ci_run_match"), None);
    }

    #[tokio::test]
    async fn should_link_a_fork_pull_request_through_the_head_search() {
        let server = MockServer::start().await;
        mount_runs(&server, runs_of(run_json(json!([]), "forker/r"))).await;
        Mock::given(method("GET"))
            .and(path("/repos/o/r/pulls"))
            .and(query_param("head", format!("forker:{BRANCH}")))
            .and(query_param("state", "open"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([{"number": 77}])))
            .mount(&server)
            .await;
        let (_dir, db) = db_with(&[("1", &title(), UPDATED_AT)]);

        let result = run(&server, &db).await;

        assert!(result.error.is_none());
        assert_eq!(column(&db, "1", "ci_pr_number").as_deref(), Some("77"));
        assert_eq!(server.received_requests().await.unwrap().len(), 2);
    }

    #[tokio::test]
    async fn should_leave_the_thread_queued_when_offline() {
        let client = mock_client("http://127.0.0.1:1");
        let (_dir, db) = db_with(&[("1", &title(), UPDATED_AT)]);

        let result = run_links(
            &client,
            &SecretString::from(TOKEN),
            &db,
            &AtomicBool::new(false),
            Instant::now() + std::time::Duration::from_secs(60),
        )
        .await;

        assert!(matches!(
            result.error,
            Some(CheckError::Request(RequestError::Offline))
        ));
        assert_eq!(column(&db, "1", "ci_pr_checked_for"), None);
    }

    #[tokio::test]
    async fn should_send_nothing_for_a_thread_already_looked_up_at_its_updated_at() {
        let server = MockServer::start().await;
        let (_dir, db) = db_with(&[("1", &title(), UPDATED_AT)]);
        lock_db(&db)
            .as_ref()
            .unwrap()
            .execute(
                "UPDATE thread SET ci_pr_checked_for = updated_at WHERE id = '1'",
                [],
            )
            .unwrap();

        let result = run(&server, &db).await;

        assert!(result.error.is_none());
        assert!(server.received_requests().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn should_mark_the_thread_looked_up_with_no_link_on_not_found() {
        let server = MockServer::start().await;
        mount_runs(&server, ResponseTemplate::new(404)).await;
        let (_dir, db) = db_with(&[("1", &title(), UPDATED_AT)]);

        let result = run(&server, &db).await;

        assert!(result.error.is_none());
        assert_eq!(column(&db, "1", "ci_pr_number"), None);
        assert_eq!(column(&db, "1", "ci_run_match"), None);
        assert_eq!(
            column(&db, "1", "ci_pr_checked_for").as_deref(),
            Some(UPDATED_AT)
        );
    }

    #[tokio::test]
    async fn should_mark_only_the_thread_whose_branch_gets_a_client_error_and_go_on() {
        for status in [410, 422, 451] {
            let server = MockServer::start().await;
            Mock::given(method("GET"))
                .and(path("/repos/o/r/actions/runs"))
                .and(query_param("branch", "bad-branch"))
                .respond_with(ResponseTemplate::new(status))
                .mount(&server)
                .await;
            mount_runs(&server, runs_of(run_json(same_repo_pr(42), "o/r"))).await;
            let bad_title = "Notification test workflow run failed for bad-branch branch";
            let (_dir, db) = db_with(&[
                ("bad", bad_title, "2026-11-16T07:00:00Z"),
                ("good", &title(), UPDATED_AT),
            ]);

            let result = run(&server, &db).await;

            assert!(result.error.is_none(), "{status}");
            assert_eq!(column(&db, "bad", "ci_pr_number"), None, "{status}");
            assert_eq!(
                column(&db, "bad", "ci_pr_checked_for").as_deref(),
                Some("2026-11-16T07:00:00Z"),
                "{status}"
            );
            assert_eq!(
                column(&db, "good", "ci_pr_number").as_deref(),
                Some("42"),
                "{status}"
            );
        }
    }

    #[tokio::test]
    async fn should_look_up_ten_of_eleven_queued_threads_in_one_run() {
        let server = MockServer::start().await;
        mount_runs(&server, runs_of(run_json(same_repo_pr(5), "o/r"))).await;
        let rows: Vec<(String, String)> = (1..=11)
            .map(|n| (format!("t{n:02}"), format!("2026-11-16T06:{n:02}:00Z")))
            .collect();
        let rows: Vec<(&str, String, &str)> = rows
            .iter()
            .map(|(id, at)| (id.as_str(), title(), at.as_str()))
            .collect();
        let (_dir, db) = db_with(
            &rows
                .iter()
                .map(|(id, title, at)| (*id, title.as_str(), *at))
                .collect::<Vec<_>>(),
        );

        let result = run(&server, &db).await;

        assert!(result.error.is_none());
        assert_eq!(server.received_requests().await.unwrap().len(), 10);
        // The newest ten are looked up; the oldest waits for the next run.
        assert_eq!(column(&db, "t01", "ci_pr_checked_for"), None);
        assert!(column(&db, "t02", "ci_pr_checked_for").is_some());
        assert!(column(&db, "t11", "ci_pr_checked_for").is_some());
    }

    #[tokio::test]
    async fn should_not_let_unreadable_titles_use_up_the_cap() {
        let server = MockServer::start().await;
        mount_runs(&server, runs_of(run_json(same_repo_pr(5), "o/r"))).await;
        let mut rows: Vec<(String, String, String)> = (1..=10)
            .map(|n| {
                (
                    format!("bad{n:02}"),
                    "Not a CI title".to_owned(),
                    format!("2026-11-17T06:{n:02}:00Z"),
                )
            })
            .collect();
        rows.push((
            "good".to_owned(),
            title(),
            "2026-11-16T06:00:00Z".to_owned(),
        ));
        let (_dir, db) = db_with(
            &rows
                .iter()
                .map(|(id, title, at)| (id.as_str(), title.as_str(), at.as_str()))
                .collect::<Vec<_>>(),
        );

        run(&server, &db).await;

        assert_eq!(column(&db, "good", "ci_pr_number").as_deref(), Some("5"));
    }
}
