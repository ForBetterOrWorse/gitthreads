use std::collections::HashMap;
use std::collections::hash_map::Entry;
use std::ops::Range;
use std::sync::atomic::AtomicBool;

use jiff::Timestamp;
use secrecy::SecretString;
use tokio::time::Instant;

use super::activity_check::{
    CheckError, CheckFailures, MAX_SINGLE_FAILURES, MIN_BUDGET, STATE_CHUNK, record_run_failure,
    split_size, splits_request, with_db,
};
use super::{auto_done, branch_check};
use crate::conversation::ci_run::{
    RawRun, RawRunsResponse, RunCommit, is_from_viewer_pr, resolve_match, run_commit,
    runs_request_path,
};
use crate::db::account;
use crate::db::threads::{self, CiLinkThread};
use crate::diagnostics::event::Api;
use crate::diagnostics::event::CheckKind;
use crate::dto::SubjectState;
use crate::github::api_path::ApiPath;
use crate::github::graphql::{BranchPullRequest, BranchPullRequests, BranchRef, LinkedPullRequest};
use crate::github::limits::RequestError;
use crate::github::{GitHubClient, record_failure};
use crate::state::ClosableDb;

/// Failed requests in a row that end a run, so an outage costs few requests and gives up on few
/// threads. A request that is sent again in pieces doesn't count.
const MAX_FAILED_REQUESTS: u32 = 3;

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
/// `Forbidden`, and `NotFound`. A server error is not one of these: the thread stays queued.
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

/// What a run did that its caller acts on. It is filled even when the run ends in an error.
#[derive(Debug, Default)]
pub struct LinkReport {
    /// Whether a thread may list differently.
    pub changed: bool,
    /// Whether a merged pull request of the user's has no branch answer.
    pub branch_check_due: bool,
}

/// The state of one run.
struct Linker<'a> {
    client: &'a GitHubClient,
    token: &'a SecretString,
    db: &'a ClosableDb,
    stopped: &'a AtomicBool,
    deadline: Instant,
    failures: &'a mut CheckFailures,
    report: &'a mut LinkReport,
    /// Whether a request was answered or a failure was counted. Until then the deadline holds back
    /// no piece of a split batch, so a run that starts late still gets somewhere.
    progressed: bool,
    failed_in_a_row: u32,
    /// The latest failure that left a thread unanswered. The run returns it at its end.
    unanswered: Option<RequestError>,
}

/// What a batch request answered for each branch. `None` for a branch the run ended before
/// answering.
type BranchAnswers = Vec<Option<Result<BranchPullRequests, RequestError>>>;

