use std::collections::HashMap;
use std::collections::hash_map::Entry;
use std::sync::atomic::AtomicBool;

use jiff::Timestamp;
use secrecy::SecretString;
use tokio::time::Instant;

use super::activity_check::{CheckError, record_run_failure, with_db};
use crate::conversation::ci_run::{
    RawRun, RawRunsResponse, RunCommit, is_from_viewer_pr, resolve_match, run_commit,
    runs_request_path,
};
use crate::db::account;
use crate::db::threads::{self, CiLinkThread};
use crate::diagnostics::event::Api;
use crate::diagnostics::event::CheckKind;
use crate::github::api_path::ApiPath;
use crate::github::graphql::LinkedPullRequest;
use crate::github::limits::RequestError;
use crate::github::{GitHubClient, record_failure};
use crate::state::ClosableDb;

/// The most CI threads one run looks up, so a first sync with many CI threads spreads over a few
/// ticks.
pub const LINK_LIMIT: usize = 10;

/// The completed runs on one branch. `None` when the request failed for that branch alone, so
/// opening one of its threads reads the runs itself.
async fn fetch_runs(
    client: &GitHubClient,
    token: &SecretString,
    path: &ApiPath,
) -> Result<Option<Vec<RawRun>>, RequestError> {
    let response = client.rest_get("CiRuns", path, token, None).await;
    match response.and_then(|response| response.json::<RawRunsResponse>()) {
        Ok(body) => Ok(Some(body.workflow_runs)),
        Err(error) if is_branch_scoped(&error) => Ok(None),
        Err(error) => Err(error),
    }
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

/// The pull request the runs of `commit` belong to, or `None` when GitHub names none or refuses the
/// question for this commit, so the thread shows as a workflow run.
async fn fetch_pull_request(
    client: &GitHubClient,
    token: &SecretString,
    thread: &CiLinkThread,
    commit: &RunCommit<'_>,
) -> Result<Option<LinkedPullRequest>, RequestError> {
    let found = client
        .commit_pull_request(
            token,
            &thread.repo_owner,
            &thread.repo_name,
            &thread.title.branch,
            commit.sha,
            commit.from_pull_request,
        )
        .await;
    match found {
        Err(error @ RequestError::GraphQl { .. }) if !error.is_transient() => Ok(None),
        Err(error) if is_branch_scoped(&error) => Ok(None),
        found => found,
    }
}

/// Looks up the workflow run of up to `LINK_LIMIT` CI threads whose `updated_at` was not looked up
/// yet, and the pull request the run belongs to, one thread at a time. Threads on the same branch
/// share one runs request, and those on the same commit of it share one pull request lookup. The
/// run ends early when the app is stopping or `deadline` has passed (not checked before the first request). `Offline`,
/// `RateLimited`, and `Unauthorized` end the run and leave the thread queued; a failure tied to one
/// branch (not found, forbidden, an unreadable body, a 4xx, a refused path) marks its threads
/// looked up with no match. `changed` is set when a thread may list differently, even when the
/// run ends in an error.
pub async fn run_links(
    client: &GitHubClient,
    token: &SecretString,
    db: &ClosableDb,
    stopped: &AtomicBool,
    deadline: Instant,
    changed: &mut bool,
) -> Result<(), CheckError> {
    let result = link_threads(client, token, db, stopped, deadline, changed).await;
    record_run_failure(CheckKind::CiRun, result.as_ref().err());
    result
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
    let mut runs_by_path: HashMap<ApiPath, Option<Vec<RawRun>>> = HashMap::new();
    let mut pull_requests: HashMap<(&str, &str, &str, String), Option<LinkedPullRequest>> =
        HashMap::new();
    for (index, thread) in queue.iter().enumerate() {
        if index > 0 && Instant::now() >= deadline {
            return Ok(());
        }
        let path = runs_request_path(&thread.repo_owner, &thread.repo_name, &thread.title.branch);
        let runs = match path {
            Ok(path) => match runs_by_path.entry(path) {
                Entry::Occupied(entry) => entry.into_mut().as_ref(),
                Entry::Vacant(entry) => {
                    let runs = fetch_runs(client, token, entry.key())
                        .await
                        .map_err(CheckError::Request)?;
                    entry.insert(runs).as_ref()
                }
            },
            // Ending the run would leave this thread queued ahead of the others on every sync.
            Err(error) => {
                record_failure(Api::Rest, "CiRuns", &error, None);
                None
            }
        };
        // An unreadable `updated_at` or run link leaves no match, so opening the thread reads the
        // runs itself.
        let found = runs.zip(thread.updated_at.parse::<Timestamp>().ok());
        let ci_match = found.and_then(|(runs, notified_at)| {
            resolve_match(&thread.title, &login, notified_at, runs).ok()
        });
        let commit = found
            .and_then(|(runs, notified_at)| run_commit(&thread.title, &login, notified_at, runs));
        let pull_request = match &commit {
            None => None,
            Some(commit) => {
                let key = (
                    thread.repo_owner.as_str(),
                    thread.repo_name.as_str(),
                    thread.title.branch.as_str(),
                    commit.sha.to_owned(),
                );
                match pull_requests.entry(key) {
                    Entry::Occupied(entry) => entry.into_mut().as_ref(),
                    Entry::Vacant(entry) => {
                        let pull_request = fetch_pull_request(client, token, thread, commit)
                            .await
                            .map_err(CheckError::Request)?;
                        entry.insert(pull_request).as_ref()
                    }
                }
            }
        };
        let from_viewer_pr = match pull_request {
            Some(pull_request) => pull_request.facts.is_author,
            None => found.is_some_and(|(runs, notified_at)| {
                is_from_viewer_pr(&thread.title, &login, notified_at, runs)
            }),
        };
        *changed |= with_db(db, stopped, |conn| {
            threads::store_ci_link(
                conn,
                &thread.id,
                thread.title.outcome,
                ci_match.as_ref(),
                from_viewer_pr,
                pull_request,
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
    use wiremock::matchers::{body_partial_json, method, path, query_param};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    use super::*;
    use crate::db::test_support::temp_db;
    use crate::dto::Account;
    use crate::github::test_support::mock_client;
    use crate::state::lock_db;

    const TOKEN: &str = "ghp_mock";
    const BRANCH: &str = "feat/login-form";
    const UPDATED_AT: &str = "2026-11-16T06:00:00Z";

    fn title_on(branch: &str) -> String {
        format!("Notification test workflow run failed for {branch} branch")
    }

    fn title() -> String {
        title_on(BRANCH)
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

    fn run_json() -> Value {
        json!({
            "id": 1, "name": "Notification test", "head_branch": BRANCH, "conclusion": "failure",
            "updated_at": UPDATED_AT, "run_attempt": 1, "run_number": 1,
            "triggering_actor": {"login": "mockuser"},
            "html_url": "https://github.com/o/r/actions/runs/1", "head_sha": "abc",
            "event": "push"
        })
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

    async fn run(server: &MockServer, db: &ClosableDb) -> Result<(), CheckError> {
        run_links(
            &mock_client(&server.uri()),
            &SecretString::from(TOKEN),
            db,
            &AtomicBool::new(false),
            Instant::now() + std::time::Duration::from_secs(60),
            &mut false,
        )
        .await
    }

    #[tokio::test]
    async fn should_store_the_run_match_it_computed_for_the_updated_at() {
        let other_actor = {
            let mut run = run_json();
            run["triggering_actor"] = json!({"login": "someone"});
            run
        };
        let mut second = run_json();
        second["id"] = json!(2);
        let cases: [(Vec<Value>, &str); 3] = [
            (vec![run_json()], "one"),
            (vec![other_actor], "none"),
            (vec![run_json(), second], "many"),
        ];
        for (runs, kind) in cases {
            let server = MockServer::start().await;
            mount_runs(
                &server,
                ResponseTemplate::new(200).set_body_json(json!({"workflow_runs": runs})),
            )
            .await;
            let (_dir, db) = db_with(&[("1", &title(), UPDATED_AT)]);

            run(&server, &db).await.unwrap();

            assert_eq!(
                column(&db, "1", "ci_run_match").as_deref(),
                Some(kind),
                "{kind}"
            );
            assert_eq!(
                column(&db, "1", "ci_pr_checked_for").as_deref(),
                Some(UPDATED_AT),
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
    async fn should_report_a_change_for_a_new_outcome_or_a_move_into_or_out_of_your_prs() {
        let mut pull_request = run_json();
        pull_request["event"] = json!("pull_request");
        let (_dir, db) = db_with(&[("1", &title(), UPDATED_AT)]);
        let steps = [
            ("push run", run_json(), "0", true),
            ("pull request run", pull_request.clone(), "1", true),
            ("same pull request run", pull_request, "1", false),
            ("push run again", run_json(), "0", true),
        ];
        for (name, run, stored, expected) in steps {
            let server = MockServer::start().await;
            mount_runs(&server, runs_of(run)).await;
            lock_db(&db)
                .as_ref()
                .unwrap()
                .execute("UPDATE thread SET ci_pr_checked_for = NULL", [])
                .unwrap();
            let mut changed = false;

            run_links(
                &mock_client(&server.uri()),
                &SecretString::from(TOKEN),
                &db,
                &AtomicBool::new(false),
                Instant::now() + std::time::Duration::from_secs(60),
                &mut changed,
            )
            .await
            .unwrap();

            assert_eq!(
                column(&db, "1", "ci_from_viewer_pr").as_deref(),
                Some(stored),
                "{name}"
            );
            assert_eq!(changed, expected, "{name}");
        }
    }

    #[tokio::test]
    async fn should_put_a_run_in_your_prs_by_the_author_of_its_pull_request() {
        // The user triggered each run: a push run of their own pull request, and a run they started
        // again on someone else's.
        for (event, is_author, stored) in [("push", true, "1"), ("pull_request", false, "0")] {
            let server = MockServer::start().await;
            let mut started = run_json();
            started["event"] = json!(event);
            mount_runs(&server, runs_of(started)).await;
            Mock::given(method("POST"))
                .and(path("/graphql"))
                .and(body_partial_json(
                    json!({"operationName": "CommitPullRequests"}),
                ))
                .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                    "data": {"repository": {
                        "pullRequests": {"nodes": [{
                            "number": 7, "title": "Fix login", "isCrossRepository": false,
                            "headRefName": BRANCH, "headRefOid": "abc",
                            "viewerDidAuthor": is_author, "author": null,
                            "authorAssociation": "MEMBER", "state": "OPEN", "isDraft": false,
                            "baseRepository": {"viewerPermission": "WRITE"},
                        }]},
                        "object": null,
                    }},
                })))
                .mount(&server)
                .await;
            let (_dir, db) = db_with(&[("1", &title(), UPDATED_AT)]);

            run(&server, &db).await.unwrap();

            assert_eq!(column(&db, "1", "ci_pr_number").as_deref(), Some("7"));
            assert_eq!(
                column(&db, "1", "ci_from_viewer_pr").as_deref(),
                Some(stored),
                "{event}"
            );
        }
    }

    #[tokio::test]
    async fn should_find_each_branch_its_own_pull_request_when_both_have_the_same_commit() {
        let server = MockServer::start().await;
        for (branch, number) in [("one", 1), ("two", 2)] {
            let mut run = run_json();
            run["head_branch"] = json!(branch);
            Mock::given(method("GET"))
                .and(path("/repos/o/r/actions/runs"))
                .and(query_param("branch", branch))
                .respond_with(runs_of(run))
                .mount(&server)
                .await;
            Mock::given(method("POST"))
                .and(path("/graphql"))
                .and(body_partial_json(json!({"variables": {"branch": branch}})))
                .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                    "data": {"repository": {
                        "pullRequests": {"nodes": [{
                            "number": number, "title": "Fix login", "isCrossRepository": false,
                            "headRefName": branch, "headRefOid": "abc",
                            "viewerDidAuthor": true, "author": null,
                            "authorAssociation": "MEMBER", "state": "OPEN", "isDraft": false,
                            "baseRepository": {"viewerPermission": "WRITE"},
                        }]},
                        "object": null,
                    }},
                })))
                .mount(&server)
                .await;
        }
        let (_dir, db) = db_with(&[
            ("1", &title_on("one"), UPDATED_AT),
            ("2", &title_on("two"), UPDATED_AT),
        ]);

        run(&server, &db).await.unwrap();

        for id in ["1", "2"] {
            assert_eq!(column(&db, id, "ci_pr_number").as_deref(), Some(id));
        }
    }

    #[tokio::test]
    async fn should_store_no_match_when_the_matched_run_links_off_github() {
        let server = MockServer::start().await;
        let mut foreign = run_json();
        foreign["html_url"] = json!("https://evil.example/o/r/actions/runs/1");
        mount_runs(&server, runs_of(foreign)).await;
        let (_dir, db) = db_with(&[("1", &title(), UPDATED_AT)]);

        run(&server, &db).await.unwrap();

        assert_eq!(column(&db, "1", "ci_run_match"), None);
        assert_eq!(
            column(&db, "1", "ci_pr_checked_for").as_deref(),
            Some(UPDATED_AT)
        );
    }

    #[tokio::test]
    async fn should_share_lookups_for_threads_on_one_branch_and_store_each_its_own_match() {
        let server = MockServer::start().await;
        let mut lint = run_json();
        lint["id"] = json!(2);
        lint["name"] = json!("Lint");
        mount_runs(
            &server,
            ResponseTemplate::new(200).set_body_json(json!({"workflow_runs": [run_json(), lint]})),
        )
        .await;
        let lint_title = format!("Lint workflow run failed for {BRANCH} branch");
        let (_dir, db) = db_with(&[
            ("test", &title(), UPDATED_AT),
            ("lint", &lint_title, UPDATED_AT),
        ]);

        let result = run(&server, &db).await;

        assert!(result.is_ok());
        // The branch's runs, and the pull request of the commit both runs share.
        assert_eq!(server.received_requests().await.unwrap().len(), 2);
        assert_eq!(column(&db, "test", "ci_run_id").as_deref(), Some("1"));
        assert_eq!(column(&db, "lint", "ci_run_id").as_deref(), Some("2"));
    }

    #[tokio::test]
    async fn should_send_one_request_for_threads_on_a_branch_that_is_not_found() {
        let server = MockServer::start().await;
        mount_runs(&server, ResponseTemplate::new(404)).await;
        let (_dir, db) = db_with(&[("1", &title(), UPDATED_AT), ("2", &title(), UPDATED_AT)]);

        let result = run(&server, &db).await;

        assert!(result.is_ok());
        assert_eq!(server.received_requests().await.unwrap().len(), 1);
        for id in ["1", "2"] {
            assert_eq!(column(&db, id, "ci_run_match"), None);
            assert_eq!(
                column(&db, id, "ci_pr_checked_for").as_deref(),
                Some(UPDATED_AT)
            );
        }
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
            &mut false,
        )
        .await;

        assert!(matches!(
            result,
            Err(CheckError::Request(RequestError::Offline(_)))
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

        assert!(result.is_ok());
        assert!(server.received_requests().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn should_mark_the_thread_looked_up_with_no_match_on_not_found() {
        let server = MockServer::start().await;
        mount_runs(&server, ResponseTemplate::new(404)).await;
        let (_dir, db) = db_with(&[("1", &title(), UPDATED_AT)]);

        let result = run(&server, &db).await;

        assert!(result.is_ok());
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
            mount_runs(&server, runs_of(run_json())).await;
            let bad_title = "Notification test workflow run failed for bad-branch branch";
            let (_dir, db) = db_with(&[
                ("bad", bad_title, "2026-11-16T07:00:00Z"),
                ("good", &title(), UPDATED_AT),
            ]);

            let result = run(&server, &db).await;

            assert!(result.is_ok(), "{status}");
            assert_eq!(column(&db, "bad", "ci_run_match"), None, "{status}");
            assert_eq!(
                column(&db, "bad", "ci_pr_checked_for").as_deref(),
                Some("2026-11-16T07:00:00Z"),
                "{status}"
            );
            assert_eq!(
                column(&db, "good", "ci_run_match").as_deref(),
                Some("one"),
                "{status}"
            );
        }
    }

    #[tokio::test]
    async fn should_look_up_ten_of_eleven_queued_threads_in_one_run() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/repos/o/r/actions/runs"))
            .respond_with(runs_of(run_json()))
            .mount(&server)
            .await;
        // A branch each, because threads on one branch share a request.
        let rows: Vec<(String, String, String)> = (1..=11)
            .map(|n| {
                (
                    format!("t{n:02}"),
                    title_on(&format!("branch-{n}")),
                    format!("2026-11-16T06:{n:02}:00Z"),
                )
            })
            .collect();
        let (_dir, db) = db_with(
            &rows
                .iter()
                .map(|(id, title, at)| (id.as_str(), title.as_str(), at.as_str()))
                .collect::<Vec<_>>(),
        );

        let result = run(&server, &db).await;

        assert!(result.is_ok());
        let requests = server.received_requests().await.unwrap();
        let runs_requests = requests
            .iter()
            .filter(|request| request.url.path() == "/repos/o/r/actions/runs");
        assert_eq!(runs_requests.count(), 10);
        // The newest ten are looked up; the oldest waits for the next run.
        assert_eq!(column(&db, "t01", "ci_pr_checked_for"), None);
        assert!(column(&db, "t02", "ci_pr_checked_for").is_some());
        assert!(column(&db, "t11", "ci_pr_checked_for").is_some());
    }

    #[tokio::test]
    async fn should_not_let_unreadable_titles_use_up_the_cap() {
        let server = MockServer::start().await;
        mount_runs(&server, runs_of(run_json())).await;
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

        run(&server, &db).await.unwrap();

        assert_eq!(column(&db, "good", "ci_run_match").as_deref(), Some("one"));
    }
}
