use std::collections::HashMap;
use std::collections::hash_map::Entry;
use std::sync::atomic::AtomicBool;

use jiff::Timestamp;
use secrecy::SecretString;
use tokio::time::Instant;

use super::activity_check::{CheckError, MIN_BUDGET, STATE_CHUNK, record_run_failure, with_db};
use crate::conversation::ci_run::{
    RawRun, RawRunsResponse, RunCommit, is_from_viewer_pr, resolve_match, run_commit,
    runs_request_path,
};
use crate::db::account;
use crate::db::threads::{self, CiLinkThread};
use crate::diagnostics::event::Api;
use crate::diagnostics::event::CheckKind;
use crate::github::api_path::ApiPath;
use crate::github::graphql::{BranchPullRequest, BranchPullRequests, BranchRef, LinkedPullRequest};
use crate::github::limits::RequestError;
use crate::github::{GitHubClient, record_failure};
use crate::state::ClosableDb;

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

/// Errors tied to one thread's branch: not found, forbidden, an unreadable body, a client error
/// GitHub answers for that branch alone (such as 410, 422, or 451), or a GraphQL error that a
/// second try cannot get past. 401, 403, and 404 never reach `Http`: they map to `Unauthorized`,
/// `Forbidden`, and `NotFound`. A server error ends the run and the thread is retried on the next
/// tick.
fn is_branch_scoped(error: &RequestError) -> bool {
    match error {
        RequestError::NotFound | RequestError::Forbidden(_) => true,
        RequestError::GraphQl { .. } => !error.is_transient(),
        RequestError::Http { status, .. } => *status == 200 || (400..500).contains(status),
        _ => false,
    }
}

/// The pull request the runs of `commit` belong to, asked of GitHub by the commit. `None` when it
/// names none or refuses the question for this commit, so the thread shows as a workflow run.
async fn fetch_pull_request(
    client: &GitHubClient,
    token: &SecretString,
    branch: BranchRef<'_>,
    commit: &RunCommit<'_>,
    with_branch: &[BranchPullRequest],
) -> Result<Option<LinkedPullRequest>, RequestError> {
    let found = client
        .commit_pull_request(
            token,
            branch,
            commit.sha,
            commit.from_pull_request,
            with_branch,
        )
        .await;
    match found {
        Err(error) if is_branch_scoped(&error) => Ok(None),
        found => found,
    }
}

/// The pull request that the batch answer alone, or with a stored thread, settles for `commit`.
/// `None` when only GitHub's answer about the commit can tell.
fn settled_pull_request(
    db: &ClosableDb,
    stopped: &AtomicBool,
    branch: BranchRef<'_>,
    commit: &RunCommit<'_>,
    found: &BranchPullRequests,
) -> Result<Option<Option<LinkedPullRequest>>, CheckError> {
    let named = with_db(db, stopped, |conn| {
        threads::ci_pull_request_numbers(conn, branch.owner, branch.name, branch.branch, commit.sha)
    })?;
    let stored = found
        .pull_requests
        .iter()
        .find(|found| named.contains(&found.pull_request.number));
    if let Some(stored) = stored {
        return Ok(Some(Some(stored.pull_request.clone())));
    }
    let fitting: Vec<&BranchPullRequest> = found
        .pull_requests
        .iter()
        .filter(|found| found.fits(branch.branch, commit.from_pull_request))
        .collect();
    if fitting.is_empty() && !found.full_page {
        return Ok(Some(None));
    }
    let mut with_head = fitting.iter().filter(|found| found.has_head(commit.sha));
    Ok(match (with_head.next(), with_head.next()) {
        (Some(only), None) => Some(Some(only.pull_request.clone())),
        _ => None,
    })
}

fn branch_of(thread: &CiLinkThread) -> BranchRef<'_> {
    BranchRef {
        owner: &thread.repo_owner,
        name: &thread.repo_name,
        branch: &thread.title.branch,
    }
}

fn budget_is_low(client: &GitHubClient) -> bool {
    client
        .graphql_remaining()
        .is_some_and(|remaining| remaining < MIN_BUDGET)
}