impl Linker<'_> {
    fn answered(&mut self) {
        self.progressed = true;
        self.failed_in_a_row = 0;
    }

    fn failed(&mut self) {
        self.progressed = true;
        self.failed_in_a_row += 1;
    }

    fn gave_up_on_the_run(&self) -> bool {
        self.failed_in_a_row >= MAX_FAILED_REQUESTS
    }

    /// Counts what a request about one branch or commit got. `Err` when the failure ends the run.
    fn note<T>(&mut self, response: &Result<T, RequestError>) -> Result<(), CheckError> {
        match response {
            Ok(_) => self.answered(),
            Err(error) if splits_request(error) => self.failed(),
            Err(error) => return Err(CheckError::Request(error.clone())),
        }
        Ok(())
    }

    /// Records that a request about the branch or commit of `threads` alone failed. A thread that
    /// reaches `MAX_SINGLE_FAILURES` is stored as looked up, so it shows.
    fn count_failure(
        &mut self,
        threads: &[&CiLinkThread],
        error: &RequestError,
    ) -> Result<(), CheckError> {
        self.unanswered = Some(error.clone());
        let given_up: Vec<&CiLinkThread> = threads
            .iter()
            .copied()
            .filter(|thread| {
                self.failures.record(&thread.id, &thread.updated_at) >= MAX_SINGLE_FAILURES
            })
            .collect();
        self.store_without_pull_request(&given_up)
    }

    /// Stores that the branches of `threads` have no pull request, in one transaction.
    fn store_without_pull_request(&mut self, threads: &[&CiLinkThread]) -> Result<(), CheckError> {
        self.report.changed |= with_db(self.db, self.stopped, |conn| {
            let tx = conn.transaction()?;
            let mut changed = false;
            for thread in threads {
                changed |= threads::store_ci_link(
                    &tx,
                    &thread.id,
                    Some(thread.title.outcome),
                    None,
                    false,
                    None,
                    &thread.updated_at,
                )?;
            }
            tx.commit()?;
            Ok(changed)
        })?;
        for thread in threads {
            self.failures.forget(&thread.id, &thread.updated_at);
        }
        Ok(())
    }

    /// Stores the threads whose title can't be read as looked up, with no request.
    fn store_unreadable(&mut self, threads: &[(String, String)]) -> Result<(), CheckError> {
        self.report.changed |= with_db(self.db, self.stopped, |conn| {
            let tx = conn.transaction()?;
            let mut changed = false;
            for (id, updated_at) in threads {
                changed |= threads::store_ci_link(&tx, id, None, None, false, None, updated_at)?;
            }
            tx.commit()?;
            Ok(changed)
        })?;
        Ok(())
    }

    /// Asks which pull requests use each branch. A batch that fails as a whole on GitHub's side is
    /// sent again in smaller pieces, down to one branch. The second value is the error that ends
    /// the run, returned beside the answers so the ones already read are still stored.
    async fn ask_branches(
        &mut self,
        branches: &[BranchRef<'_>],
    ) -> (BranchAnswers, Option<RequestError>) {
        let mut answers: BranchAnswers = branches.iter().map(|_| None).collect();
        let mut pending: Vec<Range<usize>> = std::iter::once(0..branches.len()).collect();
        let mut split_error = None;
        let mut first = true;
        while let Some(piece) = pending.pop() {
            let out_of_time = self.progressed && Instant::now() >= self.deadline;
            if !first && (self.gave_up_on_the_run() || budget_is_low(self.client) || out_of_time) {
                // A piece that was never asked about leaves the split's failure to report.
                self.unanswered = self.unanswered.take().or(split_error);
                break;
            }
            first = false;
            let sent = self
                .client
                .branch_pull_requests_batch(self.token, &branches[piece.clone()])
                .await;
            let found = match sent {
                Ok(found) => found,
                Err(error) if is_branch_scoped(&error) => {
                    piece.clone().map(|_| Err(error.clone())).collect()
                }
                Err(error) if splits_request(&error) => {
                    piece.clone().map(|_| Err(error.clone())).collect()
                }
                Err(error) => return (answers, Some(error)),
            };
            let found: Vec<Result<BranchPullRequests, RequestError>> = found
                .into_iter()
                .map(|answer| match answer {
                    Err(error) if is_branch_scoped(&error) => Ok(BranchPullRequests::default()),
                    answer => answer,
                })
                .collect();
            // With no branch answered, the request failed as a whole.
            let all_failed = found.iter().all(Result::is_err);
            if all_failed && piece.len() > 1 {
                split_error = found.into_iter().find_map(Result::err);
                let size = split_size(piece.len());
                pending.extend(
                    piece
                        .clone()
                        .step_by(size)
                        .map(|start| start..piece.end.min(start + size))
                        .rev(),
                );
                continue;
            }
            if all_failed {
                self.failed();
            } else {
                self.answered();
            }
            for (index, answer) in piece.zip(found) {
                answers[index] = Some(answer);
            }
        }
        (answers, None)
    }

    async fn link(&mut self, login: &str, queue: &[CiLinkThread]) -> Result<(), CheckError> {
        let mut runs_by_path: HashMap<ApiPath, Result<Option<Vec<RawRun>>, RequestError>> =
            HashMap::new();
        let mut by_commit: HashMap<
            (BranchRef<'_>, String),
            Result<Option<LinkedPullRequest>, RequestError>,
        > = HashMap::new();
        for (number, chunk) in queue.chunks(STATE_CHUNK).enumerate() {
            if self.gave_up_on_the_run()
                || budget_is_low(self.client)
                || (number > 0 && Instant::now() >= self.deadline)
            {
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
            let (answers, fatal) = self.ask_branches(&branches).await;

            let mut none_on_branch = Vec::new();
            let mut waiting = Vec::new();
            let mut unanswered = Vec::new();
            for thread in chunk {
                match &answers[aliases[&branch_of(thread)]] {
                    Some(Ok(found)) if found.pull_requests.is_empty() && !found.full_page => {
                        none_on_branch.push(thread);
                    }
                    Some(Ok(found)) => waiting.push((thread, found)),
                    Some(Err(error)) => unanswered.push((thread, error)),
                    None => {}
                }
            }
            self.store_without_pull_request(&none_on_branch)?;
            for (thread, error) in unanswered {
                self.count_failure(&[thread], error)?;
            }
            if let Some(error) = fatal {
                return Err(CheckError::Request(error));
            }

            for (index, (thread, found)) in waiting.into_iter().enumerate() {
                if self.gave_up_on_the_run()
                    || budget_is_low(self.client)
                    || (index > 0 && Instant::now() >= self.deadline)
                {
                    break;
                }
                let branch = branch_of(thread);
                let path = runs_request_path(branch.owner, branch.name, branch.branch);
                // A failed request is kept too, so no other thread of the run sends it again.
                let runs = match path {
                    Ok(path) => {
                        let fetched = match runs_by_path.entry(path) {
                            Entry::Occupied(entry) => entry.into_mut(),
                            Entry::Vacant(entry) => {
                                let fetched =
                                    fetch_runs(self.client, self.token, entry.key()).await;
                                self.note(&fetched)?;
                                entry.insert(fetched)
                            }
                        };
                        match fetched {
                            Ok(runs) => runs.as_ref(),
                            Err(error) => {
                                self.count_failure(&[thread], error)?;
                                continue;
                            }
                        }
                    }
                    // Ending the run would leave this thread queued ahead of the others on every
                    // sync.
                    Err(error) => {
                        record_failure(Api::Rest, "CiRuns", &error, None);
                        None
                    }
                };
                // An unreadable `updated_at` or run link leaves no match, so opening the thread
                // reads the runs itself.
                let read = runs.zip(thread.updated_at.parse::<Timestamp>().ok());
                let ci_match = read.and_then(|(runs, notified_at)| {
                    resolve_match(&thread.title, login, notified_at, runs).ok()
                });
                let commit = read.and_then(|(runs, notified_at)| {
                    run_commit(&thread.title, login, notified_at, runs)
                });
                let pull_request = match &commit {
                    None => None,
                    Some(commit) => {
                        match settled_pull_request(self.db, self.stopped, branch, commit, found)? {
                            Some(settled) => settled,
                            None => {
                                let asked = match by_commit.entry((branch, commit.sha.to_owned())) {
                                    Entry::Occupied(entry) => entry.into_mut(),
                                    Entry::Vacant(entry) => {
                                        let asked = fetch_pull_request(
                                            self.client,
                                            self.token,
                                            branch,
                                            commit,
                                            &found.pull_requests,
                                        )
                                        .await;
                                        self.note(&asked)?;
                                        entry.insert(asked)
                                    }
                                };
                                match asked {
                                    Ok(pull_request) => pull_request.clone(),
                                    Err(error) => {
                                        self.count_failure(&[thread], error)?;
                                        continue;
                                    }
                                }
                            }
                        }
                    }
                };
                let from_viewer_pr = match &pull_request {
                    Some(pull_request) => pull_request.facts.is_author,
                    None => read.is_some_and(|(runs, notified_at)| {
                        is_from_viewer_pr(&thread.title, login, notified_at, runs)
                    }),
                };
                let (changed, branch_check_due) = with_db(self.db, self.stopped, |conn| {
                    let tx = conn.transaction()?;
                    let mut changed = threads::store_ci_link(
                        &tx,
                        &thread.id,
                        Some(thread.title.outcome),
                        ci_match.as_ref(),
                        from_viewer_pr,
                        pull_request.as_ref(),
                        &thread.updated_at,
                    )?;
                    let mut branch_check_due = false;
                    // A run can finish after its pull request was merged or closed.
                    let state = pull_request
                        .as_ref()
                        .and_then(|pull_request| pull_request.facts.state);
                    if matches!(state, Some(SubjectState::Merged | SubjectState::Closed)) {
                        branch_check_due = branch_check::answer_is_missing(&tx, &thread.id)?;
                        let switches = auto_done::AutoDoneSwitches::load(&tx)?;
                        changed |= auto_done::apply(
                            &tx,
                            &thread.id,
                            &switches,
                            auto_done::Trigger::Sync,
                            Timestamp::now(),
                        )?;
                    }
                    tx.commit()?;
                    Ok((changed, branch_check_due))
                })?;
                self.report.changed |= changed;
                self.report.branch_check_due |= branch_check_due;
                self.failures.forget(&thread.id, &thread.updated_at);
            }
        }
        match self.unanswered.take() {
            Some(error) => Err(CheckError::Request(error)),
            None => Ok(()),
        }
    }
}

/// Looks up the pull request and workflow run of every CI thread whose `updated_at` was not looked
/// up yet. A thread doesn't show until its first lookup. One whose title can't be read is done at
/// once. For the others, one request asks which pull requests use the branches of up to
/// `STATE_CHUNK` threads. A thread whose branch has none is done with that answer. Each other thread
/// needs its branch's runs, and asks GitHub about the run's commit only when the runs, the answer,
/// and the stored threads don't settle its pull request. Threads on the same branch share one runs
/// request, and those on the same commit of it share one commit lookup.
///
/// The run ends early when the app is stopping, the GraphQL budget is below `MIN_BUDGET`,
/// `deadline` has passed, or `MAX_FAILED_REQUESTS` requests in a row failed. The deadline does not
/// hold back the first batch, or the first thread of a batch that needs more than its answer, so a
/// run that starts late still finishes some. `Offline`, `RateLimited`, and `Unauthorized` end the
/// run and leave the unanswered threads queued. A failure tied to one branch (not found, forbidden,
/// an unreadable body, a 4xx, a refused path) marks its threads looked up with no match.
///
/// A server error or an untyped GraphQL error leaves its threads queued, the run goes on, and it
/// returns that error at its end. Such a batch is first split. A thread whose own branch or commit
/// request has failed that way `MAX_SINGLE_FAILURES` times is marked looked up with no pull request.
///
/// A lookup that finds the pull request merged or closed lets auto-done decide for it.
pub async fn run_links(
    client: &GitHubClient,
    token: &SecretString,
    db: &ClosableDb,
    stopped: &AtomicBool,
    deadline: Instant,
    failures: &mut CheckFailures,
    report: &mut LinkReport,
) -> Result<(), CheckError> {
    let linker = Linker {
        client,
        token,
        db,
        stopped,
        deadline,
        failures,
        report,
        progressed: false,
        failed_in_a_row: 0,
        unanswered: None,
    };
    let result = link_queued(linker).await;
    record_run_failure(CheckKind::CiRun, result.as_ref().err());
    result
}

async fn link_queued(mut linker: Linker<'_>) -> Result<(), CheckError> {
    let (login, queue) = with_db(linker.db, linker.stopped, |conn| {
        let login = account::get(conn)?.map(|row| row.account.login);
        let queue = match login {
            Some(_) => threads::ci_link_queue(conn)?,
            None => Default::default(),
        };
        Ok((login, queue))
    })?;
    let Some(login) = login else {
        return Ok(());
    };
    // Before the first request, so a failing one can't leave these hidden.
    linker.store_unreadable(&queue.unreadable)?;
    linker.link(&login, &queue.threads).await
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
            &mut CheckFailures::default(),
            &mut LinkReport::default(),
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
            // As a later update does, which queues a thread that already shows.
            lock_db(&db)
                .as_ref()
                .unwrap()
                .execute(
                    "UPDATE thread SET ci_pr_checked_for = '2026-11-15T00:00:00Z'
                     WHERE ci_pr_checked_for IS NOT NULL",
                    [],
                )
                .unwrap();
            let mut report = LinkReport::default();

            run_links(
                &mock_client(&server.uri()),
                &SecretString::from(TOKEN),
                &db,
                &AtomicBool::new(false),
                Instant::now() + std::time::Duration::from_secs(60),
                &mut CheckFailures::default(),
                &mut report,
            )
            .await
            .unwrap();

            assert_eq!(
                column(&db, "1", "ci_from_viewer_pr").as_deref(),
                Some(stored),
                "{name}"
            );
            assert_eq!(report.changed, expected, "{name}");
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
            &mut CheckFailures::default(),
            &mut LinkReport::default(),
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

    async fn run_counting(
        server: &MockServer,
        db: &ClosableDb,
        failures: &mut CheckFailures,
        deadline: Instant,
    ) -> Result<(), CheckError> {
        run_links(
            &mock_client(&server.uri()),
            &SecretString::from(TOKEN),
            db,
            &AtomicBool::new(false),
            deadline,
            failures,
            &mut LinkReport::default(),
        )
        .await
    }

    /// `count` threads, each on its own branch `b<n>`, newest first from `b0`.
    fn db_with_branches(count: usize) -> (TempDir, ClosableDb) {
        let (dir, db) = db_with(&[]);
        for n in 0..count {
            insert_thread(
                lock_db(&db).as_ref().unwrap(),
                &format!("b{n}"),
                &title_on(&format!("b{n}")),
                &format!("2026-11-16T05:{:02}:00Z", 59 - n),
            );
        }
        (dir, db)
    }

    fn looked_up(db: &ClosableDb) -> Vec<String> {
        let guard = lock_db(db);
        let mut stmt = guard
            .as_ref()
            .unwrap()
            .prepare("SELECT id FROM thread WHERE ci_pr_checked_for IS updated_at ORDER BY id")
            .unwrap();
        stmt.query_map([], |row| row.get(0))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    }

    #[derive(Debug, Clone, Copy)]
    enum BatchFailure {
        ServerError,
        UntypedError,
        EveryAlias,
        OneAlias,
    }

    /// Answers that no branch has a pull request, and fails any batch that asks about `bad`.
    async fn mount_batch_failing_on(server: &MockServer, bad: &'static str, shape: BatchFailure) {
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .respond_with(move |request: &wiremock::Request| {
                let body: Value = serde_json::from_slice(&request.body).unwrap();
                let branches: Vec<&str> = (0..)
                    .map_while(|index| body["variables"][format!("b{index}")].as_str())
                    .collect();
                let mut data: serde_json::Map<String, Value> = (0..branches.len())
                    .map(|index| (format!("t{index}"), json!({"pullRequests": {"nodes": []}})))
                    .collect();
                let Some(at) = branches.iter().position(|branch| *branch == bad) else {
                    return ResponseTemplate::new(200).set_body_json(json!({"data": data}));
                };
                let error = |path: usize| json!({"message": "boom", "path": [format!("t{path}")]});
                let response = match shape {
                    BatchFailure::ServerError => return ResponseTemplate::new(502),
                    BatchFailure::UntypedError => {
                        json!({"data": null, "errors": [{"message": "boom"}]})
                    }
                    BatchFailure::EveryAlias => json!({
                        "data": null,
                        "errors": (0..branches.len()).map(error).collect::<Vec<_>>(),
                    }),
                    BatchFailure::OneAlias => {
                        data.insert(format!("t{at}"), Value::Null);
                        json!({"data": data, "errors": [error(at)]})
                    }
                };
                ResponseTemplate::new(200).set_body_json(response)
            })
            .mount(server)
            .await;
    }

    #[tokio::test]
    async fn should_give_up_only_on_the_branch_that_keeps_failing_its_batch() {
        for shape in [
            BatchFailure::ServerError,
            BatchFailure::UntypedError,
            BatchFailure::EveryAlias,
            BatchFailure::OneAlias,
        ] {
            let server = MockServer::start().await;
            mount_batch_failing_on(&server, "b3", shape).await;
            let (_dir, db) = db_with_branches(12);
            let mut failures = CheckFailures::default();

            for run in 1..=3 {
                let deadline = deadline_of(false);
                let result = run_counting(&server, &db, &mut failures, deadline).await;

                assert!(result.is_err(), "{shape:?}: run {run}");
                assert_eq!(
                    looked_up(&db).len(),
                    if run < 3 { 11 } else { 12 },
                    "{shape:?}: run {run}"
                );
            }
            assert_eq!(column(&db, "b3", "ci_pr_number"), None);
            assert_eq!(column(&db, "b3", "ci_outcome").as_deref(), Some("failure"));
        }
    }

    #[tokio::test]
    async fn should_give_up_in_time_when_every_run_starts_late() {
        let server = MockServer::start().await;
        mount_batch_failing_on(&server, "b0", BatchFailure::ServerError).await;
        let (_dir, db) = db_with_branches(12);
        let mut failures = CheckFailures::default();

        for _ in 0..3 {
            let _ = run_counting(&server, &db, &mut failures, deadline_of(true)).await;
        }

        assert_eq!(looked_up(&db), ["b0"]);
    }

    #[tokio::test]
    async fn should_show_the_runs_at_once_when_github_refuses_the_whole_batch() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .respond_with(ResponseTemplate::new(422))
            .mount(&server)
            .await;
        let (_dir, db) = db_with_branches(2);

        run(&server, &db).await.unwrap();

        assert_eq!(looked_up(&db), ["b0", "b1"]);
    }

    /// Answers the runs of branch `b<n>` with `statuses[n]`.
    async fn mount_runs_statuses(server: &MockServer, statuses: &'static [u16]) {
        for (n, status) in statuses.iter().enumerate() {
            Mock::given(method("GET"))
                .and(path("/repos/o/r/actions/runs"))
                .and(query_param("branch", format!("b{n}")))
                .respond_with(
                    ResponseTemplate::new(*status).set_body_json(json!({"workflow_runs": []})),
                )
                .mount(server)
                .await;
        }
    }

    #[tokio::test]
    async fn should_end_the_run_after_three_failed_requests_in_a_row() {
        let cases: [(&[u16], usize); 2] = [
            (&[500, 500, 500, 500, 200], 3),
            (&[500, 500, 200, 500, 500, 200], 6),
        ];
        for (statuses, requests) in cases {
            let server = MockServer::start().await;
            mount_fork_only(&server).await;
            mount_runs_statuses(&server, statuses).await;
            let (_dir, db) = db_with_branches(statuses.len());

            let result = run(&server, &db).await;

            assert!(result.is_err(), "{statuses:?}");
            assert_eq!(sent(&server).await.1, requests, "{statuses:?}");
        }
    }

    #[tokio::test]
    async fn should_send_few_requests_while_every_batch_fails() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .respond_with(ResponseTemplate::new(502))
            .mount(&server)
            .await;
        let (_dir, db) = db_with_branches(20);

        let result = run(&server, &db).await;

        assert!(result.is_err());
        // 20, 10, 5, then three single branches.
        assert_eq!(sent(&server).await, (6, 0, 0));
        assert_eq!(looked_up(&db), [""; 0]);
    }

    #[tokio::test]
    async fn should_send_a_failed_runs_request_once_for_its_threads_and_go_on() {
        let server = MockServer::start().await;
        mount_fork_only(&server).await;
        mount_runs_statuses(&server, &[500, 200]).await;
        let (_dir, db) = db_with(&[
            ("bad1", &title_on("b0"), "2026-11-16T07:00:03Z"),
            ("bad2", &title_on("b0"), "2026-11-16T07:00:02Z"),
            ("bad3", &title_on("b0"), "2026-11-16T07:00:01Z"),
            ("good", &title_on("b1"), UPDATED_AT),
        ]);
        let mut failures = CheckFailures::default();

        let result = run_counting(&server, &db, &mut failures, deadline_of(false)).await;

        assert!(result.is_err());
        assert_eq!(sent(&server).await.1, 2);
        assert_eq!(looked_up(&db), ["good"]);

        for _ in 0..2 {
            let _ = run_counting(&server, &db, &mut failures, deadline_of(false)).await;
        }
        assert_eq!(looked_up(&db), ["bad1", "bad2", "bad3", "good"]);
    }

    #[tokio::test]
    async fn should_count_no_failure_while_offline_or_rate_limited() {
        let limited = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .respond_with(ResponseTemplate::new(429).insert_header("retry-after", "60"))
            .mount(&limited)
            .await;
        let failing = MockServer::start().await;
        mount_batch_failing_on(&failing, "b0", BatchFailure::ServerError).await;
        let (_dir, db) = db_with_branches(1);
        let mut failures = CheckFailures::default();

        for _ in 0..3 {
            let offline = run_links(
                &mock_client("http://127.0.0.1:1"),
                &SecretString::from(TOKEN),
                &db,
                &AtomicBool::new(false),
                deadline_of(false),
                &mut failures,
                &mut LinkReport::default(),
            )
            .await;
            assert!(matches!(
                offline,
                Err(CheckError::Request(RequestError::Offline(_)))
            ));
            let limit = run_counting(&limited, &db, &mut failures, deadline_of(false)).await;
            assert!(matches!(
                limit,
                Err(CheckError::Request(RequestError::RateLimited { .. }))
            ));
        }
        // The third counted failure gives up, so none of the above counted.
        for _ in 0..2 {
            let _ = run_counting(&failing, &db, &mut failures, deadline_of(false)).await;
        }

        assert_eq!(looked_up(&db), [""; 0]);
    }

    #[tokio::test]
    async fn should_show_a_run_with_an_unreadable_title_even_when_the_first_request_fails() {
        let (_dir, db) = db_with(&[
            ("odd", "Deployment review requested", UPDATED_AT),
            ("readable", &title(), UPDATED_AT),
        ]);

        let result = run_links(
            &mock_client("http://127.0.0.1:1"),
            &SecretString::from(TOKEN),
            &db,
            &AtomicBool::new(false),
            deadline_of(false),
            &mut CheckFailures::default(),
            &mut LinkReport::default(),
        )
        .await;

        assert!(result.is_err());
        assert_eq!(looked_up(&db), ["odd"]);
    }
}