/// Stores that the branches of `threads` have no pull request, in one transaction. Returns whether
/// any of them may list differently.
fn store_without_pull_request(
    db: &ClosableDb,
    stopped: &AtomicBool,
    threads: &[&CiLinkThread],
) -> Result<bool, CheckError> {
    with_db(db, stopped, |conn| {
        let tx = conn.transaction()?;
        let mut changed = false;
        for thread in threads {
            changed |= threads::store_ci_link(
                &tx,
                &thread.id,
                thread.title.outcome,
                None,
                false,
                None,
                &thread.updated_at,
            )?;
        }
        tx.commit()?;
        Ok(changed)
    })
}

/// Looks up the pull request and workflow run of every CI thread whose `updated_at` was not looked
/// up yet. One request asks which pull requests use the branches of up to `STATE_CHUNK` threads. A
/// thread whose branch has none is done with that answer. Each other thread needs its branch's runs,
/// and asks GitHub about the run's commit only when the runs, the answer, and the stored threads
/// don't settle its pull request. Threads on the same branch share one runs request, and those on
/// the same commit of it share one commit lookup.
///
/// The run ends early when the app is stopping, the GraphQL budget is below `MIN_BUDGET`, or
/// `deadline` has passed. The deadline does not hold back the first batch, or the first thread of a
/// batch that needs more than its answer, so a run that starts late still finishes some. `Offline`,
/// `RateLimited`, `Unauthorized`, and a server error end the run and leave the unanswered threads
/// queued; a failure tied to one branch (not found, forbidden, an unreadable body, a 4xx, a refused
/// path) marks its threads looked up with no match. When the batch answer fails for one branch in a
/// way a second try can get past, only that branch's threads stay queued, the run goes on, and it
/// returns that error at its end. `changed` is set when a thread may list differently, even when
/// the run ends in an error.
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
            Some(_) => threads::ci_link_queue(conn)?,
            None => Vec::new(),
        };
        Ok((login, queue))
    })?;
    let Some(login) = login else {
        return Ok(());
    };
    let mut runs_by_path: HashMap<ApiPath, Option<Vec<RawRun>>> = HashMap::new();
    let mut by_commit: HashMap<(BranchRef<'_>, String), Option<LinkedPullRequest>> = HashMap::new();
    // A failure of one branch of a batch that a second try can get past. Its threads stay queued.
    let mut unanswered = None;
    for (number, chunk) in queue.chunks(STATE_CHUNK).enumerate() {
        if budget_is_low(client) || (number > 0 && Instant::now() >= deadline) {
            break;
        }
        let mut branches: Vec<BranchRef<'_>> = Vec::new();
        let mut aliases: HashMap<BranchRef<'_>, usize> = HashMap::new();
        for thread in chunk {
            aliases.entry(branch_of(thread)).or_insert_with_key(|key| {
                branches.push(*key);
                branches.len() - 1
            });
        }
        let answers: Vec<Result<BranchPullRequests, RequestError>> = client
            .branch_pull_requests_batch(token, &branches)
            .await
            .map_err(CheckError::Request)?
            .into_iter()
            .map(|answer| match answer {
                Err(error) if is_branch_scoped(&error) => Ok(BranchPullRequests::default()),
                answer => answer,
            })
            .collect();

        let mut none_on_branch = Vec::new();
        let mut waiting = Vec::new();
        for thread in chunk {
            match &answers[aliases[&branch_of(thread)]] {
                Ok(found) if found.pull_requests.is_empty() && !found.full_page => {
                    none_on_branch.push(thread);
                }
                Ok(found) => waiting.push((thread, found)),
                Err(error) => unanswered = Some(error.clone()),
            }
        }
        *changed |= store_without_pull_request(db, stopped, &none_on_branch)?;

        for (index, (thread, found)) in waiting.into_iter().enumerate() {
            if budget_is_low(client) || (index > 0 && Instant::now() >= deadline) {
                break;
            }
            let branch = branch_of(thread);
            let path = runs_request_path(branch.owner, branch.name, branch.branch);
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
            // An unreadable `updated_at` or run link leaves no match, so opening the thread reads
            // the runs itself.
            let read = runs.zip(thread.updated_at.parse::<Timestamp>().ok());
            let ci_match = read.and_then(|(runs, notified_at)| {
                resolve_match(&thread.title, &login, notified_at, runs).ok()
            });
            let commit = read.and_then(|(runs, notified_at)| {
                run_commit(&thread.title, &login, notified_at, runs)
            });
            let pull_request = match &commit {
                None => None,
                Some(commit) => match settled_pull_request(db, stopped, branch, commit, found)? {
                    Some(settled) => settled,
                    None => match by_commit.entry((branch, commit.sha.to_owned())) {
                        Entry::Occupied(entry) => entry.get().clone(),
                        Entry::Vacant(entry) => {
                            let asked = fetch_pull_request(
                                client,
                                token,
                                branch,
                                commit,
                                &found.pull_requests,
                            )
                            .await
                            .map_err(CheckError::Request)?;
                            entry.insert(asked).clone()
                        }
                    },
                },
            };
            let from_viewer_pr = match &pull_request {
                Some(pull_request) => pull_request.facts.is_author,
                None => read.is_some_and(|(runs, notified_at)| {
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
                    pull_request.as_ref(),
                    &thread.updated_at,
                )
            })?;
        }
    }
    match unanswered {
        Some(error) => Err(CheckError::Request(error)),
        None => Ok(()),
    }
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

    fn pull_request_json(number: i64, branch: &str, head: &str, is_fork: bool) -> Value {
        json!({
            "number": number, "title": "Fix login", "isCrossRepository": is_fork,
            "headRefName": branch, "headRefOid": head, "viewerDidAuthor": true, "author": null,
            "authorAssociation": "MEMBER", "state": "OPEN", "isDraft": false,
            "baseRepository": {"viewerPermission": "WRITE"},
        })
    }

    /// Answers the batch, giving each branch asked about the pull requests `of` returns for it.
    async fn mount_batch(
        server: &MockServer,
        remaining: i64,
        of: impl Fn(&str) -> Vec<Value> + Send + Sync + 'static,
    ) {
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(
                json!({"operationName": "BranchPullRequestsBatch"}),
            ))
            .respond_with(move |request: &wiremock::Request| {
                let body: Value = serde_json::from_slice(&request.body).unwrap();
                let mut data = serde_json::Map::new();
                data.insert(
                    "rateLimit".to_owned(),
                    json!({"cost": 1, "remaining": remaining}),
                );
                for index in 0.. {
                    let Some(branch) = body["variables"][format!("b{index}")].as_str() else {
                        break;
                    };
                    data.insert(
                        format!("t{index}"),
                        json!({"pullRequests": {"nodes": of(branch)}}),
                    );
                }
                ResponseTemplate::new(200).set_body_json(json!({"data": data}))
            })
            .mount(server)
            .await;
    }

    /// A fork's pull request on each branch, with newer commits than any run. A push run can't
    /// belong to it, so only the runs are read.
    async fn mount_fork_only(server: &MockServer) {
        mount_batch(server, 5000, |branch| {
            vec![pull_request_json(99, branch, "newer", true)]
        })
        .await;
    }

    async fn mount_commit(server: &MockServer, nodes: Vec<Value>) {
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(
                json!({"operationName": "CommitPullRequests"}),
            ))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "data": {"repository": {"object": {"associatedPullRequests": {"nodes": nodes}}}},
            })))
            .mount(server)
            .await;
    }

    /// How many batch, runs, and commit requests the server received.
    async fn sent(server: &MockServer) -> (usize, usize, usize) {
        let requests = server.received_requests().await.unwrap();
        let operations: Vec<String> = requests
            .iter()
            .map(|request| {
                if request.url.path() != "/graphql" {
                    return "Runs".to_owned();
                }
                let body: Value = serde_json::from_slice(&request.body).unwrap();
                body["operationName"].as_str().unwrap().to_owned()
            })
            .collect();
        let count = |name: &str| {
            operations
                .iter()
                .filter(|operation| *operation == name)
                .count()
        };
        (
            count("BranchPullRequestsBatch"),
            count("Runs"),
            count("CommitPullRequests"),
        )
    }

    async fn run_until(
        server: &MockServer,
        db: &ClosableDb,
        deadline: Instant,
    ) -> Result<(), CheckError> {
        run_links(
            &mock_client(&server.uri()),
            &SecretString::from(TOKEN),
            db,
            &AtomicBool::new(false),
            deadline,
            &mut false,
        )
        .await
    }

    async fn run(server: &MockServer, db: &ClosableDb) -> Result<(), CheckError> {
        run_until(
            server,
            db,
            Instant::now() + std::time::Duration::from_secs(60),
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
            mount_fork_only(&server).await;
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
            mount_fork_only(&server).await;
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
            mount_batch(&server, 5000, move |branch| {
                let mut pull_request = pull_request_json(7, branch, "abc", false);
                pull_request["viewerDidAuthor"] = json!(is_author);
                vec![pull_request]
            })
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
        for branch in ["one", "two"] {
            let mut run = run_json();
            run["head_branch"] = json!(branch);
            Mock::given(method("GET"))
                .and(path("/repos/o/r/actions/runs"))
                .and(query_param("branch", branch))
                .respond_with(runs_of(run))
                .mount(&server)
                .await;
        }
        mount_batch(&server, 5000, |branch| {
            let number = if branch == "one" { 1 } else { 2 };
            vec![pull_request_json(number, branch, "newer", false)]
        })
        .await;
        mount_commit(
            &server,
            vec![
                pull_request_json(1, "one", "newer", false),
                pull_request_json(2, "two", "newer", false),
            ],
        )
        .await;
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
        mount_fork_only(&server).await;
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
        mount_batch(&server, 5000, |branch| {
            vec![pull_request_json(7, branch, "newer", false)]
        })
        .await;
        mount_commit(&server, Vec::new()).await;
        let lint_title = format!("Lint workflow run failed for {BRANCH} branch");
        let (_dir, db) = db_with(&[
            ("test", &title(), UPDATED_AT),
            ("lint", &lint_title, UPDATED_AT),
        ]);

        let result = run(&server, &db).await;

        assert!(result.is_ok());
        // One batch, the branch's runs, and the pull request of the commit both runs share.
        assert_eq!(sent(&server).await, (1, 1, 1));
        assert_eq!(column(&db, "test", "ci_run_id").as_deref(), Some("1"));
        assert_eq!(column(&db, "lint", "ci_run_id").as_deref(), Some("2"));
    }

    #[tokio::test]
    async fn should_send_one_request_for_threads_on_a_branch_that_is_not_found() {
        let server = MockServer::start().await;
        mount_runs(&server, ResponseTemplate::new(404)).await;
        mount_fork_only(&server).await;
        let (_dir, db) = db_with(&[("1", &title(), UPDATED_AT), ("2", &title(), UPDATED_AT)]);

        let result = run(&server, &db).await;

        assert!(result.is_ok());
        assert_eq!(sent(&server).await, (1, 1, 0));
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
        mount_fork_only(&server).await;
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
            mount_fork_only(&server).await;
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

    async fn mount_runs_of_every_branch(server: &MockServer, event: &'static str) {
        Mock::given(method("GET"))
            .and(path("/repos/o/r/actions/runs"))
            .respond_with(move |request: &wiremock::Request| {
                let (_, branch) = request
                    .url
                    .query_pairs()
                    .find(|(name, _)| name == "branch")
                    .unwrap();
                let mut run = run_json();
                run["head_branch"] = json!(branch);
                run["event"] = json!(event);
                runs_of(run)
            })
            .mount(server)
            .await;
    }

    /// Stores a thread as already looked up, naming pull request 7 for commit `abc`.
    fn insert_linked_thread(db: &ClosableDb, title: &str) {
        let guard = lock_db(db);
        let conn = guard.as_ref().unwrap();
        insert_thread(conn, "stored", title, UPDATED_AT);
        conn.execute(
            "UPDATE thread SET ci_pr_number = 7, ci_run_head_sha = 'abc',
                ci_pr_checked_for = updated_at
             WHERE id = 'stored'",
            [],
        )
        .unwrap();
    }

    #[tokio::test]
    async fn should_send_no_more_requests_than_it_takes_to_settle_the_pull_request() {
        struct Case {
            name: &'static str,
            on_branch: Vec<Value>,
            of_commit: Vec<Value>,
            event: &'static str,
            /// The title of a stored thread that names pull request 7 for the run's commit.
            stored: Option<String>,
            /// The batch, runs, and commit requests sent.
            requests: (usize, usize, usize),
            number: Option<&'static str>,
        }
        let pull_request = |number, head, is_fork| pull_request_json(number, BRANCH, head, is_fork);
        let full_page: Vec<Value> = (30..40).map(|n| pull_request(n, "newer", true)).collect();
        let case = |name, on_branch, requests, number| Case {
            name,
            on_branch,
            of_commit: Vec::new(),
            event: "push",
            stored: None,
            requests,
            number,
        };
        let cases = [
            case("no pull request on the branch", vec![], (1, 0, 0), None),
            case(
                "the run's commit is the newest",
                vec![pull_request(7, "abc", false)],
                (1, 1, 0),
                Some("7"),
            ),
            Case {
                stored: Some(title()),
                ..case(
                    "a stored thread names the commit's pull request",
                    vec![pull_request(7, "newer", false)],
                    (1, 1, 0),
                    Some("7"),
                )
            },
            Case {
                stored: Some(title_on("other")),
                of_commit: vec![pull_request(7, "newer", false)],
                ..case(
                    "a stored thread of another branch doesn't count",
                    vec![pull_request(7, "newer", false)],
                    (1, 1, 1),
                    Some("7"),
                )
            },
            Case {
                of_commit: vec![pull_request(7, "newer", false)],
                ..case(
                    "newer commits since the run",
                    vec![pull_request(7, "newer", false)],
                    (1, 1, 1),
                    Some("7"),
                )
            },
            case(
                "a fork's, without a run a pull request started",
                vec![pull_request(7, "abc", true)],
                (1, 1, 0),
                None,
            ),
            Case {
                event: "pull_request",
                ..case(
                    "a fork's, with a run a pull request started",
                    vec![pull_request(7, "abc", true)],
                    (1, 1, 0),
                    Some("7"),
                )
            },
            Case {
                of_commit: vec![pull_request(20, "newer", false)],
                ..case(
                    "a full page without a match",
                    full_page,
                    (1, 1, 1),
                    Some("20"),
                )
            },
        ];
        for case in cases {
            let name = case.name;
            let server = MockServer::start().await;
            let on_branch = case.on_branch;
            mount_batch(&server, 5000, move |_| on_branch.clone()).await;
            mount_commit(&server, case.of_commit).await;
            mount_runs_of_every_branch(&server, case.event).await;
            let (_dir, db) = db_with(&[("1", &title(), UPDATED_AT)]);
            if let Some(stored) = case.stored {
                insert_linked_thread(&db, &stored);
            }

            run(&server, &db).await.unwrap();

            assert_eq!(sent(&server).await, case.requests, "{name}");
            assert_eq!(
                column(&db, "1", "ci_pr_number").as_deref(),
                case.number,
                "{name}"
            );
            assert_eq!(
                column(&db, "1", "ci_pr_checked_for").as_deref(),
                Some(UPDATED_AT),
                "{name}"
            );
            // Without the runs, nothing is known about the run.
            assert_eq!(
                column(&db, "1", "ci_run_match").as_deref(),
                (case.requests.1 == 1).then_some("one"),
                "{name}"
            );
        }
    }

    #[tokio::test]
    async fn should_ask_about_every_branch_in_one_batch_and_go_on_past_an_unreadable_repository() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "data": {
                    "t0": null,
                    "t1": {"pullRequests": {"nodes": [pull_request_json(1, "one", "abc", false)]}},
                    "t2": {"pullRequests": {"nodes": [pull_request_json(2, "two", "abc", false)]}},
                },
                "errors": [{"type": "FORBIDDEN", "message": "No access", "path": ["t0"]}],
            })))
            .mount(&server)
            .await;
        mount_runs_of_every_branch(&server, "push").await;
        let (_dir, db) = db_with(&[
            ("hidden", &title(), "2026-11-16T07:00:00Z"),
            ("one", &title_on("one"), UPDATED_AT),
            ("two", &title_on("two"), "2026-11-16T05:59:59Z"),
        ]);
        lock_db(&db)
            .as_ref()
            .unwrap()
            .execute("UPDATE thread SET repo_name = 'p' WHERE id = 'hidden'", [])
            .unwrap();

        run(&server, &db).await.unwrap();

        assert_eq!(sent(&server).await, (1, 2, 0));
        assert_eq!(
            column(&db, "hidden", "ci_pr_checked_for").as_deref(),
            Some("2026-11-16T07:00:00Z")
        );
        assert_eq!(column(&db, "hidden", "ci_pr_number"), None);
        assert_eq!(column(&db, "one", "ci_pr_number").as_deref(), Some("1"));
        assert_eq!(column(&db, "two", "ci_pr_number").as_deref(), Some("2"));
    }

    #[tokio::test]
    async fn should_leave_a_branch_queued_when_github_fails_to_answer_for_it() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "data": {"t0": null, "t1": {"pullRequests": {"nodes": []}}},
                "errors": [{"message": "Something went wrong", "path": ["t0"]}],
            })))
            .mount(&server)
            .await;
        let (_dir, db) = db_with(&[
            ("failed", &title_on("one"), "2026-11-16T07:00:00Z"),
            ("answered", &title_on("two"), UPDATED_AT),
        ]);

        let result = run(&server, &db).await;

        assert!(matches!(
            result,
            Err(CheckError::Request(RequestError::GraphQl { .. }))
        ));
        assert_eq!(column(&db, "failed", "ci_pr_checked_for"), None);
        assert_eq!(
            column(&db, "answered", "ci_pr_checked_for").as_deref(),
            Some(UPDATED_AT)
        );
    }

    #[tokio::test]
    async fn should_store_the_batch_answers_when_the_run_is_out_of_time_or_budget() {
        // Each case: the time left, the budget the batch reports, and the threads looked up.
        let cases: [(&str, bool, i64, &[&str]); 2] = [
            ("deadline passed", true, 5000, &["first", "none"]),
            ("budget low", false, MIN_BUDGET - 1, &["none"]),
        ];
        for (name, is_late, remaining, looked_up) in cases {
            let server = MockServer::start().await;
            mount_batch(&server, remaining, |branch| match branch {
                "none" => Vec::new(),
                branch => vec![pull_request_json(7, branch, "abc", false)],
            })
            .await;
            mount_runs_of_every_branch(&server, "push").await;
            let (_dir, db) = db_with(&[
                ("first", &title_on("one"), "2026-11-16T06:00:00Z"),
                ("second", &title_on("two"), "2026-11-16T05:59:59Z"),
                ("none", &title_on("none"), "2026-11-16T05:59:58Z"),
            ]);
            let deadline = deadline_of(is_late);

            run_until(&server, &db, deadline).await.unwrap();

            for id in ["first", "second", "none"] {
                assert_eq!(
                    column(&db, id, "ci_pr_checked_for").is_some(),
                    looked_up.contains(&id),
                    "{name}: {id}"
                );
            }
            let runs = looked_up.len() - 1;
            assert_eq!(sent(&server).await, (1, runs, 0), "{name}");
        }
    }

    /// Already passed when `is_late`, and otherwise a minute away.
    fn deadline_of(is_late: bool) -> Instant {
        let left = if is_late { 0 } else { 60 };
        Instant::now() + std::time::Duration::from_secs(left)
    }

    #[tokio::test]
    async fn should_send_the_next_batch_only_with_time_and_budget_left() {
        // Each case: whether the deadline passed, the budget the batch reports, the batches sent,
        // and the threads looked up.
        let cases = [
            ("time and budget left", false, 5000, 2, 101),
            ("deadline passed", true, 5000, 1, 100),
            ("budget low", false, MIN_BUDGET - 1, 1, 100),
        ];
        for (name, is_late, remaining, batches, looked_up) in cases {
            let server = MockServer::start().await;
            mount_batch(&server, remaining, |_| Vec::new()).await;
            let (_dir, db) = db_with(&[]);
            for n in 0..=STATE_CHUNK {
                insert_thread(
                    lock_db(&db).as_ref().unwrap(),
                    &n.to_string(),
                    &title_on(&format!("branch-{n}")),
                    UPDATED_AT,
                );
            }

            run_until(&server, &db, deadline_of(is_late)).await.unwrap();

            assert_eq!(sent(&server).await, (batches, 0, 0), "{name}");
            let stored: i64 = lock_db(&db)
                .as_ref()
                .unwrap()
                .query_row(
                    "SELECT COUNT(*) FROM thread WHERE ci_pr_checked_for IS NOT NULL",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(stored, looked_up, "{name}");
        }
    }
}
