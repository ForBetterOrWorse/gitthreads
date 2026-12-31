//! Fetching a thread's conversation: the stale check, paginated GraphQL requests, normalization,
//! and the cache write. `fetch_conversation` is the dispatch point: issues and pull requests,
//! discussions, and commits use GraphQL; releases and CI runs use REST. A CI notification is
//! matched to a workflow run by its title and time, and only a title the app can read sends a
//! request. Other types have nothing to read.

use std::collections::HashMap;
use std::collections::hash_map::RandomState;
use std::future::Future;
use std::hash::{BuildHasher, Hasher};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use jiff::Timestamp;
use secrecy::SecretString;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::json;
use tokio::sync::OnceCell;

use super::ci_run::{
    CiMatch, CiTitle, RawJobsResponse, RawRunsResponse, ci_job, parse_title, resolve_match,
    runs_request_path,
};
use super::normalize::{
    CONVERSATION_FORMAT, Connection, RawCommit, RawDiscussion, RawDiscussionNode, RawIssue,
    RawPullRequest, RawRelease, RawReviewThread, ThreadMeta, add_thread_replies,
    has_review_comments, normalize_commit, normalize_discussion,
    normalize_issue_with_project_events, normalize_pull_request_with_project_events,
    normalize_release,
};
use crate::alerts::is_strictly_newer;
use crate::auth::refresh::{
    Auth, AuthError, fresh_access_token, invalidate_rejected_token, refresh_after_unauthorized,
};
use crate::db::account;
use crate::db::conversations::{self, FetchThread, StoredConversation};
use crate::db::log_failure;
use crate::db::permissions;
use crate::db::threads;
use crate::diagnostics::event::{Api, DbOp, GqlErrorType};
use crate::dto::{
    AuthMethod, CiRun, CiRunDetails, CiRunResult, Conversation, ConversationAnswer,
    ConversationError, ConversationKind, ProjectEvents, ProjectScopeStatus, SubjectType,
};
use crate::error::AppError;
use crate::github::api_path::ApiPath;
use crate::github::graphql::{
    COMMIT_CONVERSATION, DISCUSSION_CONVERSATION, PULL_REQUEST_REVIEW_THREADS,
    find_discussion_number, issue_conversation_query, pull_request_conversation_query,
};
use crate::github::limits::RequestError;
use crate::github::{GitHubClient, record_failure};
use crate::links::{is_github_url, runs_url, subject_id, thread_html_url};
use crate::state::{ClosableDb, lock_db};
use crate::sync::poller::Sleeper;
use crate::timestamp::rfc3339_secs;

/// A guard against a cursor loop. The queries read 30 or 100 items per page, so this is at least
/// 6,000 timeline items.
const MAX_PAGES: usize = 200;

/// GitHub serves an uploaded image from a signed address that stops working about 5 minutes after
/// the fetch. A younger saved copy still has working links, so a failed image in it is not fetched
/// again, which also ends the reloads for an image that is gone.
const UPLOAD_LINK_LIFETIME_SECS: i64 = 5 * 60;

/// How long a stored copy answers for GitHub, so going back and forth between threads doesn't send
/// the same request again. After that GitHub is asked: an edit to a comment sends no notification,
/// and an edit to an inline review comment or a discussion comment doesn't move the update time of
/// the pull request or discussion either, so nothing tells that a copy is out of date.
const REUSE_SECS: i64 = 60;

const CI_JOBS_PER_PAGE: &str = "100";
const RELEASE_ACCEPT: &str = "application/vnd.github.html+json";
/// For failures the reader can only retry: a GitHub server error, unreadable data from GitHub, or
/// a local database failure. The Try again button sits next to it, so it names no next step.
pub(super) const REASON_GENERIC: &str = "Something went wrong.";

/// One thread at one `updated_at` of its inbox row for one account: what a fetch answers, and what a
/// remembered miss applies to.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct FetchKey {
    account_id: i64,
    thread_id: String,
    updated_at: String,
    include_project_events: bool,
}

type SharedFetch = Arc<OnceCell<Result<Conversation, ConversationError>>>;

/// What concurrent opens share, kept in memory. Tauri manages one for the app.
#[derive(Default)]
pub struct ConversationFetches {
    /// Fetches running now. Callers for the same key wait on one fetch instead of starting their
    /// own; the entry goes when the fetch ends, so a later call reads the cache.
    in_flight: Mutex<HashMap<FetchKey, SharedFetch>>,
    /// The `updated_at` at which a discussion's title search found nothing, per account and thread.
    /// The same `updated_at` skips the search; a new one searches again.
    search_misses: Mutex<HashMap<(i64, String), String>>,
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl ConversationFetches {
    fn missed(&self, key: &FetchKey) -> bool {
        locked(&self.search_misses)
            .get(&(key.account_id, key.thread_id.clone()))
            .is_some_and(|updated_at| *updated_at == key.updated_at)
    }

    fn remember_miss(&self, key: &FetchKey) {
        locked(&self.search_misses).insert(
            (key.account_id, key.thread_id.clone()),
            key.updated_at.clone(),
        );
    }
}

/// The running fetch's key and the memory it reads and writes.
struct Flight<'a> {
    fetches: &'a ConversationFetches,
    key: &'a FetchKey,
}

/// Everything a fetch reads or writes.
pub struct FetchEnv<'a> {
    pub github: &'a GitHubClient,
    pub auth: &'a Auth,
    pub db: &'a ClosableDb,
    pub sleeper: &'a dyn Sleeper,
}

#[derive(Debug, Deserialize)]
struct IssueData {
    repository: Option<IssueRepository>,
}

#[derive(Debug, Deserialize)]
struct IssueRepository {
    issue: Option<RawIssue>,
}

#[derive(Debug, Deserialize)]
pub(super) struct PullRequestData {
    pub(super) repository: Option<PullRequestRepository>,
}

#[derive(Debug, Deserialize)]
pub(super) struct PullRequestRepository {
    #[serde(rename = "pullRequest")]
    pub(super) pull_request: Option<RawPullRequest>,
}

#[derive(Debug, Deserialize)]
struct ReviewThreadsData {
    repository: Option<ReviewThreadsRepository>,
}

#[derive(Debug, Deserialize)]
struct ReviewThreadsRepository {
    #[serde(rename = "pullRequest")]
    pull_request: Option<ReviewThreadsPullRequest>,
}

#[derive(Debug, Deserialize)]
struct ReviewThreadsPullRequest {
    #[serde(rename = "reviewThreads")]
    review_threads: Connection<RawReviewThread>,
}

#[derive(Debug, Deserialize)]
struct DiscussionData {
    repository: Option<DiscussionRepository>,
}

#[derive(Debug, Deserialize)]
struct DiscussionRepository {
    discussion: Option<RawDiscussion>,
}

#[derive(Debug, Deserialize)]
struct CommitData {
    repository: Option<CommitRepository>,
}

#[derive(Debug, Deserialize)]
struct CommitRepository {
    object: Option<RawCommit>,
}

/// Records a database failure and answers with the generic error.
fn storage(op: DbOp) -> impl FnOnce(rusqlite::Error) -> ConversationError {
    move |error| {
        let _ = log_failure::<()>(op, Err(error));
        ConversationError::Other {
            message: REASON_GENERIC.to_owned(),
        }
    }
}

/// Whether a conversation save failed because its thread is no longer stored.
fn is_missing_thread(error: &rusqlite::Error) -> bool {
    matches!(
        error,
        rusqlite::Error::SqliteFailure(failure, _)
            if failure.extended_code.get() == rusqlite::ffi::SQLITE_CONSTRAINT_FOREIGNKEY
    )
}

pub(super) fn other(message: &str) -> ConversationError {
    ConversationError::Other {
        message: message.to_owned(),
    }
}

/// Maps a request failure to the UI's error. `other` carries a fixed reason, never a response body.
/// A `403` that names OAuth App access restrictions becomes `Restricted` here, the only place that
/// reads GitHub's message; `forbidden_unless_oauth` then sends it back to `Forbidden` for a classic
/// token.
pub fn map_error(error: RequestError) -> ConversationError {
    match error {
        RequestError::Offline(_) => ConversationError::Offline,
        RequestError::NotFound => ConversationError::NotFound,
        RequestError::Forbidden(message) if mentions_restriction(&message) => {
            ConversationError::Restricted {
                org: org_in_message(&message),
            }
        }
        RequestError::Forbidden(_) => ConversationError::Forbidden,
        RequestError::RateLimited { resume_at } => ConversationError::RateLimited {
            resume_at: rfc3339_secs(resume_at),
        },
        RequestError::Unauthorized => ConversationError::SessionEnded,
        error @ (RequestError::Http { .. } | RequestError::GraphQl { .. })
            if error.is_transient() =>
        {
            ConversationError::ServerError
        }
        RequestError::Http { .. } | RequestError::GraphQl { .. } => other(REASON_GENERIC),
    }
}

/// PROVISIONAL: GitHub's exact restriction text is not yet recorded from a live
/// restricted org. Until then this matches the documented REST 403 wording ("... the `<org>` organization has enabled OAuth App
/// access restrictions ..."). Update the marker and the extraction when the live message is recorded.
const RESTRICTION_MARKER: &str = "oauth app access restrictions";

/// Longest org login GitHub allows is 39 characters; the cap only guards against a runaway match.
const MAX_ORG_LOGIN: usize = 39;

fn mentions_restriction(message: &str) -> bool {
    message.to_ascii_lowercase().contains(RESTRICTION_MARKER)
}

/// The first backtick-quoted word, when it looks like an org login. Anything else is dropped, so
/// no other part of GitHub's message reaches the UI.
fn org_in_message(message: &str) -> Option<String> {
    let quoted = message.split('`').nth(1)?;
    let valid = !quoted.is_empty()
        && quoted.len() <= MAX_ORG_LOGIN
        && quoted
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    valid.then(|| quoted.to_owned())
}

/// Keeps `Restricted` only when the stored credential is `OAuth`: a classic token is exempt from
/// OAuth App access restrictions, so its `403` is a plain `Forbidden`. Covers a REST 403 `message`
/// and a GraphQL `FORBIDDEN` message, which `map_error` both receives as `Forbidden`.
pub(super) fn forbidden_unless_oauth(
    error: ConversationError,
    auth: &Auth,
    account_id: i64,
) -> ConversationError {
    match error {
        ConversationError::Restricted { .. }
            if auth.auth_method(account_id) != Some(AuthMethod::OAuth) =>
        {
            ConversationError::Forbidden
        }
        other => other,
    }
}

/// The stored conversation, from SQLite only. A missing row, a closed DB, a payload stored in
/// another format than `CONVERSATION_FORMAT`, or a payload that no longer parses gives `None`, so
/// the pane shows its loader instead of content that is about to change shape. The payload is
/// parsed after the database lock is released.
pub fn cached(db: &ClosableDb, thread_id: &str) -> Result<Option<Conversation>, AppError> {
    let payload = {
        let db = lock_db(db);
        let Some(conn) = db.as_ref() else {
            return Ok(None);
        };
        if account::get(conn)?.is_none() {
            return Ok(None);
        }
        conversations::get(conn, thread_id)?
            .filter(|stored| stored.format == CONVERSATION_FORMAT)
            .map(|stored| stored.payload_json)
    };
    Ok(payload.and_then(|payload| serde_json::from_str(&payload).ok()))
}

/// Whether a conversation has the shape the current setting fetches. Changing the setting drops
/// stored conversations, so only a fetch that was in flight during the change can differ.
fn matches_project_mode(conversation: &Conversation, include_project_events: bool) -> bool {
    !matches!(
        (conversation.project_events, include_project_events),
        (Some(ProjectEvents::Included), false) | (Some(ProjectEvents::Hidden { .. }), true)
    )
}

pub(super) struct Lookup {
    pub(super) account_id: i64,
    pub(super) viewer_login: String,
    pub(super) thread: FetchThread,
    pub(super) include_project_events: bool,
}

/// The stored conversation of a thread, when it is current (`StoredConversation::is_current_for`).
/// Its payload is not parsed.
struct CurrentCopy(Option<StoredConversation>);

pub(super) fn lookup(db: &ClosableDb, thread_id: &str) -> Result<Lookup, ConversationError> {
    read_lookup(db, thread_id, false).map(|(found, _)| found)
}

/// Copies the payload out, so the caller parses it after the database lock is released.
fn read_lookup(
    db: &ClosableDb,
    thread_id: &str,
    with_copy: bool,
) -> Result<(Lookup, CurrentCopy), ConversationError> {
    let db = lock_db(db);
    let conn = db.as_ref().ok_or(ConversationError::Gone)?;
    let row = account::get(conn)
        .map_err(storage(DbOp::Read))?
        .ok_or(ConversationError::Gone)?;
    let thread = conversations::fetch_thread(conn, thread_id)
        .map_err(storage(DbOp::Read))?
        .ok_or(ConversationError::Gone)?;
    let include_project_events =
        permissions::should_include_project_events(conn).map_err(storage(DbOp::Read))?;
    let copy = if with_copy {
        conversations::get(conn, thread_id)
            .map_err(storage(DbOp::Read))?
            .filter(|stored| stored.is_current_for(&thread.row_updated_at))
    } else {
        None
    };
    Ok((
        Lookup {
            account_id: row.account.id,
            viewer_login: row.account.login,
            thread,
            include_project_events,
        },
        CurrentCopy(copy),
    ))
}

pub(super) fn html_url(thread: &FetchThread) -> Result<String, ConversationError> {
    thread_html_url(
        &thread.repo_html_url,
        thread.subject_type,
        thread.subject_url.as_deref(),
        thread.subject_number,
        thread.subject_html_url.as_deref(),
    )
    .map_err(|_| other(REASON_GENERIC))
}

/// Where a thread's conversation is read from.
enum Source {
    IssueOrPullRequest,
    Discussion,
    Commit,
    Release,
    CiRun(CiTitle),
}

/// The source for a thread, or `None` when there is nothing to read and the thread is
/// `kind: none` with no request. A CI thread needs a title the app can parse.
fn source(thread: &FetchThread) -> Option<Source> {
    match thread.subject_type {
        SubjectType::Issue | SubjectType::PullRequest => Some(Source::IssueOrPullRequest),
        SubjectType::Discussion => Some(Source::Discussion),
        SubjectType::Commit => Some(Source::Commit),
        SubjectType::Release => Some(Source::Release),
        SubjectType::CheckSuite => parse_title(&thread.subject_title).map(Source::CiRun),
        _ => None,
    }
}

/// Whether the conversation holds text that people can edit without a notification. A CI run holds
/// the result of the attempt its notification named.
fn can_change_unannounced(thread: &FetchThread) -> bool {
    thread.subject_type != SubjectType::CheckSuite
}

fn thread_meta(
    thread_id: &str,
    thread: &FetchThread,
    number: Option<i64>,
) -> Result<ThreadMeta, ConversationError> {
    Ok(ThreadMeta {
        thread_id: thread_id.to_owned(),
        repository: format!("{}/{}", thread.repo_owner, thread.repo_name),
        subject_number: number,
        fetched_for_updated_at: thread.row_updated_at.clone(),
        html_url: html_url(&FetchThread {
            subject_number: number,
            ..thread.clone()
        })?,
    })
}

/// A thread with nothing to read in the app. No request is sent.
fn none_conversation(
    thread_id: &str,
    thread: &FetchThread,
) -> Result<Conversation, ConversationError> {
    Ok(Conversation {
        thread_id: thread_id.to_owned(),
        kind: ConversationKind::None,
        title: thread.subject_title.clone(),
        number: thread.subject_number,
        state: None,
        close_reason: None,
        html_url: html_url(thread)?,
        labels: Vec::new(),
        items: Vec::new(),
        branch: None,
        ci_run: None,
        project_events: None,
        replies_missing: false,
        fetched_for_updated_at: thread.row_updated_at.clone(),
    })
}

#[derive(Clone, Copy)]
struct Request<'a> {
    client: &'a GitHubClient,
    token: &'a SecretString,
    operation: &'static str,
    query: &'a str,
    owner: &'a str,
    name: &'a str,
    number: i64,
    sleeper: &'a dyn Sleeper,
    /// Whether the first page is sent once more after a transient failure, as later pages are.
    resend_first_page: bool,
}

/// The wait before a later page is sent again.
const PAGE_RETRY_WAIT: Duration = Duration::from_secs(2);

enum PagesError {
    Request(RequestError),
    NotFound,
}

impl From<PagesError> for ConversationError {
    fn from(error: PagesError) -> Self {
        match error {
            PagesError::Request(error) => map_error(error),
            PagesError::NotFound => Self::NotFound,
        }
    }
}

/// `PAGE_RETRY_WAIT` times a random factor from 0.8 to 1.2, so clients that failed together do not
/// resend together.
fn page_retry_wait() -> Duration {
    let unit = RandomState::new().build_hasher().finish() as f64 / u64::MAX as f64;
    PAGE_RETRY_WAIT.mul_f64(0.8 + 0.4 * unit)
}

/// Fetches one timeline page. After a transient failure, a later page waits and is sent once more:
/// a long thread's page can time out on GitHub's side, and the resend keeps the pages already
/// fetched. The first page is sent once unless `resend_first_page` is set, because the pane's own
/// retry would cost the same.
async fn fetch_page<D: DeserializeOwned>(
    request: &Request<'_>,
    after: Option<&str>,
) -> Result<D, RequestError> {
    let send = || {
        request.client.graphql_conversation(
            request.operation,
            request.query,
            json!({
                "owner": request.owner,
                "name": request.name,
                "number": request.number,
                "after": after,
            }),
            request.token,
        )
    };
    match send().await {
        Err(error) if (after.is_some() || request.resend_first_page) && error.is_transient() => {
            request.sleeper.sleep(page_retry_wait()).await;
            send().await
        }
        result => result,
    }
}

/// Fetches every timeline page and appends the later pages' nodes to the first page's, in order.
async fn fetch_pages<D, T, N>(
    request: &Request<'_>,
    subject: fn(D) -> Option<T>,
    timeline: fn(&mut T) -> &mut Connection<N>,
) -> Result<T, PagesError>
where
    D: DeserializeOwned,
{
    let mut first: Option<T> = None;
    let mut after: Option<String> = None;
    for _ in 0..MAX_PAGES {
        let data: D = fetch_page(request, after.as_deref())
            .await
            .map_err(PagesError::Request)?;
        let mut page = subject(data).ok_or(PagesError::NotFound)?;
        let (has_next, end_cursor, nodes) = {
            let current = timeline(&mut page);
            (
                current.page_info.has_next_page,
                current.page_info.end_cursor.clone(),
                current.nodes.take(),
            )
        };
        match first.as_mut() {
            None => {
                timeline(&mut page).nodes = nodes;
                first = Some(page);
            }
            Some(first) => {
                let target = &mut timeline(first).nodes;
                target
                    .get_or_insert_with(Vec::new)
                    .extend(nodes.into_iter().flatten());
            }
        }
        match (has_next, end_cursor) {
            (true, Some(cursor)) => after = Some(cursor),
            _ => break,
        }
    }
    first.ok_or(PagesError::NotFound)
}

pub(super) fn insufficient_scope(error: &RequestError) -> bool {
    matches!(
        error,
        RequestError::GraphQl {
            error_type: GqlErrorType::InsufficientScopes,
            ..
        }
    )
}

pub(super) fn disable_lost_project_scope(env: &FetchEnv<'_>) -> Result<(), ConversationError> {
    let db = lock_db(env.db);
    let conn = db.as_ref().ok_or(ConversationError::Gone)?;
    permissions::set_scope_status(conn, ProjectScopeStatus::Missing)
        .map_err(storage(DbOp::Write))?;
    Ok(())
}

async fn fetch_pages_with_project_fallback<D, T, N>(
    env: &FetchEnv<'_>,
    request: &Request<'_>,
    fallback: &Request<'_>,
    include_project_events: bool,
    subject: fn(D) -> Option<T>,
    timeline: fn(&mut T) -> &mut Connection<N>,
) -> Result<(T, bool), ConversationError>
where
    D: DeserializeOwned,
{
    match fetch_pages(request, subject, timeline).await {
        Ok(page) => Ok((page, include_project_events)),
        Err(PagesError::Request(error)) if include_project_events && insufficient_scope(&error) => {
            disable_lost_project_scope(env)?;
            let page = fetch_pages(fallback, subject, timeline).await?;
            Ok((page, false))
        }
        Err(error) => Err(error.into()),
    }
}

/// Why no token could be had. A refused refresh has already set the session to `tokenInvalid`.
pub(super) fn auth_error(error: AuthError) -> ConversationError {
    match error {
        AuthError::SignedOut | AuthError::Rejected => ConversationError::SessionEnded,
        AuthError::Network => ConversationError::Offline,
        AuthError::Storage(_) => ConversationError::SignInUnreadable,
    }
}

/// `map_error` turns a `401` into `SessionEnded`, so it is how a caller recognizes one.
pub(super) fn is_unauthorized(error: &ConversationError) -> bool {
    matches!(error, ConversationError::SessionEnded)
}

/// Runs `attempt` with a fresh token. When it fails as `unauthorized`, refreshes an OAuth token once
/// and runs it once more with the new token; never more. A `Pat` keeps its first answer.
pub(super) async fn with_fresh_token<T, E, F, Fut>(
    env: &FetchEnv<'_>,
    on_auth_error: impl Fn(AuthError) -> E,
    unauthorized: impl Fn(&E) -> bool,
    attempt: F,
) -> Result<T, E>
where
    F: Fn(SecretString) -> Fut,
    Fut: Future<Output = Result<T, E>>,
{
    let token = fresh_access_token(env.auth).await.map_err(&on_auth_error)?;
    let result = attempt(token.clone()).await;
    if !matches!(&result, Err(error) if unauthorized(error)) {
        return result;
    }
    match refresh_after_unauthorized(env.auth, &token).await {
        Ok(Some(fresh)) => {
            let retried = attempt(fresh.clone()).await;
            if matches!(&retried, Err(error) if unauthorized(error)) {
                invalidate_rejected_token(env.auth, &fresh).await;
            }
            retried
        }
        Ok(None) => result,
        Err(error) => Err(on_auth_error(error)),
    }
}

/// Runs a write against the open database. A failure only loses a cache, so callers ignore it.
fn with_db<T>(
    env: &FetchEnv<'_>,
    write: impl FnOnce(&rusqlite::Connection) -> rusqlite::Result<T>,
) -> Option<T> {
    let db = lock_db(env.db);
    log_failure(DbOp::Write, write(db.as_ref()?)).ok()
}

/// Drops the saved conversation of a pull request that changed since the copy was read: GitHub's
/// `updatedAt`, as just read, is newer than the copy's. The user's own pushes and comments do that
/// without a notification. Reports whether it dropped one. A copy that is missing or not current is
/// left alone, because the fetch that replaces it is running or due.
pub(super) fn drop_outdated_copy(
    env: &FetchEnv<'_>,
    thread_id: &str,
    pull_request_updated_at: &str,
) -> bool {
    with_db(env, |conn| {
        let Some(thread) = conversations::fetch_thread(conn, thread_id)? else {
            return Ok(false);
        };
        let outdated = conversations::get(conn, thread_id)?
            .filter(|stored| stored.is_current_for(&thread.row_updated_at))
            .and_then(|stored| stored.pull_request_updated_at)
            .is_some_and(|read_at| is_strictly_newer(pull_request_updated_at, &read_at));
        if outdated {
            conversations::delete_for_thread(conn, thread_id)?;
        }
        Ok(outdated)
    })
    .unwrap_or(false)
}

/// A conversation as read from GitHub.
struct Fetched {
    conversation: Conversation,
    /// GitHub's `updatedAt` of the pull request it holds, read with the first page, so a change
    /// between two pages counts as newer. `None` for every other subject.
    pull_request_updated_at: Option<String>,
}

impl From<Conversation> for Fetched {
    fn from(conversation: Conversation) -> Self {
        Self {
            conversation,
            pull_request_updated_at: None,
        }
    }
}

async fn fetch_issue_or_pull_request(
    env: &FetchEnv<'_>,
    thread_id: &str,
    thread: &FetchThread,
    token: &SecretString,
    include_project_events: bool,
) -> Result<Fetched, ConversationError> {
    let number = thread.subject_number.ok_or_else(|| other(REASON_GENERIC))?;
    let meta = thread_meta(thread_id, thread, Some(number))?;
    let is_issue = thread.subject_type == SubjectType::Issue;
    if is_issue {
        let query = issue_conversation_query(include_project_events);
        let fallback_query = issue_conversation_query(false);
        let request = Request {
            client: env.github,
            token,
            operation: "IssueConversation",
            query: &query,
            owner: &thread.repo_owner,
            name: &thread.repo_name,
            number,
            sleeper: env.sleeper,
            resend_first_page: false,
        };
        let fallback = Request {
            query: &fallback_query,
            ..request
        };
        let (issue, included) = fetch_pages_with_project_fallback(
            env,
            &request,
            &fallback,
            include_project_events,
            |data: IssueData| data.repository?.issue,
            |issue: &mut RawIssue| &mut issue.timeline_items,
        )
        .await?;
        Ok(normalize_issue_with_project_events(&meta, issue, included).into())
    } else {
        let query = pull_request_conversation_query(include_project_events);
        let fallback_query = pull_request_conversation_query(false);
        let request = Request {
            client: env.github,
            token,
            operation: "PullRequestConversation",
            query: &query,
            owner: &thread.repo_owner,
            name: &thread.repo_name,
            number,
            sleeper: env.sleeper,
            resend_first_page: false,
        };
        let fallback = Request {
            query: &fallback_query,
            ..request
        };
        let (pull_request, included) = fetch_pages_with_project_fallback(
            env,
            &request,
            &fallback,
            include_project_events,
            |data: PullRequestData| data.repository?.pull_request,
            |pull_request: &mut RawPullRequest| &mut pull_request.timeline_items,
        )
        .await?;
        let updated_at = pull_request.updated_at.clone();
        let mut conversation =
            normalize_pull_request_with_project_events(&meta, pull_request, included);
        // Replies come from their own request: as part of the timeline query they would repeat on
        // every timeline page.
        if has_review_comments(&conversation) {
            let threads = fetch_pages(
                &Request {
                    operation: "PullRequestReviewThreads",
                    query: PULL_REQUEST_REVIEW_THREADS,
                    resend_first_page: true,
                    ..request
                },
                |data: ReviewThreadsData| data.repository?.pull_request,
                |pull_request| &mut pull_request.review_threads,
            )
            .await;
            match threads {
                Ok(threads) => {
                    let threads = threads.review_threads.nodes.into_iter().flatten().flatten();
                    add_thread_replies(&mut conversation, threads.collect());
                }
                // Passed on, so the caller refreshes the token.
                Err(PagesError::Request(error @ RequestError::Unauthorized)) => {
                    return Err(map_error(error));
                }
                // The conversation is worth reading without the replies.
                Err(_) => conversation.replies_missing = true,
            }
        }
        Ok(Fetched {
            conversation,
            pull_request_updated_at: Some(updated_at),
        })
    }
}

/// The discussion number: stored, else found by title search and stored for the next fetch. A
/// search that finds nothing is remembered for the thread's current `updated_at`.
async fn discussion_number(
    env: &FetchEnv<'_>,
    thread_id: &str,
    thread: &FetchThread,
    token: &SecretString,
    flight: &Flight<'_>,
) -> Result<i64, ConversationError> {
    if let Some(number) = thread.subject_number {
        return Ok(number);
    }
    if flight.fetches.missed(flight.key) {
        return Err(ConversationError::NotFound);
    }
    let found = find_discussion_number(
        env.github,
        token,
        &thread.repo_owner,
        &thread.repo_name,
        &thread.subject_title,
        &thread.updated_at,
    )
    .await
    .map_err(map_error)?;
    let Some(number) = found else {
        flight.fetches.remember_miss(flight.key);
        return Err(ConversationError::NotFound);
    };
    // A store failure only means the next fetch searches again.
    let _ = with_db(env, |conn| {
        threads::set_subject_number(conn, thread_id, number)
    });
    Ok(number)
}

async fn fetch_discussion(
    env: &FetchEnv<'_>,
    thread_id: &str,
    thread: &FetchThread,
    token: &SecretString,
    flight: &Flight<'_>,
) -> Result<Conversation, ConversationError> {
    let number = discussion_number(env, thread_id, thread, token, flight).await?;
    let meta = thread_meta(thread_id, thread, Some(number))?;
    let request = Request {
        client: env.github,
        token,
        operation: "DiscussionConversation",
        query: DISCUSSION_CONVERSATION,
        owner: &thread.repo_owner,
        name: &thread.repo_name,
        number,
        sleeper: env.sleeper,
        resend_first_page: false,
    };
    let discussion = fetch_pages::<DiscussionData, RawDiscussion, RawDiscussionNode>(
        &request,
        |data| data.repository?.discussion,
        |discussion| &mut discussion.comments,
    )
    .await?;
    Ok(normalize_discussion(&meta, discussion))
}

async fn fetch_commit(
    env: &FetchEnv<'_>,
    thread_id: &str,
    thread: &FetchThread,
    token: &SecretString,
) -> Result<Conversation, ConversationError> {
    let oid = thread
        .subject_url
        .as_deref()
        .and_then(|url| subject_id(url, "commits"))
        .filter(|oid| oid.chars().all(|c| c.is_ascii_hexdigit()))
        .ok_or_else(|| other(REASON_GENERIC))?;
    let meta = thread_meta(thread_id, thread, None)?;
    let data: CommitData = env
        .github
        .graphql_conversation(
            "CommitConversation",
            COMMIT_CONVERSATION,
            json!({"owner": thread.repo_owner, "name": thread.repo_name, "oid": oid}),
            token,
        )
        .await
        .map_err(map_error)?;
    let commit = data
        .repository
        .and_then(|repository| repository.object)
        .ok_or(ConversationError::NotFound)?;
    normalize_commit(&meta, commit).ok_or(ConversationError::NotFound)
}

async fn fetch_release(
    env: &FetchEnv<'_>,
    thread_id: &str,
    thread: &FetchThread,
    token: &SecretString,
) -> Result<Conversation, ConversationError> {
    let id = thread
        .subject_url
        .as_deref()
        .and_then(|url| subject_id(url, "releases"))
        .filter(|id| id.chars().all(|c| c.is_ascii_digit()))
        .ok_or_else(|| other(REASON_GENERIC))?;
    let path = ApiPath::with_segments(
        "/repos/{}/{}/releases/{}",
        &[&thread.repo_owner, &thread.repo_name, id.as_str()],
    )
    .inspect_err(|error| record_failure(Api::Rest, "Release", error, None))
    .map_err(map_error)?;
    let release: RawRelease = env
        .github
        .rest_get_accept("Release", &path, token, RELEASE_ACCEPT)
        .await
        .map_err(map_error)?
        .json()
        .map_err(map_error)?;
    if let Some(url) = release.html_url.as_deref().filter(|url| is_github_url(url)) {
        // A store failure only means Open on GitHub falls back to the releases page.
        let _ = with_db(env, |conn| {
            threads::set_subject_html_url(conn, thread_id, url)
        });
    }
    let meta = thread_meta(thread_id, thread, None)?;
    Ok(normalize_release(&meta, release, &thread.subject_title))
}

/// Finds the workflow run a CI notification was about and, when exactly one fits, its jobs. Zero or
/// several fitting runs give a conversation without details.
async fn fetch_ci_run(
    env: &FetchEnv<'_>,
    thread_id: &str,
    thread: &FetchThread,
    viewer_login: &str,
    title: &CiTitle,
    token: &SecretString,
) -> Result<Conversation, ConversationError> {
    let notified_at = thread
        .updated_at
        .parse::<Timestamp>()
        .map_err(|_| other(REASON_GENERIC))?;
    let fallback_url = runs_url(&thread.repo_html_url, &title.branch, title.outcome)
        .map_err(|_| other(REASON_GENERIC))?;
    let ci_match = match &thread.ci_match {
        Some(stored) => stored.clone(),
        None => {
            let runs_path = runs_request_path(&thread.repo_owner, &thread.repo_name, &title.branch)
                .inspect_err(|error| record_failure(Api::Rest, "CiRuns", error, None))
                .map_err(map_error)?;
            let runs: RawRunsResponse = env
                .github
                .rest_get("CiRuns", &runs_path, token, None)
                .await
                .map_err(map_error)?
                .json()
                .map_err(map_error)?;
            resolve_match(title, viewer_login, notified_at, &runs.workflow_runs)
                .map_err(|_| other(REASON_GENERIC))?
        }
    };
    let (html_url, result) = match ci_match {
        CiMatch::One(run) => {
            let jobs_path = ApiPath::with_segments(
                "/repos/{}/{}/actions/runs/{}/attempts/{}/jobs",
                &[
                    &thread.repo_owner,
                    &thread.repo_name,
                    &run.id.to_string(),
                    &title.attempt.to_string(),
                ],
            )
            .inspect_err(|error| record_failure(Api::Rest, "CiJobs", error, None))
            .map_err(map_error)?
            .with_query(&[("per_page", CI_JOBS_PER_PAGE)]);
            let jobs: RawJobsResponse = env
                .github
                .rest_get("CiJobs", &jobs_path, token, None)
                .await
                .map_err(map_error)?
                .json()
                .map_err(map_error)?;
            let total_jobs = jobs.total_count;
            let jobs = jobs
                .jobs
                .into_iter()
                .map(|job| ci_job(job, &run.html_url))
                .collect::<Result<Vec<_>, _>>()
                .map_err(|_| other(REASON_GENERIC))?;
            let details = CiRunDetails {
                run_number: run.run_number,
                html_url: run.html_url.clone(),
                head_sha: run.head_sha,
                commit_headline: run.commit_headline,
                started_at: run.started_at,
                jobs,
                total_jobs,
            };
            (run.html_url, CiRunResult::Found(details))
        }
        CiMatch::None => (fallback_url.clone(), CiRunResult::NoMatch),
        CiMatch::Many => (fallback_url.clone(), CiRunResult::Ambiguous),
    };
    Ok(Conversation {
        thread_id: thread_id.to_owned(),
        kind: ConversationKind::CiRun,
        title: thread.subject_title.clone(),
        number: None,
        state: None,
        close_reason: None,
        html_url,
        labels: Vec::new(),
        items: Vec::new(),
        branch: None,
        ci_run: Some(CiRun {
            workflow_name: title.workflow_name.clone(),
            branch: title.branch.clone(),
            outcome: title.outcome,
            runs_url: fallback_url,
            result,
        }),
        project_events: None,
        replies_missing: false,
        fetched_for_updated_at: thread.row_updated_at.clone(),
    })
}

async fn fetch_with_token(
    env: &FetchEnv<'_>,
    thread_id: &str,
    thread: &FetchThread,
    token: &SecretString,
    viewer_login: &str,
    source: &Source,
    flight: &Flight<'_>,
) -> Result<Fetched, ConversationError> {
    match source {
        Source::IssueOrPullRequest => {
            let include_project_events = flight.key.include_project_events;
            fetch_issue_or_pull_request(env, thread_id, thread, token, include_project_events).await
        }
        Source::Discussion => fetch_discussion(env, thread_id, thread, token, flight)
            .await
            .map(Fetched::from),
        Source::Commit => fetch_commit(env, thread_id, thread, token)
            .await
            .map(Fetched::from),
        Source::Release => fetch_release(env, thread_id, thread, token)
            .await
            .map(Fetched::from),
        Source::CiRun(title) => fetch_ci_run(env, thread_id, thread, viewer_login, title, token)
            .await
            .map(Fetched::from),
    }
}

/// A `401` refreshes an OAuth token once and fetches again. Every step is a read, so a repeat is safe.
async fn fetch_from_github(
    env: &FetchEnv<'_>,
    account_id: i64,
    viewer_login: &str,
    thread_id: &str,
    thread: &FetchThread,
    source: &Source,
    flight: &Flight<'_>,
) -> Result<Fetched, ConversationError> {
    with_fresh_token(env, auth_error, is_unauthorized, |token| async move {
        fetch_with_token(env, thread_id, thread, &token, viewer_login, source, flight)
            .await
            .map_err(|error| forbidden_unless_oauth(error, env.auth, account_id))
    })
    .await
}

/// The conversation for a thread. `held_updated_at` is the `updated_at` the caller's copy was
/// fetched for, if it has one. The stored copy answers when it was fetched for the row's current
/// `updated_at` within the last `REUSE_SECS`, else GitHub is asked and the answer is stored. When
/// the stored copy answers and the caller holds it, the answer is `Unchanged` and the payload is
/// never parsed. Callers that arrive while a fetch for the same thread and `updated_at` runs wait
/// for it and share its result. `image_expired` says that an uploaded image's link no longer works,
/// so only a stored copy old enough for that is passed over.
pub async fn fetch_conversation(
    env: &FetchEnv<'_>,
    fetches: &ConversationFetches,
    thread_id: &str,
    held_updated_at: Option<&str>,
    image_expired: bool,
) -> Result<ConversationAnswer, ConversationError> {
    let (
        Lookup {
            account_id,
            viewer_login,
            thread,
            include_project_events,
        },
        CurrentCopy(current),
    ) = read_lookup(env.db, thread_id, true)?;
    let reusable_secs = if image_expired {
        UPLOAD_LINK_LIFETIME_SECS
    } else {
        REUSE_SECS
    };
    let usable = current.filter(|stored| {
        !can_change_unannounced(&thread)
            || Timestamp::now().as_second() - stored.fetched_at <= reusable_secs
    });
    if let Some(stored) = usable {
        if held_updated_at == Some(thread.row_updated_at.as_str()) {
            return Ok(ConversationAnswer::Unchanged);
        }
        if let Ok(conversation) = serde_json::from_str(&stored.payload_json) {
            return Ok(ConversationAnswer::Full {
                conversation: Box::new(conversation),
            });
        }
    }
    let key = FetchKey {
        account_id,
        thread_id: thread_id.to_owned(),
        updated_at: thread.row_updated_at.clone(),
        include_project_events,
    };
    let cell = Arc::clone(locked(&fetches.in_flight).entry(key.clone()).or_default());
    let result = cell
        .get_or_init(|| fetch_and_store(env, fetches, &key, &viewer_login, &thread))
        .await
        .clone();
    // Whoever finishes first removes the entry. A later call finds the cache or starts anew.
    let mut in_flight = locked(&fetches.in_flight);
    if in_flight.get(&key).is_some_and(|c| Arc::ptr_eq(c, &cell)) {
        in_flight.remove(&key);
    }
    result.map(|conversation| ConversationAnswer::Full {
        conversation: Box::new(conversation),
    })
}

async fn fetch_and_store(
    env: &FetchEnv<'_>,
    fetches: &ConversationFetches,
    key: &FetchKey,
    viewer_login: &str,
    thread: &FetchThread,
) -> Result<Conversation, ConversationError> {
    let thread_id = key.thread_id.as_str();
    let Some(source) = source(thread) else {
        return none_conversation(thread_id, thread);
    };
    let flight = Flight { fetches, key };
    // Taken before the first request: GitHub signs the links then, and later pages can take a while.
    let fetched_at = Timestamp::now().as_second();
    let Fetched {
        conversation,
        pull_request_updated_at,
    } = fetch_from_github(
        env,
        key.account_id,
        viewer_login,
        thread_id,
        thread,
        &source,
        &flight,
    )
    .await?;
    // A stored copy counts as current, so storing this one would hide the replies until the thread's next update.
    if conversation.replies_missing {
        return Ok(conversation);
    }
    if let Ok(payload) = serde_json::to_string(&conversation) {
        let db = lock_db(env.db);
        if let Some(conn) = db.as_ref() {
            let include_project_events = permissions::should_include_project_events(conn);
            let mode_still_matches = log_failure(DbOp::Read, include_project_events)
                .is_ok_and(|enabled| matches_project_mode(&conversation, enabled));
            if mode_still_matches {
                // The thread may have gone since the lookup. The caller still gets the conversation.
                let saved = conversations::put_fetched(
                    conn,
                    thread_id,
                    &conversation.fetched_for_updated_at,
                    CONVERSATION_FORMAT,
                    &payload,
                    fetched_at,
                    pull_request_updated_at.as_deref(),
                );
                if !saved.as_ref().is_err_and(is_missing_thread) {
                    let _ = log_failure(DbOp::Write, saved);
                }
            }
        }
    }
    Ok(conversation)
}

#[cfg(test)]
pub(super) mod tests {
    use std::sync::Mutex;

    use rusqlite::params;
    use serde_json::{Value, json};
    use wiremock::matchers::{body_partial_json, body_string_contains, header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    use super::*;
    use crate::auth::credentials::CredentialStore;
    use crate::auth::credentials::FileStore;
    use crate::auth::credentials::{Credential, CredentialError};
    use crate::auth::refresh::test_support::{
        ACCOUNT_ID, auth, auth_at, oauth_expiring_in, rotated_pair_reply, session_status,
    };
    use crate::conversation::ci_run::MatchedRun;
    use crate::db::test_support::temp_db;
    use crate::diagnostics::test_log::lines_on_this_thread;
    use crate::dto::{Account, CiConclusion, CiRunOutcome, ConversationItem, SessionStatus};
    use crate::github::test_support::{linked_pull_request, mock_client};
    use crate::sync::poller::{SleepFuture, TokioSleeper};
    use std::sync::Arc;

    #[test]
    fn should_map_an_unreadable_saved_sign_in_to_its_own_error() {
        assert_eq!(
            auth_error(AuthError::Storage(CredentialError::Read)),
            ConversationError::SignInUnreadable
        );
    }

    #[derive(Default)]
    struct RecordingSleeper {
        waits: Mutex<Vec<Duration>>,
    }

    impl Sleeper for RecordingSleeper {
        fn sleep(&self, duration: Duration) -> SleepFuture {
            self.waits.lock().unwrap().push(duration);
            Box::pin(std::future::ready(()))
        }
    }

    pub(in crate::conversation) struct FixedToken;

    impl CredentialStore for FixedToken {
        fn get(&self, _: i64) -> Result<Option<Credential>, CredentialError> {
            Ok(Some(Credential::pat("ghp_mock")))
        }
        fn set(&self, _: i64, _: &Credential) -> Result<(), CredentialError> {
            Ok(())
        }
        fn delete(&self, _: i64) -> Result<(), CredentialError> {
            Ok(())
        }
    }

    async fn fetch_conversation(
        env: &FetchEnv<'_>,
        fetches: &ConversationFetches,
        thread_id: &str,
    ) -> Result<Conversation, ConversationError> {
        match super::fetch_conversation(env, fetches, thread_id, None, false).await? {
            ConversationAnswer::Full { conversation } => Ok(*conversation),
            ConversationAnswer::Unchanged => panic!("no held copy, so never unchanged"),
        }
    }

    const UPDATED: &str = "2026-11-16T06:00:00Z";

    pub(in crate::conversation) fn db_with_thread(
        subject_type: &str,
        updated_at: &str,
    ) -> (tempfile::TempDir, ClosableDb) {
        db_with_subject(subject_type, "Title", None, Some(7), updated_at)
    }

    fn db_with_subject(
        subject_type: &str,
        title: &str,
        subject_url: Option<&str>,
        subject_number: Option<i64>,
        updated_at: &str,
    ) -> (tempfile::TempDir, ClosableDb) {
        let (dir, conn) = temp_db();
        account::upsert(
            &conn,
            &Account {
                id: 1,
                login: "octo".to_owned(),
                avatar_url: "https://a/1".to_owned(),
            },
        )
        .unwrap();
        conn.execute(
            "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, subject_type, subject_title, subject_url, subject_number, reason,
                unread_remote, updated_at)
             VALUES ('t1', 'o/r', 'o', 'r', 0, 'https://github.com/o/r', ?1, ?2, ?3, ?4,
                'author', 0, ?5)",
            params![subject_type, title, subject_url, subject_number, updated_at],
        )
        .unwrap();
        (dir, Mutex::new(Some(conn)))
    }

    fn set_updated_at(db: &ClosableDb, updated_at: &str) {
        lock_db(db)
            .as_ref()
            .unwrap()
            .execute("UPDATE thread SET updated_at = ?1", params![updated_at])
            .unwrap();
    }

    fn comment(id: &str) -> Value {
        json!({
            "__typename": "IssueComment", "id": id, "bodyHTML": format!("<p>{id}</p>"),
            "createdAt": "2026-11-15T10:00:00Z",
            "author": {"login": "alice", "avatarUrl": "https://a/alice"},
        })
    }

    fn issue_page(nodes: Vec<Value>, next: Option<&str>) -> Value {
        json!({"data": {"repository": {"issue": {
            "id": "I_1", "title": "Crash", "number": 7, "state": "OPEN",
            "url": "https://github.com/o/r/issues/7", "bodyHTML": "<p>body</p>",
            "createdAt": "2026-11-14T09:00:00Z",
            "author": {"login": "carol", "avatarUrl": "https://a/carol"},
            "projectEvents": {"filteredCount": 0},
            "timelineItems": {
                "pageInfo": {"hasNextPage": next.is_some(), "endCursor": next},
                "nodes": nodes,
            },
        }}}})
    }

    async fn mount_page(server: &MockServer, operation: &str, after: Value, body: Value) {
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(json!({
                "operationName": operation, "variables": {"after": after},
            })))
            .respond_with(ResponseTemplate::new(200).set_body_json(body))
            .mount(server)
            .await;
    }

    #[test]
    fn should_record_a_failed_save_but_not_one_for_a_removed_thread() {
        // One thread runs the whole case, so the capture holds only its own lines.
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        for (change, expected) in [
            ("DELETE FROM thread", &[][..]),
            (
                "PRAGMA query_only = 1",
                &["WARN db.failed op=write kind=read_only"][..],
            ),
        ] {
            let server = runtime.block_on(MockServer::start());
            runtime.block_on(mount_page(
                &server,
                "IssueConversation",
                Value::Null,
                issue_page(vec![comment("IC_1")], None),
            ));
            let (_dir, db) = db_with_thread("Issue", UPDATED);
            let found = lookup(&db, "t1").unwrap();
            let key = FetchKey {
                account_id: found.account_id,
                thread_id: "t1".to_owned(),
                updated_at: found.thread.updated_at.clone(),
                include_project_events: found.include_project_events,
            };
            lock_db(&db)
                .as_ref()
                .unwrap()
                .execute_batch(change)
                .unwrap();
            let github = mock_client(&server.uri());
            let auth = auth(Arc::new(FixedToken));
            let env = FetchEnv {
                github: &github,
                auth: &auth,
                db: &db,
                sleeper: &TokioSleeper,
            };
            let fetches = ConversationFetches::default();

            let lines = lines_on_this_thread(|| {
                let fetched = runtime.block_on(fetch_and_store(
                    &env,
                    &fetches,
                    &key,
                    &found.viewer_login,
                    &found.thread,
                ));
                assert!(fetched.is_ok(), "{fetched:?}");
            });

            assert_eq!(lines, expected, "{change}");
        }
    }

    #[tokio::test]
    async fn should_turn_the_setting_off_and_load_without_project_events_after_a_scope_error() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_string_contains("... on AddedToProjectV2Event"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "data": null,
                "errors": [{"type": "INSUFFICIENT_SCOPES", "locations": [{"line": 90, "column": 11}],
                    "message": "The 'id' field requires one of the following scopes: ['read:project']"}],
            })))
            .with_priority(1)
            .mount(&server)
            .await;
        let mut page = issue_page(vec![comment("IC_1")], None);
        page["data"]["repository"]["issue"]["projectEvents"]["filteredCount"] = json!(2);
        mount_page(&server, "IssueConversation", Value::Null, page).await;
        let (_dir, db) = db_with_thread("Issue", UPDATED);
        {
            let guard = lock_db(&db);
            let conn = guard.as_ref().unwrap();
            permissions::set_scope_status(conn, ProjectScopeStatus::Granted).unwrap();
            permissions::set_enabled(conn, true).unwrap();
        }

        let conversation = run(&server, &db).await.unwrap();

        assert_eq!(
            conversation.project_events,
            Some(ProjectEvents::Hidden { count: 2 })
        );
        assert_eq!(request_count(&server).await, 2);
        let settings = permissions::read(lock_db(&db).as_ref().unwrap()).unwrap();
        assert!(!settings.enabled && settings.turned_off_by_app);
        assert_eq!(
            cached(&db, "t1").unwrap().unwrap().project_events,
            Some(ProjectEvents::Hidden { count: 2 })
        );
    }

    async fn request_count(server: &MockServer) -> usize {
        server.received_requests().await.unwrap().len()
    }

    async fn run(server: &MockServer, db: &ClosableDb) -> Result<Conversation, ConversationError> {
        run_waiting(server, db, &RecordingSleeper::default()).await
    }

    async fn run_waiting(
        server: &MockServer,
        db: &ClosableDb,
        sleeper: &RecordingSleeper,
    ) -> Result<Conversation, ConversationError> {
        let github = mock_client(&server.uri());
        let env = FetchEnv {
            github: &github,
            auth: &auth(Arc::new(FixedToken)),
            db,
            sleeper,
        };
        fetch_conversation(&env, &ConversationFetches::default(), "t1").await
    }

    async fn run_holding(
        server: &MockServer,
        db: &ClosableDb,
        held_updated_at: Option<&str>,
    ) -> ConversationAnswer {
        let github = mock_client(&server.uri());
        let env = FetchEnv {
            github: &github,
            auth: &auth(Arc::new(FixedToken)),
            db,
            sleeper: &RecordingSleeper::default(),
        };
        super::fetch_conversation(
            &env,
            &ConversationFetches::default(),
            "t1",
            held_updated_at,
            false,
        )
        .await
        .unwrap()
    }

    async fn run_after_failed_image(server: &MockServer, db: &ClosableDb) -> ConversationAnswer {
        let github = mock_client(&server.uri());
        let env = FetchEnv {
            github: &github,
            auth: &auth(Arc::new(FixedToken)),
            db,
            sleeper: &RecordingSleeper::default(),
        };
        let fetches = ConversationFetches::default();
        super::fetch_conversation(&env, &fetches, "t1", Some(UPDATED), true)
            .await
            .unwrap()
    }

    /// Makes the stored copy look fetched `seconds` ago.
    fn age_stored_copy(db: &ClosableDb, seconds: i64) {
        let guard = lock_db(db);
        let conn = guard.as_ref().unwrap();
        let stored = conversations::get(conn, "t1").unwrap().unwrap();
        conversations::put(
            conn,
            "t1",
            &stored.fetched_for_updated_at,
            stored.format,
            &stored.payload_json,
            Timestamp::now().as_second() - seconds,
        )
        .unwrap();
    }

    #[tokio::test]
    async fn should_fetch_again_for_a_failed_image_only_when_the_stored_links_have_expired() {
        let server = MockServer::start().await;
        mount_page(
            &server,
            "IssueConversation",
            Value::Null,
            issue_page(vec![comment("IC_1")], None),
        )
        .await;
        let (_dir, db) = db_with_thread("Issue", UPDATED);
        run(&server, &db).await.unwrap();

        age_stored_copy(&db, 4 * 60);
        assert_eq!(
            run_after_failed_image(&server, &db).await,
            ConversationAnswer::Unchanged
        );
        assert_eq!(request_count(&server).await, 1);
        age_stored_copy(&db, 6 * 60);

        let reloaded = run_after_failed_image(&server, &db).await;
        assert!(
            matches!(reloaded, ConversationAnswer::Full { .. }),
            "{reloaded:?}"
        );
        assert_eq!(request_count(&server).await, 2);

        // The reload stamped its own time, so an image that stays broken asks no more.
        assert_eq!(
            run_after_failed_image(&server, &db).await,
            ConversationAnswer::Unchanged
        );
        assert_eq!(request_count(&server).await, 2);
    }

    #[tokio::test]
    async fn should_answer_unchanged_only_when_the_held_copy_is_the_current_stored_one() {
        let server = MockServer::start().await;
        mount_page(
            &server,
            "IssueConversation",
            Value::Null,
            issue_page(vec![comment("IC_1")], None),
        )
        .await;
        let (_dir, db) = db_with_thread("Issue", UPDATED);
        let first = run(&server, &db).await.unwrap();
        assert_eq!(request_count(&server).await, 1);

        assert_eq!(
            run_holding(&server, &db, Some(UPDATED)).await,
            ConversationAnswer::Unchanged
        );
        for held in [None, Some("2026-11-15T06:00:00Z")] {
            assert_eq!(
                run_holding(&server, &db, held).await,
                ConversationAnswer::Full {
                    conversation: Box::new(first.clone())
                }
            );
        }
        assert_eq!(request_count(&server).await, 1);
    }

    #[tokio::test]
    async fn should_show_an_edit_that_brought_no_notification_when_opened_again() {
        let server = MockServer::start().await;
        let (_dir, db) = db_with_thread("Issue", UPDATED);
        let body_of = |answer: ConversationAnswer| match answer {
            ConversationAnswer::Full { conversation } => match &conversation.items[1] {
                ConversationItem::Entry(entry) => entry.body_html.as_str().to_owned(),
                item => panic!("not a comment: {item:?}"),
            },
            ConversationAnswer::Unchanged => panic!("the edit was missed"),
        };
        let with_body = |body: &str| {
            let mut node = comment("IC_1");
            node["bodyHTML"] = json!(body);
            issue_page(vec![node], None)
        };
        let before = Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(200).set_body_json(with_body("<p>before</p>")))
            .mount_as_scoped(&server)
            .await;
        run(&server, &db).await.unwrap();
        drop(before);
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(200).set_body_json(with_body("<p>after</p>")))
            .mount(&server)
            .await;

        age_stored_copy(&db, 2 * 60);
        let answer = run_holding(&server, &db, Some(UPDATED)).await;

        assert_eq!(body_of(answer), "<p>after</p>");
    }

    #[tokio::test]
    async fn should_not_parse_the_stored_payload_to_answer_unchanged() {
        let server = MockServer::start().await;
        let (_dir, db) = db_with_thread("Issue", UPDATED);
        conversations::put(
            lock_db(&db).as_ref().unwrap(),
            "t1",
            UPDATED,
            CONVERSATION_FORMAT,
            "not json",
            0,
        )
        .unwrap();
        age_stored_copy(&db, 0);

        assert_eq!(
            run_holding(&server, &db, Some(UPDATED)).await,
            ConversationAnswer::Unchanged
        );
        assert_eq!(request_count(&server).await, 0);
    }

    #[tokio::test]
    async fn should_fetch_when_the_held_copy_matches_only_a_stale_stored_one() {
        let server = MockServer::start().await;
        mount_page(
            &server,
            "IssueConversation",
            Value::Null,
            issue_page(vec![comment("IC_1")], None),
        )
        .await;
        let (_dir, db) = db_with_thread("Issue", UPDATED);
        run(&server, &db).await.unwrap();
        let newer = "2026-11-17T06:00:00Z";
        set_updated_at(&db, newer);

        let answer = run_holding(&server, &db, Some(UPDATED)).await;

        let ConversationAnswer::Full { conversation } = answer else {
            panic!("a stale stored copy must be fetched again");
        };
        assert_eq!(conversation.fetched_for_updated_at, newer);
        assert_eq!(request_count(&server).await, 2);
    }

    #[tokio::test]
    async fn should_fetch_store_and_then_serve_from_the_cache_without_a_request() {
        let server = MockServer::start().await;
        mount_page(
            &server,
            "IssueConversation",
            Value::Null,
            issue_page(vec![comment("IC_1")], None),
        )
        .await;
        let (_dir, db) = db_with_thread("Issue", UPDATED);

        let first = run(&server, &db).await.unwrap();
        assert_eq!(first.items.len(), 2);
        assert_eq!(request_count(&server).await, 1);
        assert_eq!(cached(&db, "t1").unwrap(), Some(first.clone()));

        let second = run(&server, &db).await.unwrap();
        assert_eq!(second, first);
        assert_eq!(request_count(&server).await, 1);
    }

    #[tokio::test]
    async fn should_share_one_fetch_between_concurrent_calls_for_a_thread() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(
                json!({"operationName": "IssueConversation"}),
            ))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(issue_page(vec![comment("IC_1")], None))
                    .set_delay(Duration::from_millis(300)),
            )
            .mount(&server)
            .await;
        let (_dir, db) = db_with_thread("Issue", UPDATED);
        let github = mock_client(&server.uri());
        let auth = auth(Arc::new(FixedToken));
        let env = FetchEnv {
            github: &github,
            auth: &auth,
            db: &db,
            sleeper: &RecordingSleeper::default(),
        };
        let fetches = ConversationFetches::default();

        let (first, second) = tokio::join!(
            fetch_conversation(&env, &fetches, "t1"),
            fetch_conversation(&env, &fetches, "t1"),
        );

        let first = first.unwrap();
        assert_eq!(first.items.len(), 2);
        assert_eq!(second.unwrap(), first);
        assert_eq!(request_count(&server).await, 1);
        assert!(locked(&fetches.in_flight).is_empty());
    }

    #[tokio::test]
    async fn should_retry_a_shared_fetch_after_the_shared_request_fails() {
        let server = MockServer::start().await;
        mount_failures(
            &server,
            Value::Null,
            ResponseTemplate::new(502).set_delay(Duration::from_millis(300)),
            1,
        )
        .await;
        mount_page(
            &server,
            "IssueConversation",
            Value::Null,
            issue_page(vec![comment("IC_1")], None),
        )
        .await;
        let (_dir, db) = db_with_thread("Issue", UPDATED);
        let github = mock_client(&server.uri());
        let auth = auth(Arc::new(FixedToken));
        let env = FetchEnv {
            github: &github,
            auth: &auth,
            db: &db,
            sleeper: &RecordingSleeper::default(),
        };
        let fetches = ConversationFetches::default();

        let (first, second) = tokio::join!(
            fetch_conversation(&env, &fetches, "t1"),
            fetch_conversation(&env, &fetches, "t1"),
        );

        assert_eq!(first.unwrap_err(), ConversationError::ServerError);
        assert_eq!(second.unwrap_err(), ConversationError::ServerError);
        assert_eq!(request_count(&server).await, 1);
        assert!(locked(&fetches.in_flight).is_empty());

        let third = fetch_conversation(&env, &fetches, "t1").await.unwrap();
        assert_eq!(third.items.len(), 2);
        assert_eq!(request_count(&server).await, 2);
    }

    #[tokio::test]
    async fn should_remember_a_discussion_search_miss_until_updated_at_changes() {
        let server = MockServer::start().await;
        mount_find(&server, json!([])).await;
        let (_dir, db) = db_with_subject("Discussion", "Roadmap", None, None, UPDATED);
        let github = mock_client(&server.uri());
        let auth = auth(Arc::new(FixedToken));
        let env = FetchEnv {
            github: &github,
            auth: &auth,
            db: &db,
            sleeper: &RecordingSleeper::default(),
        };
        let fetches = ConversationFetches::default();

        for _ in 0..2 {
            assert_eq!(
                fetch_conversation(&env, &fetches, "t1").await.unwrap_err(),
                ConversationError::NotFound
            );
        }
        assert_eq!(request_count(&server).await, 1);

        set_updated_at(&db, "2026-11-16T07:00:00Z");
        assert_eq!(
            fetch_conversation(&env, &fetches, "t1").await.unwrap_err(),
            ConversationError::NotFound
        );
        assert_eq!(request_count(&server).await, 2);
    }

    async fn requests_to(server: &MockServer, request_path: &str) -> Vec<wiremock::Request> {
        server
            .received_requests()
            .await
            .unwrap()
            .into_iter()
            .filter(|request| request.url.path() == request_path)
            .collect()
    }

    /// Fetches with a stored OAuth token that GitHub refuses as `gho_old`.
    async fn run_with_refused_oauth_token(
        server: &MockServer,
        db: &ClosableDb,
    ) -> (
        Result<Conversation, ConversationError>,
        Arc<FileStore>,
        tempfile::TempDir,
        SessionStatus,
    ) {
        Mock::given(method("POST"))
            .and(path("/login/oauth/access_token"))
            .respond_with(ResponseTemplate::new(200).set_body_json(rotated_pair_reply()))
            .mount(server)
            .await;
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(header("authorization", "Bearer gho_old"))
            .respond_with(ResponseTemplate::new(401))
            .with_priority(1)
            .mount(server)
            .await;
        let dir = tempfile::tempdir().unwrap();
        let store = Arc::new(FileStore::in_dir(dir.path()));
        store.set(ACCOUNT_ID, &oauth_expiring_in(28_000)).unwrap();
        let auth = auth_at(
            &server.uri(),
            Arc::clone(&store) as Arc<dyn CredentialStore>,
        );
        let github = mock_client(&server.uri());
        let env = FetchEnv {
            github: &github,
            auth: &auth,
            db,
            sleeper: &TokioSleeper,
        };
        let result = fetch_conversation(&env, &ConversationFetches::default(), "t1").await;
        (result, store, dir, session_status(&auth).await)
    }

    #[tokio::test]
    async fn should_refresh_once_and_fetch_again_after_a_401_on_an_oauth_token() {
        let server = MockServer::start().await;
        let (_dir, db) = db_with_thread("Issue", UPDATED);
        mount_page(
            &server,
            "IssueConversation",
            Value::Null,
            issue_page(vec![comment("IC_1")], None),
        )
        .await;

        let (result, store, _store_dir, status) = run_with_refused_oauth_token(&server, &db).await;

        assert_eq!(result.unwrap().items.len(), 2);
        assert_eq!(status, SessionStatus::SignedIn);
        assert_eq!(
            requests_to(&server, "/login/oauth/access_token")
                .await
                .len(),
            1
        );
        assert_eq!(requests_to(&server, "/graphql").await.len(), 2);
        assert_eq!(
            store
                .get(ACCOUNT_ID)
                .unwrap()
                .unwrap()
                .exposed_access_token(),
            "gho_new"
        );
    }

    #[tokio::test]
    async fn should_show_the_sign_in_screen_without_a_loop_when_the_refreshed_token_also_gets_401()
    {
        let server = MockServer::start().await;
        let (_dir, db) = db_with_thread("Issue", UPDATED);
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .respond_with(ResponseTemplate::new(401))
            .mount(&server)
            .await;

        let (result, _store, _store_dir, status) = run_with_refused_oauth_token(&server, &db).await;

        assert_eq!(result.unwrap_err(), ConversationError::SessionEnded);
        assert_eq!(status, SessionStatus::TokenInvalid);
        assert_eq!(
            requests_to(&server, "/login/oauth/access_token")
                .await
                .len(),
            1
        );
        assert_eq!(requests_to(&server, "/graphql").await.len(), 2);
    }

    #[tokio::test]
    async fn should_end_the_session_when_a_token_without_a_refresh_token_gets_401() {
        let server = MockServer::start().await;
        let (_dir, db) = db_with_thread("Issue", UPDATED);
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .respond_with(ResponseTemplate::new(401))
            .mount(&server)
            .await;
        let dir = tempfile::tempdir().unwrap();
        let store = Arc::new(FileStore::in_dir(dir.path()));
        store
            .set(
                ACCOUNT_ID,
                &Credential::Pat {
                    token: SecretString::from("ghp_old"),
                },
            )
            .unwrap();
        let auth = auth_at(&server.uri(), store as Arc<dyn CredentialStore>);
        let github = mock_client(&server.uri());
        let env = FetchEnv {
            github: &github,
            auth: &auth,
            db: &db,
            sleeper: &TokioSleeper,
        };

        let result = fetch_conversation(&env, &ConversationFetches::default(), "t1").await;

        assert_eq!(result.unwrap_err(), ConversationError::SessionEnded);
        assert_eq!(session_status(&auth).await, SessionStatus::TokenInvalid);
        assert_eq!(requests_to(&server, "/graphql").await.len(), 1);
        assert!(
            requests_to(&server, "/login/oauth/access_token")
                .await
                .is_empty()
        );
    }

    #[tokio::test]
    async fn should_store_the_payload_as_camel_case_json_with_body_html() {
        let server = MockServer::start().await;
        mount_page(
            &server,
            "IssueConversation",
            Value::Null,
            issue_page(vec![], None),
        )
        .await;
        let (_dir, db) = db_with_thread("Issue", UPDATED);
        run(&server, &db).await.unwrap();
        let stored = {
            let guard = lock_db(&db);
            conversations::get(guard.as_ref().unwrap(), "t1")
                .unwrap()
                .unwrap()
        };
        assert_eq!(stored.fetched_for_updated_at, UPDATED);
        let payload: Value = serde_json::from_str(&stored.payload_json).unwrap();
        assert_eq!(payload["items"][0]["bodyHtml"], "<p>body</p>");
        assert_eq!(payload["threadId"], "t1");
    }

    #[tokio::test]
    async fn should_refetch_when_the_thread_updated_at_is_newer() {
        let server = MockServer::start().await;
        mount_page(
            &server,
            "IssueConversation",
            Value::Null,
            issue_page(vec![comment("IC_1")], None),
        )
        .await;
        let (_dir, db) = db_with_thread("Issue", UPDATED);
        run(&server, &db).await.unwrap();

        set_updated_at(&db, "2026-11-16T07:00:00Z");
        let refreshed = run(&server, &db).await.unwrap();

        assert_eq!(request_count(&server).await, 2);
        assert_eq!(refreshed.fetched_for_updated_at, "2026-11-16T07:00:00Z");
    }

    #[tokio::test]
    async fn should_concatenate_timeline_pages_in_order() {
        let server = MockServer::start().await;
        mount_page(
            &server,
            "IssueConversation",
            Value::Null,
            issue_page(vec![comment("IC_1"), comment("IC_2")], Some("c1")),
        )
        .await;
        mount_page(
            &server,
            "IssueConversation",
            json!("c1"),
            issue_page(vec![comment("IC_3")], Some("c2")),
        )
        .await;
        mount_page(
            &server,
            "IssueConversation",
            json!("c2"),
            issue_page(vec![comment("IC_4")], None),
        )
        .await;
        let (_dir, db) = db_with_thread("Issue", UPDATED);

        let conversation = run(&server, &db).await.unwrap();

        let ids: Vec<&str> = conversation
            .items
            .iter()
            .map(ConversationItem::id)
            .collect();
        assert_eq!(ids, ["post", "IC_1", "IC_2", "IC_3", "IC_4"]);
        assert_eq!(request_count(&server).await, 3);
    }

    fn with_errors(mut body: Value, errors: Value) -> Value {
        body["errors"] = errors;
        body
    }

    fn scoped_forbidden(index: usize) -> Value {
        json!([{
            "type": "FORBIDDEN",
            "path": ["repository", "issue", "timelineItems", "nodes", index, "source"],
            "message": "Resource protected by organization SAML enforcement.",
        }])
    }

    fn item_ids(conversation: &Conversation) -> Vec<&str> {
        conversation
            .items
            .iter()
            .map(ConversationItem::id)
            .collect()
    }

    #[tokio::test]
    async fn should_load_a_conversation_without_the_row_a_scoped_forbidden_error_hid() {
        let server = MockServer::start().await;
        mount_page(
            &server,
            "IssueConversation",
            Value::Null,
            with_errors(
                issue_page(vec![comment("IC_1"), Value::Null, comment("IC_2")], None),
                scoped_forbidden(1),
            ),
        )
        .await;
        let (_dir, db) = db_with_thread("Issue", UPDATED);

        let conversation = run(&server, &db).await.unwrap();

        assert_eq!(item_ids(&conversation), ["post", "IC_1", "IC_2"]);
    }

    #[tokio::test]
    async fn should_keep_earlier_pages_when_a_later_page_has_a_scoped_error() {
        let server = MockServer::start().await;
        mount_page(
            &server,
            "IssueConversation",
            Value::Null,
            issue_page(vec![comment("IC_1")], Some("c1")),
        )
        .await;
        mount_page(
            &server,
            "IssueConversation",
            json!("c1"),
            with_errors(
                issue_page(vec![Value::Null, comment("IC_2")], None),
                scoped_forbidden(0),
            ),
        )
        .await;
        let (_dir, db) = db_with_thread("Issue", UPDATED);

        let conversation = run(&server, &db).await.unwrap();

        assert_eq!(item_ids(&conversation), ["post", "IC_1", "IC_2"]);
    }

    #[tokio::test]
    async fn should_still_fail_when_an_error_is_not_a_scoped_forbidden_or_not_found() {
        let nodes = || vec![comment("IC_1"), Value::Null];
        let cases = [
            (
                "untyped error with a path",
                issue_page(nodes(), None),
                json!([{"message": "boom",
                    "path": ["repository", "issue", "timelineItems", "nodes", 1, "source"]}]),
                ConversationError::ServerError,
            ),
            (
                "typed error with no path",
                issue_page(nodes(), None),
                json!([{"type": "FORBIDDEN", "message": "No access"}]),
                ConversationError::Forbidden,
            ),
            (
                "null subject node",
                json!({"data": {"repository": {"issue": null}}}),
                scoped_forbidden(1),
                ConversationError::Forbidden,
            ),
        ];
        for (name, page, errors, expected) in cases {
            let server = MockServer::start().await;
            mount_page(
                &server,
                "IssueConversation",
                Value::Null,
                with_errors(page, errors),
            )
            .await;
            let (_dir, db) = db_with_thread("Issue", UPDATED);

            let error = run(&server, &db).await.unwrap_err();

            assert_eq!(error, expected, "{name}");
        }
    }

    async fn mount_failures(
        server: &MockServer,
        after: Value,
        response: ResponseTemplate,
        times: u64,
    ) {
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(json!({"variables": {"after": after}})))
            .respond_with(response)
            .up_to_n_times(times)
            .with_priority(1)
            .mount(server)
            .await;
    }

    fn timed_out() -> ResponseTemplate {
        ResponseTemplate::new(200).set_body_json(json!({"data": null, "errors": [{
            "message": "Something went wrong while executing your query. This may be the result of a timeout."
        }]}))
    }

    #[tokio::test]
    async fn should_retry_a_failed_page_once_without_refetching_earlier_pages() {
        for failure in [ResponseTemplate::new(502), timed_out()] {
            let server = MockServer::start().await;
            mount_page(
                &server,
                "IssueConversation",
                Value::Null,
                issue_page(vec![comment("IC_1")], Some("c1")),
            )
            .await;
            mount_page(
                &server,
                "IssueConversation",
                json!("c1"),
                issue_page(vec![comment("IC_2")], None),
            )
            .await;
            mount_failures(&server, json!("c1"), failure, 1).await;
            let (_dir, db) = db_with_thread("Issue", UPDATED);
            let sleeper = RecordingSleeper::default();

            let conversation = run_waiting(&server, &db, &sleeper).await.unwrap();

            let ids: Vec<&str> = conversation
                .items
                .iter()
                .map(ConversationItem::id)
                .collect();
            assert_eq!(ids, ["post", "IC_1", "IC_2"]);
            assert_eq!(request_count(&server).await, 3);
            let waits = sleeper.waits.lock().unwrap();
            assert_eq!(waits.len(), 1);
            assert!(
                (Duration::from_millis(1600)..=Duration::from_millis(2400)).contains(&waits[0]),
                "{:?}",
                waits[0]
            );
        }
    }

    #[tokio::test]
    async fn should_not_resend_a_failed_first_page() {
        for failure in [ResponseTemplate::new(502), timed_out()] {
            let server = MockServer::start().await;
            mount_failures(&server, Value::Null, failure, 1).await;
            mount_page(
                &server,
                "IssueConversation",
                Value::Null,
                issue_page(vec![comment("IC_1")], None),
            )
            .await;
            let (_dir, db) = db_with_thread("Issue", UPDATED);
            let sleeper = RecordingSleeper::default();

            assert_eq!(
                run_waiting(&server, &db, &sleeper).await.unwrap_err(),
                ConversationError::ServerError
            );
            assert_eq!(request_count(&server).await, 1);
            assert!(sleeper.waits.lock().unwrap().is_empty());
        }
    }

    #[tokio::test]
    async fn should_fail_when_the_retry_of_a_page_fails_too() {
        let server = MockServer::start().await;
        mount_page(
            &server,
            "IssueConversation",
            Value::Null,
            issue_page(vec![comment("IC_1")], Some("c1")),
        )
        .await;
        mount_failures(&server, json!("c1"), ResponseTemplate::new(502), 2).await;
        let (_dir, db) = db_with_thread("Issue", UPDATED);

        assert_eq!(
            run(&server, &db).await.unwrap_err(),
            ConversationError::ServerError
        );
        assert_eq!(request_count(&server).await, 3);
    }

    #[tokio::test]
    async fn should_not_retry_an_answer_that_a_second_try_cannot_change() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "data": {"repository": {"issue": null}},
                "errors": [{"type": "NOT_FOUND", "message": "Could not resolve"}],
            })))
            .mount(&server)
            .await;
        let (_dir, db) = db_with_thread("Issue", UPDATED);

        assert_eq!(
            run(&server, &db).await.unwrap_err(),
            ConversationError::NotFound
        );
        assert_eq!(request_count(&server).await, 1);
    }

    #[tokio::test]
    async fn should_fetch_a_pull_request_with_its_query() {
        let server = MockServer::start().await;
        mount_page(
            &server,
            "PullRequestConversation",
            Value::Null,
            json!({"data": {"repository": {"pullRequest": {
                "id": "PR_1", "title": "Fix", "number": 7, "state": "MERGED", "isDraft": false, "merged": true,
                "url": "https://github.com/o/r/pull/7", "bodyHTML": "<p>x</p>",
                "createdAt": "2026-11-14T09:00:00Z", "updatedAt": "2026-11-15T10:05:00Z",
                "author": {"login": "carol", "avatarUrl": "https://a/carol"},
                "headRefName": "fix", "headRefOid": "abc",
                "headRef": {"id": "REF_1", "name": "fix", "target": {"oid": "abc"}},
                "headRepository": {"nameWithOwner": "o/r", "viewerPermission": "WRITE", "defaultBranchRef": {"name": "main"}},
                "projectEvents": {"filteredCount": 0},
                "timelineItems": {
                    "pageInfo": {"hasNextPage": false, "endCursor": null},
                    "nodes": [{
                        "__typename": "PullRequestReview", "id": "review", "state": "COMMENTED",
                        "bodyHTML": "", "createdAt": "2026-11-15T10:00:00Z",
                        "comments": {"nodes": [{
                            "id": "comment", "path": "src/a.rs", "bodyHTML": "<p>Change this</p>",
                            "diffHunk": "@@ -1 +1 @@\n-old\n+new",
                            "createdAt": "2026-11-15T10:00:00Z"
                        }]}
                    }],
                },
            }}}}),
        )
        .await;
        // The reply is in the thread alone: GitHub leaves a review that holds only a reply out of the timeline.
        mount_page(
            &server,
            "PullRequestReviewThreads",
            Value::Null,
            json!({"data": {"repository": {"pullRequest": {"reviewThreads": {
                "pageInfo": {"hasNextPage": false, "endCursor": null},
                "nodes": [{"comments": {"nodes": [
                    {"id": "comment", "bodyHTML": "<p>Change this</p>", "createdAt": "2026-11-15T10:00:00Z"},
                    {"id": "reply", "bodyHTML": "<p>Done</p>", "createdAt": "2026-11-15T10:05:00Z"},
                ]}}],
            }}}}}),
        )
        .await;
        let (_dir, db) = db_with_thread("PullRequest", UPDATED);

        let conversation = run(&server, &db).await.unwrap();

        assert_eq!(conversation.kind, ConversationKind::PullRequest);
        assert_eq!(conversation.branch.as_ref().unwrap().ref_id, "REF_1");
        let ConversationItem::Entry(review) = &conversation.items[1] else {
            panic!("expected review")
        };
        let ConversationItem::Entry(comment) = &review.children[0] else {
            panic!("expected comment")
        };
        assert_eq!(
            comment.diff_hunk.as_deref(),
            Some("@@ -1 +1 @@\n-old\n+new")
        );
        let replies: Vec<&str> = comment.children.iter().map(ConversationItem::id).collect();
        assert_eq!(replies, ["reply"]);
        let requests = requests_to(&server, "/graphql").await;
        let body: Value = serde_json::from_slice(&requests[0].body).unwrap();
        assert!(body["query"].as_str().unwrap().contains("diffHunk"));

        // A row an older normalizer wrote is not served, and a fetch replaces it.
        {
            let db = lock_db(&db);
            let payload = serde_json::to_string(&conversation).unwrap();
            conversations::put(db.as_ref().unwrap(), "t1", UPDATED, 0, &payload, 0).unwrap();
        }
        assert_eq!(run(&server, &db).await.unwrap(), conversation);
        assert_eq!(run(&server, &db).await.unwrap(), conversation);
        // Two fetches, each one timeline request and one review threads request.
        assert_eq!(request_count(&server).await, 4);
    }

    #[tokio::test]
    async fn should_show_a_conversation_whose_replies_failed_and_not_store_it() {
        // (status of the replies request, times it is sent, whether the conversation still shows)
        for (status, sent, shows) in [(502, 2, true), (403, 1, true), (401, 1, false)] {
            let server = MockServer::start().await;
            mount_page(
                &server,
                "PullRequestConversation",
                Value::Null,
                json!({"data": {"repository": {"pullRequest": {
                    "id": "PR_1", "title": "Fix", "number": 7, "state": "OPEN", "isDraft": false, "merged": false,
                    "url": "https://github.com/o/r/pull/7", "bodyHTML": "<p>x</p>",
                    "createdAt": "2026-11-14T09:00:00Z", "updatedAt": "2026-11-15T10:05:00Z",
                    "author": {"login": "carol", "avatarUrl": "https://a/carol"},
                    "headRefName": "fix", "headRefOid": "abc",
                    "headRef": {"id": "REF_1", "name": "fix", "target": {"oid": "abc"}},
                    "headRepository": {"nameWithOwner": "o/r", "viewerPermission": "WRITE", "defaultBranchRef": {"name": "main"}},
                    "projectEvents": {"filteredCount": 0},
                    "timelineItems": {
                        "pageInfo": {"hasNextPage": false, "endCursor": null},
                        "nodes": [{
                            "__typename": "PullRequestReview", "id": "review", "state": "COMMENTED",
                            "bodyHTML": "", "createdAt": "2026-11-15T10:00:00Z",
                            "comments": {"nodes": [{"id": "comment", "bodyHTML": "<p>Change this</p>"}]}
                        }],
                    },
                }}}}),
            )
            .await;
            Mock::given(method("POST"))
                .and(path("/graphql"))
                .and(body_partial_json(
                    json!({"operationName": "PullRequestReviewThreads"}),
                ))
                .respond_with(ResponseTemplate::new(status))
                .expect(sent)
                .mount(&server)
                .await;
            let (_dir, db) = db_with_thread("PullRequest", UPDATED);

            let result = run(&server, &db).await;

            if shows {
                let conversation = result.unwrap();
                assert!(conversation.replies_missing, "{status}");
                assert_eq!(conversation.items[1].id(), "review", "{status}");
            } else {
                assert_eq!(result, Err(ConversationError::SessionEnded), "{status}");
            }
            assert_eq!(cached(&db, "t1").unwrap(), None, "{status}");
            server.verify().await;
        }
    }

    #[tokio::test]
    async fn should_map_graphql_and_transport_errors() {
        let cases: [(Value, ConversationError); 5] = [
            (
                json!({"data": {"repository": {"issue": null}},
                       "errors": [{"type": "FORBIDDEN", "message": "Resource not accessible"}]}),
                ConversationError::Forbidden,
            ),
            (
                json!({"data": {"repository": {"issue": null}},
                       "errors": [{"type": "NOT_FOUND", "message": "Could not resolve"}]}),
                ConversationError::NotFound,
            ),
            (
                json!({"data": {"repository": null}}),
                ConversationError::NotFound,
            ),
            (
                json!({"data": null, "errors": [{"type": "INSUFFICIENT_SCOPES", "message": "Resource not accessible"}]}),
                other(REASON_GENERIC),
            ),
            (
                json!({"data": null, "errors": [{"message": "secret internal detail"}]}),
                ConversationError::ServerError,
            ),
        ];
        for (body, expected) in cases {
            let server = MockServer::start().await;
            Mock::given(method("POST"))
                .respond_with(ResponseTemplate::new(200).set_body_json(body))
                .mount(&server)
                .await;
            let (_dir, db) = db_with_thread("Issue", UPDATED);
            assert_eq!(run(&server, &db).await.unwrap_err(), expected);
            assert_eq!(cached(&db, "t1").unwrap(), None);
        }
    }

    struct FixedCredential(Credential);

    impl CredentialStore for FixedCredential {
        fn get(&self, _: i64) -> Result<Option<Credential>, CredentialError> {
            Ok(Some(self.0.clone()))
        }
        fn set(&self, _: i64, _: &Credential) -> Result<(), CredentialError> {
            Ok(())
        }
        fn delete(&self, _: i64) -> Result<(), CredentialError> {
            Ok(())
        }
    }

    const RESTRICTED_MESSAGE: &str = "Although you appear to have the correct authorization credentials, the `acme-org` organization has enabled OAuth App access restrictions, meaning that data access to third-parties is limited.";

    async fn run_with(
        server: &MockServer,
        db: &ClosableDb,
        credential: Credential,
    ) -> Result<Conversation, ConversationError> {
        let github = mock_client(&server.uri());
        let env = FetchEnv {
            github: &github,
            auth: &auth(Arc::new(FixedCredential(credential))),
            db,
            sleeper: &TokioSleeper,
        };
        fetch_conversation(&env, &ConversationFetches::default(), "t1").await
    }

    fn graphql_forbidden(message: &str) -> Value {
        json!({"data": {"repository": {"issue": null}},
               "errors": [{"type": "FORBIDDEN", "message": message}]})
    }

    async fn mount_graphql(server: &MockServer, body: Value) {
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(200).set_body_json(body))
            .mount(server)
            .await;
    }

    async fn mount_rest_403(server: &MockServer, message: &str) {
        Mock::given(method("GET"))
            .respond_with(ResponseTemplate::new(403).set_body_json(json!({"message": message})))
            .mount(server)
            .await;
    }

    #[tokio::test]
    async fn should_report_restricted_with_the_org_for_a_graphql_forbidden_on_an_oauth_token() {
        let server = MockServer::start().await;
        mount_graphql(&server, graphql_forbidden(RESTRICTED_MESSAGE)).await;
        let (_dir, db) = db_with_thread("Issue", UPDATED);

        let error = run_with(&server, &db, oauth_expiring_in(28_000))
            .await
            .unwrap_err();

        assert_eq!(
            error,
            ConversationError::Restricted {
                org: Some("acme-org".to_owned())
            }
        );
    }

    #[tokio::test]
    async fn should_report_restricted_for_a_rest_403_on_an_oauth_token() {
        let server = MockServer::start().await;
        mount_rest_403(&server, RESTRICTED_MESSAGE).await;
        let (_dir, db) = release_row();

        let error = run_with(&server, &db, oauth_expiring_in(28_000))
            .await
            .unwrap_err();

        assert_eq!(
            error,
            ConversationError::Restricted {
                org: Some("acme-org".to_owned())
            }
        );
    }

    #[tokio::test]
    async fn should_match_the_restriction_text_case_insensitively_and_allow_a_missing_org() {
        let server = MockServer::start().await;
        mount_rest_403(&server, "this org enabled oauth app ACCESS restrictions.").await;
        let (_dir, db) = release_row();

        let error = run_with(&server, &db, oauth_expiring_in(28_000))
            .await
            .unwrap_err();

        assert_eq!(error, ConversationError::Restricted { org: None });
    }

    #[tokio::test]
    async fn should_not_report_restricted_for_a_personal_access_token() {
        let server = MockServer::start().await;
        mount_graphql(&server, graphql_forbidden(RESTRICTED_MESSAGE)).await;
        let (_dir, db) = db_with_thread("Issue", UPDATED);

        let error = run_with(&server, &db, Credential::pat("ghp_mock"))
            .await
            .unwrap_err();

        assert_eq!(error, ConversationError::Forbidden);
    }

    #[tokio::test]
    async fn should_keep_an_unrelated_403_as_forbidden_on_an_oauth_token() {
        let server = MockServer::start().await;
        mount_rest_403(&server, "Resource not accessible by integration").await;
        let (_dir, db) = release_row();

        let error = run_with(&server, &db, oauth_expiring_in(28_000))
            .await
            .unwrap_err();

        assert_eq!(error, ConversationError::Forbidden);
    }

    #[test]
    fn should_drop_a_quoted_name_that_is_not_an_org_login() {
        assert_eq!(org_in_message("the `a b` organization"), None);
        assert_eq!(org_in_message("the `` organization"), None);
        assert_eq!(org_in_message("no quotes here"), None);
        assert_eq!(
            org_in_message("the `acme-inc` organization"),
            Some("acme-inc".to_owned())
        );
    }

    #[tokio::test]
    async fn should_report_offline_when_the_server_is_unreachable() {
        let github = mock_client("http://127.0.0.1:1");
        let (_dir, db) = db_with_thread("Issue", UPDATED);
        let env = FetchEnv {
            github: &github,
            auth: &auth(Arc::new(FixedToken)),
            db: &db,
            sleeper: &TokioSleeper,
        };
        assert_eq!(
            fetch_conversation(&env, &ConversationFetches::default(), "t1")
                .await
                .unwrap_err(),
            ConversationError::Offline
        );
    }

    #[tokio::test]
    async fn should_return_none_without_a_request_for_other_types() {
        let server = MockServer::start().await;
        let (_dir, db) = db_with_thread("RepositoryInvitation", UPDATED);

        let conversation = run(&server, &db).await.unwrap();

        assert_eq!(conversation.kind, ConversationKind::None);
        assert_eq!(conversation.title, "Title");
        assert!(conversation.items.is_empty());
        assert_eq!(conversation.html_url, "https://github.com/o/r");
        assert_eq!(request_count(&server).await, 0);
    }

    const CI_TITLE: &str = "CI workflow run failed for feat/login-form branch";
    const CI_NOTIFIED: &str = "2026-12-04T13:00:14Z";

    fn ci_run_json(id: i64, html_url: &str) -> Value {
        json!({
            "id": id, "name": "CI", "head_branch": "feat/login-form",
            "conclusion": "failure", "updated_at": "2026-12-04T12:59:52Z", "run_attempt": 1,
            "triggering_actor": {"login": "octo"}, "run_number": 142, "html_url": html_url,
            "head_sha": "a1b2c3d",
            "head_commit": {"message": "fix: handle empty list\n\nlong body"},
            "run_started_at": "2026-12-04T12:59:26Z", "event": "push",
        })
    }

    async fn mount_ci_runs(server: &MockServer, runs: Vec<Value>) {
        Mock::given(method("GET"))
            .and(path("/repos/o/r/actions/runs"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(json!({"total_count": runs.len(), "workflow_runs": runs})),
            )
            .mount(server)
            .await;
    }

    async fn mount_ci_jobs(server: &MockServer, run_id: i64, body: Value) {
        Mock::given(method("GET"))
            .and(path(format!(
                "/repos/o/r/actions/runs/{run_id}/attempts/1/jobs"
            )))
            .respond_with(ResponseTemplate::new(200).set_body_json(body))
            .mount(server)
            .await;
    }

    fn ci_thread(title: &str) -> (tempfile::TempDir, ClosableDb) {
        db_with_subject("CheckSuite", title, None, None, CI_NOTIFIED)
    }

    fn found_run_url() -> &'static str {
        "https://github.com/o/r/actions/runs/30000000001"
    }

    fn jobs_body() -> Value {
        json!({"total_count": 142, "jobs": [
            {"name": "CI / lint", "conclusion": "success", "started_at": "2026-12-04T12:59:27Z",
             "completed_at": "2026-12-04T13:01:03Z",
             "html_url": "https://github.com/o/r/actions/runs/30000000001/job/1", "steps": []},
            {"name": "CI / test", "conclusion": "failure", "started_at": "2026-12-04T12:59:27Z",
             "completed_at": "2026-12-04T12:59:37Z",
             "html_url": "https://github.com/o/r/actions/runs/30000000001/job/2",
             "steps": [
                {"name": "Set up job", "conclusion": "success"},
                {"name": "Run tests", "conclusion": "failure"},
                {"name": "Later failure", "conclusion": "failure"},
             ]},
            {"name": "CI / deploy", "conclusion": "skipped", "started_at": null,
             "completed_at": null,
             "html_url": "https://github.com/o/r/actions/runs/30000000001/job/3"},
            {"name": "CI / odd", "conclusion": "some_future_value", "started_at": null,
             "completed_at": null,
             "html_url": "https://github.com/o/r/actions/runs/30000000001/job/4"},
        ]})
    }

    #[tokio::test]
    async fn should_fetch_the_matching_run_and_its_jobs_and_cache_the_result() {
        let server = MockServer::start().await;
        mount_ci_runs(
            &server,
            vec![
                ci_run_json(30000000001, found_run_url()),
                // A run by someone else on the same branch must not match.
                json!({"id": 5, "name": "CI", "head_branch": "feat/login-form",
                    "conclusion": "failure", "updated_at": "2026-12-04T12:59:52Z", "run_attempt": 1,
                    "triggering_actor": {"login": "other"}, "run_number": 1,
                    "html_url": "https://github.com/o/r/actions/runs/5", "head_sha": "x",
                    "event": "push"}),
            ],
        )
        .await;
        mount_ci_jobs(&server, 30000000001, jobs_body()).await;
        let (_dir, db) = ci_thread(CI_TITLE);

        let conversation = run(&server, &db).await.unwrap();

        assert_eq!(conversation.kind, ConversationKind::CiRun);
        assert_eq!(conversation.title, CI_TITLE);
        assert!(conversation.items.is_empty());
        assert_eq!(conversation.number, None);
        assert_eq!(conversation.state, None);
        assert_eq!(conversation.html_url, found_run_url());
        let ci = conversation.ci_run.clone().unwrap();
        assert_eq!(ci.workflow_name, "CI");
        assert_eq!(ci.branch, "feat/login-form");
        assert_eq!(ci.outcome, CiRunOutcome::Failure);
        assert_eq!(
            ci.runs_url,
            "https://github.com/o/r/actions?query=branch%3Afeat%2Flogin-form+is%3Afailure"
        );
        let CiRunResult::Found(details) = ci.result else {
            panic!("expected a found run");
        };
        assert_eq!(details.run_number, 142);
        assert_eq!(details.html_url, found_run_url());
        assert_eq!(details.head_sha, "a1b2c3d");
        assert_eq!(details.commit_headline, "fix: handle empty list");
        assert_eq!(details.started_at.as_deref(), Some("2026-12-04T12:59:26Z"));
        assert_eq!(details.total_jobs, 142);
        let jobs: Vec<_> = details
            .jobs
            .iter()
            .map(|job| {
                (
                    job.name.as_str(),
                    job.conclusion,
                    job.failed_step.as_deref(),
                )
            })
            .collect();
        assert_eq!(
            jobs,
            [
                ("CI / lint", Some(CiConclusion::Success), None),
                ("CI / test", Some(CiConclusion::Failure), Some("Run tests")),
                ("CI / deploy", Some(CiConclusion::Skipped), None),
                ("CI / odd", None, None),
            ]
        );
        assert_eq!(
            details.jobs[1].html_url,
            "https://github.com/o/r/actions/runs/30000000001/job/2"
        );
        assert_eq!(
            details.jobs[0].completed_at.as_deref(),
            Some("2026-12-04T13:01:03Z")
        );

        let runs_requests = requests_to(&server, "/repos/o/r/actions/runs").await;
        assert_eq!(runs_requests.len(), 1);
        let query: std::collections::HashMap<_, _> = runs_requests[0]
            .url
            .query_pairs()
            .map(|(key, value)| (key.into_owned(), value.into_owned()))
            .collect();
        assert_eq!(query["branch"], "feat/login-form");
        assert_eq!(query["status"], "completed");
        assert_eq!(query["per_page"], "30");
        assert_eq!(request_count(&server).await, 2);

        let second = run(&server, &db).await.unwrap();
        assert_eq!(second, conversation);
        assert_eq!(request_count(&server).await, 2);
    }

    #[tokio::test]
    async fn should_fetch_the_jobs_of_the_attempt_a_rerun_title_names() {
        let server = MockServer::start().await;
        let mut rerun = ci_run_json(30000000001, found_run_url());
        rerun["run_attempt"] = json!(2);
        mount_ci_runs(&server, vec![rerun]).await;
        Mock::given(method("GET"))
            .and(path("/repos/o/r/actions/runs/30000000001/attempts/2/jobs"))
            .respond_with(ResponseTemplate::new(200).set_body_json(jobs_body()))
            .mount(&server)
            .await;
        let (_dir, db) = ci_thread("CI workflow run, Attempt #2 failed for feat/login-form branch");

        let conversation = run(&server, &db).await.unwrap();

        let CiRunResult::Found(details) = conversation.ci_run.unwrap().result else {
            panic!("expected a found run");
        };
        assert_eq!(details.jobs.len(), 4);
    }

    #[tokio::test]
    async fn should_send_no_jobs_request_when_runs_are_ambiguous_or_missing() {
        let two = vec![
            ci_run_json(1, "https://github.com/o/r/actions/runs/1"),
            ci_run_json(2, "https://github.com/o/r/actions/runs/2"),
        ];
        let cases = [
            (two, CiRunResult::Ambiguous),
            (Vec::new(), CiRunResult::NoMatch),
        ];
        for (runs, expected) in cases {
            let server = MockServer::start().await;
            mount_ci_runs(&server, runs).await;
            let (_dir, db) = ci_thread(CI_TITLE);

            let conversation = run(&server, &db).await.unwrap();

            let ci = conversation.ci_run.unwrap();
            assert_eq!(ci.result, expected);
            assert_eq!(conversation.html_url, ci.runs_url);
            assert_eq!(request_count(&server).await, 1);
        }
    }

    #[tokio::test]
    async fn should_send_no_request_for_a_ci_title_it_cannot_read() {
        let server = MockServer::start().await;
        let (_dir, db) = ci_thread("Tests workflow run cancelled");

        let conversation = run(&server, &db).await.unwrap();

        assert_eq!(conversation.kind, ConversationKind::None);
        assert_eq!(conversation.ci_run, None);
        assert_eq!(request_count(&server).await, 0);
        assert_eq!(cached(&db, "t1").unwrap(), None);
    }

    #[tokio::test]
    async fn should_refuse_a_run_or_job_link_outside_github() {
        let foreign_run = ci_run_json(30000000001, "https://evil.example/o/r/actions/runs/1");
        let server = MockServer::start().await;
        mount_ci_runs(&server, vec![foreign_run]).await;
        mount_ci_jobs(&server, 30000000001, jobs_body()).await;
        let (_dir, db) = ci_thread(CI_TITLE);
        assert_eq!(run(&server, &db).await.unwrap_err(), other(REASON_GENERIC));
        assert_eq!(cached(&db, "t1").unwrap(), None);

        let server = MockServer::start().await;
        mount_ci_runs(&server, vec![ci_run_json(30000000001, found_run_url())]).await;
        mount_ci_jobs(
            &server,
            30000000001,
            json!({"total_count": 1, "jobs": [{
                "name": "CI / test", "conclusion": "failure",
                "html_url": "https://evil.example/job/1",
            }]}),
        )
        .await;
        let (_dir, db) = ci_thread(CI_TITLE);
        assert_eq!(run(&server, &db).await.unwrap_err(), other(REASON_GENERIC));
        assert_eq!(cached(&db, "t1").unwrap(), None);
    }

    /// Stores what the link step stores for a CI thread looked up at `checked_for`.
    fn store_link(db: &ClosableDb, ci_match: Option<&CiMatch>, checked_for: &str) {
        threads::store_ci_link(
            lock_db(db).as_ref().unwrap(),
            "t1",
            Some(CiRunOutcome::Failure),
            ci_match,
            false,
            None,
            checked_for,
        )
        .unwrap();
    }

    #[tokio::test]
    async fn should_fetch_the_pull_request_of_a_ci_thread_once_while_nothing_changes() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(json!({
                "operationName": "PullRequestConversation",
                "variables": {"owner": "o", "name": "r", "number": 7},
            })))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "data": {"repository": {"pullRequest": {
                    "id": "PR_1", "title": "Fix", "number": 7, "state": "OPEN", "isDraft": false,
                    "merged": false, "url": "https://github.com/o/r/pull/7", "bodyHTML": "",
                    "projectEvents": {"filteredCount": 0},
                    "createdAt": "2026-12-04T10:00:00Z", "updatedAt": "2026-12-04T12:00:00Z",
                    "author": null, "headRefName": "fix",
                    "headRefOid": "abc", "headRef": null, "headRepository": null,
                    "timelineItems": {
                        "pageInfo": {"hasNextPage": false, "endCursor": null}, "nodes": [],
                    },
                }}},
            })))
            .mount(&server)
            .await;
        let (_dir, db) = ci_thread(CI_TITLE);
        threads::store_ci_link(
            lock_db(&db).as_ref().unwrap(),
            "t1",
            Some(CiRunOutcome::Failure),
            Some(&stored_run()),
            true,
            Some(&linked_pull_request(7, "Fix")),
            CI_NOTIFIED,
        )
        .unwrap();

        for _ in 1..=2 {
            let conversation = run(&server, &db).await.unwrap();

            assert_eq!(conversation.kind, ConversationKind::PullRequest);
            assert_eq!(conversation.html_url, "https://github.com/o/r/pull/7");
            assert_eq!(request_count(&server).await, 1);
        }
    }

    /// GitHub's answer for pull request 7, changed last at `updated_at`, with the fields that both
    /// the conversation and the checks query read.
    fn pull_request_body(updated_at: &str, next: Option<&str>) -> Value {
        json!({"data": {"repository": {"pullRequest": {
            "id": "PR_1", "title": "Fix", "number": 7, "state": "OPEN", "isDraft": false,
            "merged": false, "mergeable": "MERGEABLE", "statusCheckRollup": null,
            "url": "https://github.com/o/r/pull/7", "bodyHTML": "", "author": null,
            "projectEvents": {"filteredCount": 0}, "createdAt": "2026-11-14T09:00:00Z",
            "updatedAt": updated_at, "headRefName": "fix", "headRefOid": "abc",
            "headRef": null, "headRepository": null,
            "timelineItems": {
                "pageInfo": {"hasNextPage": next.is_some(), "endCursor": next}, "nodes": [],
            },
        }}}})
    }

    /// A pull request that GitHub changed last at the time in `updated_at`.
    async fn mount_pull_request(server: &MockServer, updated_at: Arc<Mutex<&'static str>>) {
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .respond_with(move |_: &wiremock::Request| {
                ResponseTemplate::new(200)
                    .set_body_json(pull_request_body(*updated_at.lock().unwrap(), None))
            })
            .mount(server)
            .await;
    }

    const RUN_FAILED: &str = "2026-11-16T07:00:00Z";

    /// The user's pull request `t1`, updated at `UPDATED`, whose row a failed run moved to
    /// `RUN_FAILED`.
    fn db_with_pull_request_row() -> (tempfile::TempDir, ClosableDb) {
        let (dir, db) = db_with_thread("PullRequest", UPDATED);
        lock_db(&db)
            .as_ref()
            .unwrap()
            .execute_batch(&format!(
                "UPDATE thread SET activity_at = updated_at;
                 INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                    repo_html_url, subject_type, subject_title, reason, unread_remote, updated_at,
                    activity_at, ci_pr_number, ci_pr_checked_for, ci_outcome)
                 VALUES ('run', 'o/r', 'o', 'r', 0, 'https://github.com/o/r', 'CheckSuite',
                    'CI workflow run failed for fix branch', 'ci_activity', 1, '{RUN_FAILED}',
                    '{RUN_FAILED}', 7, '{RUN_FAILED}', 'failure');"
            ))
            .unwrap();
        (dir, db)
    }

    async fn run_checks(server: &MockServer, db: &ClosableDb) -> bool {
        let github = mock_client(&server.uri());
        let env = FetchEnv {
            github: &github,
            auth: &auth(Arc::new(FixedToken)),
            db,
            sleeper: &RecordingSleeper::default(),
        };
        crate::conversation::checks::fetch_pr_checks(&env, "t1")
            .await
            .unwrap()
            .conversation_outdated
    }

    async fn conversation_requests(server: &MockServer) -> usize {
        requests_to(server, "/graphql")
            .await
            .iter()
            .filter(|request| {
                let body: Value = serde_json::from_slice(&request.body).unwrap();
                body["operationName"] == "PullRequestConversation"
            })
            .count()
    }

    #[tokio::test]
    async fn should_load_a_pull_request_again_once_after_a_change_that_brought_no_notification() {
        let server = MockServer::start().await;
        let changed_at = Arc::new(Mutex::new(UPDATED));
        mount_pull_request(&server, Arc::clone(&changed_at)).await;
        let (_dir, db) = db_with_pull_request_row();

        for open in 1..=2 {
            let conversation = run(&server, &db).await.unwrap();
            assert_eq!(conversation.fetched_for_updated_at, RUN_FAILED);
            assert!(!run_checks(&server, &db).await, "open {open}");
            assert_eq!(conversation_requests(&server).await, 1, "open {open}");
        }

        *changed_at.lock().unwrap() = "2026-11-16T08:00:00Z";
        run(&server, &db).await.unwrap();
        assert_eq!(conversation_requests(&server).await, 1);
        assert!(run_checks(&server, &db).await);
        for _ in 1..=2 {
            run(&server, &db).await.unwrap();
            assert!(!run_checks(&server, &db).await);
        }
        assert_eq!(conversation_requests(&server).await, 2);
    }

    #[tokio::test]
    async fn should_read_the_checks_without_the_stack_only_after_a_scope_error() {
        for (error_type, loads, requests) in
            [("INSUFFICIENT_SCOPES", true, 2), ("INTERNAL", false, 1)]
        {
            let server = MockServer::start().await;
            Mock::given(method("POST"))
                .and(body_string_contains("stack {"))
                .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                    "data": null,
                    "errors": [{"type": error_type, "message": "The 'stack' field was refused"}],
                })))
                .with_priority(1)
                .mount(&server)
                .await;
            mount_pull_request(&server, Arc::new(Mutex::new(UPDATED))).await;
            let (_dir, db) = db_with_thread("PullRequest", UPDATED);
            let github = mock_client(&server.uri());
            let env = FetchEnv {
                github: &github,
                auth: &auth(Arc::new(FixedToken)),
                db: &db,
                sleeper: &RecordingSleeper::default(),
            };

            let answer = crate::conversation::checks::fetch_pr_checks(&env, "t1").await;

            assert_eq!(
                answer.map(|checks| checks.head_ref_oid).ok().as_deref(),
                loads.then_some("abc"),
                "{error_type}"
            );
            assert_eq!(request_count(&server).await, requests, "{error_type}");
        }
    }

    #[tokio::test]
    async fn should_not_call_a_conversation_outdated_while_no_current_copy_is_saved() {
        let server = MockServer::start().await;
        mount_pull_request(&server, Arc::new(Mutex::new("2026-11-16T08:00:00Z"))).await;
        let (_dir, db) = db_with_pull_request_row();

        assert!(!run_checks(&server, &db).await, "nothing saved");

        conversations::put_fetched(
            lock_db(&db).as_ref().unwrap(),
            "t1",
            UPDATED,
            CONVERSATION_FORMAT,
            "{}",
            0,
            Some(UPDATED),
        )
        .unwrap();
        assert!(
            !run_checks(&server, &db).await,
            "saved before the row moved"
        );
    }

    #[tokio::test]
    async fn should_date_a_paged_pull_request_by_its_first_page() {
        let server = MockServer::start().await;
        for (after, updated_at, next) in [
            (Value::Null, UPDATED, Some("c1")),
            (json!("c1"), "2026-11-16T08:00:00Z", None),
        ] {
            mount_page(
                &server,
                "PullRequestConversation",
                after,
                pull_request_body(updated_at, next),
            )
            .await;
        }
        let (_dir, db) = db_with_pull_request_row();

        run(&server, &db).await.unwrap();

        let stored = conversations::get(lock_db(&db).as_ref().unwrap(), "t1")
            .unwrap()
            .unwrap();
        assert_eq!(stored.pull_request_updated_at.as_deref(), Some(UPDATED));
    }

    fn stored_run() -> CiMatch {
        CiMatch::One(MatchedRun {
            id: 30000000001,
            run_number: 142,
            html_url: found_run_url().to_owned(),
            head_sha: "a1b2c3d".to_owned(),
            commit_headline: "fix: handle empty list".to_owned(),
            started_at: Some("2026-12-04T12:59:26Z".to_owned()),
        })
    }

    #[tokio::test]
    async fn should_send_only_the_jobs_request_for_a_stored_one_run_match() {
        let server = MockServer::start().await;
        mount_ci_jobs(&server, 30000000001, jobs_body()).await;
        let (_dir, db) = ci_thread(CI_TITLE);
        store_link(&db, Some(&stored_run()), CI_NOTIFIED);

        let conversation = run(&server, &db).await.unwrap();

        assert_eq!(request_count(&server).await, 1);
        // The details the unlinked path builds from the runs response.
        let reference_server = MockServer::start().await;
        mount_ci_runs(
            &reference_server,
            vec![ci_run_json(30000000001, found_run_url())],
        )
        .await;
        mount_ci_jobs(&reference_server, 30000000001, jobs_body()).await;
        let (_ref_dir, ref_db) = ci_thread(CI_TITLE);
        let reference = run(&reference_server, &ref_db).await.unwrap();
        assert_eq!(request_count(&reference_server).await, 2);
        assert_eq!(conversation, reference);
    }

    #[tokio::test]
    async fn should_send_no_request_for_a_stored_none_or_many_match() {
        let cases = [
            (CiMatch::None, CiRunResult::NoMatch),
            (CiMatch::Many, CiRunResult::Ambiguous),
        ];
        for (stored, expected) in cases {
            let server = MockServer::start().await;
            let (_dir, db) = ci_thread(CI_TITLE);
            store_link(&db, Some(&stored), CI_NOTIFIED);

            let conversation = run(&server, &db).await.unwrap();

            let ci = conversation.ci_run.unwrap();
            assert_eq!(ci.result, expected);
            assert_eq!(conversation.html_url, ci.runs_url);
            assert_eq!(request_count(&server).await, 0);
        }
    }

    #[tokio::test]
    async fn should_read_the_runs_when_the_stored_match_is_for_an_older_updated_at() {
        let server = MockServer::start().await;
        mount_ci_runs(&server, vec![ci_run_json(30000000001, found_run_url())]).await;
        mount_ci_jobs(&server, 30000000001, jobs_body()).await;
        let (_dir, db) = ci_thread(CI_TITLE);
        store_link(&db, Some(&CiMatch::None), "2026-12-04T12:00:00Z");

        let conversation = run(&server, &db).await.unwrap();

        assert!(matches!(
            conversation.ci_run.unwrap().result,
            CiRunResult::Found(_)
        ));
        assert_eq!(request_count(&server).await, 2);
    }

    fn store_payload_at_format(db: &ClosableDb, conversation: &Conversation, format: i64) {
        let guard = lock_db(db);
        let payload = serde_json::to_string(conversation).unwrap();
        conversations::put(
            guard.as_ref().unwrap(),
            "t1",
            &conversation.fetched_for_updated_at,
            format,
            &payload,
            0,
        )
        .unwrap();
    }

    #[tokio::test]
    async fn should_refetch_a_ci_thread_cached_in_an_older_format() {
        let server = MockServer::start().await;
        mount_ci_runs(&server, vec![ci_run_json(30000000001, found_run_url())]).await;
        mount_ci_jobs(&server, 30000000001, jobs_body()).await;
        let (_dir, db) = ci_thread(CI_TITLE);
        let stale = none_conversation("t1", &lookup(&db, "t1").unwrap().thread).unwrap();
        store_payload_at_format(&db, &stale, CONVERSATION_FORMAT - 1);

        let conversation = run(&server, &db).await.unwrap();

        assert_eq!(conversation.kind, ConversationKind::CiRun);
        assert_eq!(request_count(&server).await, 2);
    }

    #[tokio::test]
    async fn should_serve_only_a_current_format_payload_from_the_cache() {
        let (_dir, db) = ci_thread(CI_TITLE);
        let conversation = none_conversation("t1", &lookup(&db, "t1").unwrap().thread).unwrap();

        store_payload_at_format(&db, &conversation, CONVERSATION_FORMAT - 1);
        assert_eq!(cached(&db, "t1").unwrap(), None);

        store_payload_at_format(&db, &conversation, CONVERSATION_FORMAT);
        assert_eq!(cached(&db, "t1").unwrap(), Some(conversation));
    }

    fn discussion_comment(id: &str, replies: Value) -> Value {
        json!({
            "id": id, "bodyHTML": format!("<p>{id}</p>"), "createdAt": "2026-11-15T10:00:00Z",
            "author": {"login": "alice", "avatarUrl": "https://a/alice"},
            "replies": {"nodes": replies},
        })
    }

    fn discussion_page(comments: Vec<Value>, next: Option<&str>) -> Value {
        json!({"data": {"repository": {"discussion": {
            "id": "D_1", "title": "Roadmap", "number": 3, "url": "https://github.com/o/r/discussions/3",
            "bodyHTML": "<p>plan</p>", "createdAt": "2026-11-14T09:00:00Z", "closed": false,
            "author": {"login": "carol", "avatarUrl": "https://a/carol"},
            "comments": {
                "pageInfo": {"hasNextPage": next.is_some(), "endCursor": next},
                "nodes": comments,
            },
        }}}})
    }

    async fn mount_find(server: &MockServer, nodes: Value) {
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(
                json!({"operationName": "FindDiscussion"}),
            ))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(json!({"data": {"search": {"nodes": nodes}}})),
            )
            .mount(server)
            .await;
    }

    fn entry_ids(conversation: &Conversation) -> Vec<String> {
        conversation
            .items
            .iter()
            .map(|item| item.id().to_owned())
            .collect()
    }

    #[tokio::test]
    async fn should_fetch_a_discussion_with_nested_replies_over_two_pages() {
        let server = MockServer::start().await;
        mount_page(
            &server,
            "DiscussionConversation",
            Value::Null,
            discussion_page(
                vec![discussion_comment(
                    "DC_1",
                    json!([discussion_comment("DR_1", json!([]))]),
                )],
                Some("c1"),
            ),
        )
        .await;
        mount_page(
            &server,
            "DiscussionConversation",
            json!("c1"),
            discussion_page(vec![discussion_comment("DC_2", json!([]))], None),
        )
        .await;
        let (_dir, db) = db_with_thread("Discussion", UPDATED);

        let conversation = run(&server, &db).await.unwrap();

        assert_eq!(conversation.kind, ConversationKind::Discussion);
        assert_eq!(entry_ids(&conversation), ["post", "DC_1", "DC_2"]);
        let ConversationItem::Entry(first) = &conversation.items[1] else {
            panic!("expected an entry");
        };
        assert_eq!(first.children.len(), 1);
        assert_eq!(request_count(&server).await, 2);
    }

    #[tokio::test]
    async fn should_find_and_store_the_discussion_number_once() {
        let server = MockServer::start().await;
        mount_find(
            &server,
            json!([{"number": 3, "title": "Roadmap", "updatedAt": "2026-11-16T05:59:00Z"}]),
        )
        .await;
        mount_page(
            &server,
            "DiscussionConversation",
            Value::Null,
            discussion_page(vec![], None),
        )
        .await;
        let (_dir, db) = db_with_subject("Discussion", "Roadmap", None, None, UPDATED);

        let first = run(&server, &db).await.unwrap();
        assert_eq!(first.number, Some(3));
        assert_eq!(first.html_url, "https://github.com/o/r/discussions/3");
        assert_eq!(request_count(&server).await, 2);
        let stored: Option<i64> = lock_db(&db)
            .as_ref()
            .unwrap()
            .query_row(
                "SELECT subject_number FROM thread WHERE id = 't1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(stored, Some(3));

        set_updated_at(&db, "2026-11-16T07:00:00Z");
        run(&server, &db).await.unwrap();
        let operations: Vec<String> = server
            .received_requests()
            .await
            .unwrap()
            .iter()
            .map(|request| {
                let body: Value = serde_json::from_slice(&request.body).unwrap();
                body["operationName"].as_str().unwrap().to_owned()
            })
            .collect();
        assert_eq!(
            operations,
            [
                "FindDiscussion",
                "DiscussionConversation",
                "DiscussionConversation"
            ]
        );
    }

    #[tokio::test]
    async fn should_report_not_found_when_no_discussion_matches_the_title() {
        let server = MockServer::start().await;
        mount_find(
            &server,
            json!([{"number": 9, "title": "Other", "updatedAt": "2026-11-16T05:59:00Z"}]),
        )
        .await;
        let (_dir, db) = db_with_subject("Discussion", "Roadmap", None, None, UPDATED);

        assert_eq!(
            run(&server, &db).await.unwrap_err(),
            ConversationError::NotFound
        );
        assert_eq!(request_count(&server).await, 1);
    }

    #[tokio::test]
    async fn should_fetch_a_commit_by_the_oid_in_its_subject_url() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(json!({
                "operationName": "CommitConversation",
                "variables": {"owner": "o", "name": "r", "oid": "abc123"},
            })))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(json!({"data": {"repository": {
                    "object": {
                        "messageHeadline": "Fix crash", "messageBodyHTML": "<p>details</p>",
                        "url": "https://github.com/o/r/commit/abc123",
                        "committedDate": "2026-11-14T09:00:00Z",
                        "author": {"user": null},
                        "comments": {"nodes": [{
                            "bodyHTML": "<p>nice</p>", "createdAt": "2026-11-15T10:00:00Z",
                            "author": {"login": "alice"},
                        }]},
                    },
                }}})),
            )
            .mount(&server)
            .await;
        let (_dir, db) = db_with_subject(
            "Commit",
            "Fix crash",
            Some("https://api.github.com/repos/o/r/commits/abc123"),
            None,
            UPDATED,
        );

        let conversation = run(&server, &db).await.unwrap();

        assert_eq!(conversation.kind, ConversationKind::Commit);
        assert_eq!(conversation.title, "Fix crash");
        assert_eq!(conversation.state, None);
        assert_eq!(conversation.items.len(), 2);
    }

    #[tokio::test]
    async fn should_report_not_found_for_a_commit_that_is_not_a_commit_object() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(json!({"data": {"repository": {"object": {}}}})),
            )
            .mount(&server)
            .await;
        let (_dir, db) = db_with_subject(
            "Commit",
            "t",
            Some("https://api.github.com/repos/o/r/commits/abc123"),
            None,
            UPDATED,
        );
        assert_eq!(
            run(&server, &db).await.unwrap_err(),
            ConversationError::NotFound
        );
    }

    fn release_body(html_url: &str) -> Value {
        json!({
            "id": 9, "name": "Version 1", "tag_name": "v1.0.0", "html_url": html_url,
            "body_html": "<p>notes</p><script>x()</script>",
            "author": {"login": "carol", "avatar_url": "https://a/carol"},
            "published_at": "2026-11-14T09:00:00Z",
        })
    }

    async fn mount_release(server: &MockServer, body: Value) {
        Mock::given(method("GET"))
            .and(path("/repos/o/r/releases/9"))
            .and(wiremock::matchers::header("accept", RELEASE_ACCEPT))
            .respond_with(ResponseTemplate::new(200).set_body_json(body))
            .mount(server)
            .await;
    }

    fn release_row() -> (tempfile::TempDir, ClosableDb) {
        db_with_subject(
            "Release",
            "v1.0.0",
            Some("https://api.github.com/repos/o/r/releases/9"),
            None,
            UPDATED,
        )
    }

    fn stored_html_url(db: &ClosableDb) -> Option<String> {
        lock_db(db)
            .as_ref()
            .unwrap()
            .query_row(
                "SELECT subject_html_url FROM thread WHERE id = 't1'",
                [],
                |r| r.get(0),
            )
            .unwrap()
    }

    #[tokio::test]
    async fn should_fetch_a_release_over_rest_and_store_its_html_url() {
        let server = MockServer::start().await;
        mount_release(
            &server,
            release_body("https://github.com/o/r/releases/tag/v1.0.0"),
        )
        .await;
        let (_dir, db) = release_row();

        let conversation = run(&server, &db).await.unwrap();

        assert_eq!(conversation.kind, ConversationKind::Release);
        assert_eq!(conversation.title, "Version 1");
        assert_eq!(
            conversation.html_url,
            "https://github.com/o/r/releases/tag/v1.0.0"
        );
        assert_eq!(conversation.items.len(), 1);
        assert_eq!(
            stored_html_url(&db).as_deref(),
            Some("https://github.com/o/r/releases/tag/v1.0.0")
        );
        let fields = threads::link_fields(lock_db(&db).as_ref().unwrap(), "t1")
            .unwrap()
            .unwrap();
        assert_eq!(
            thread_html_url(
                &fields.repo_html_url,
                fields.subject_type,
                fields.subject_url.as_deref(),
                fields.subject_number,
                fields.subject_html_url.as_deref(),
            )
            .unwrap(),
            "https://github.com/o/r/releases/tag/v1.0.0"
        );
        assert_eq!(request_count(&server).await, 1);
    }

    #[tokio::test]
    async fn should_not_store_a_release_url_outside_github() {
        let server = MockServer::start().await;
        mount_release(&server, release_body("https://evil.example/o/r/releases/9")).await;
        let (_dir, db) = release_row();

        let conversation = run(&server, &db).await.unwrap();

        assert_eq!(conversation.html_url, "https://github.com/o/r/releases");
        assert_eq!(stored_html_url(&db), None);
    }

    #[tokio::test]
    async fn should_map_release_rest_errors() {
        for (status, expected) in [
            (404, ConversationError::NotFound),
            (500, ConversationError::ServerError),
            (
                422,
                ConversationError::Other {
                    message: REASON_GENERIC.to_owned(),
                },
            ),
        ] {
            let server = MockServer::start().await;
            Mock::given(method("GET"))
                .respond_with(ResponseTemplate::new(status))
                .mount(&server)
                .await;
            let (_dir, db) = release_row();
            assert_eq!(run(&server, &db).await.unwrap_err(), expected);
            assert_eq!(stored_html_url(&db), None);
        }
        let (_dir, db) = release_row();
        let github = mock_client("http://127.0.0.1:1");
        let env = FetchEnv {
            github: &github,
            auth: &auth(Arc::new(FixedToken)),
            db: &db,
            sleeper: &TokioSleeper,
        };
        assert_eq!(
            fetch_conversation(&env, &ConversationFetches::default(), "t1")
                .await
                .unwrap_err(),
            ConversationError::Offline
        );
    }

    #[tokio::test]
    async fn should_refuse_a_release_or_commit_without_a_usable_subject_url() {
        let server = MockServer::start().await;
        for (kind, url) in [
            ("Release", None),
            (
                "Release",
                Some("https://api.github.com/repos/o/r/releases/latest"),
            ),
            (
                "Commit",
                Some("https://api.github.com/repos/o/r/commits/not-hex!"),
            ),
        ] {
            let (_dir, db) = db_with_subject(kind, "t", url, None, UPDATED);
            assert_eq!(
                run(&server, &db).await.unwrap_err(),
                ConversationError::Other {
                    message: REASON_GENERIC.to_owned()
                }
            );
        }
        assert_eq!(request_count(&server).await, 0);
    }

    #[test]
    fn should_map_other_request_errors_to_fixed_reasons() {
        assert_eq!(
            map_error(RequestError::Http {
                status: 500,
                message: "body with details".to_owned()
            }),
            ConversationError::ServerError
        );
        assert_eq!(
            map_error(RequestError::untyped_graphql(&["secret detail"])),
            ConversationError::ServerError
        );
        assert_eq!(
            map_error(RequestError::Http {
                status: 422,
                message: "body with details".to_owned()
            }),
            ConversationError::Other {
                message: REASON_GENERIC.to_owned()
            }
        );
        assert_eq!(
            map_error(RequestError::Unauthorized),
            ConversationError::SessionEnded
        );
    }

    #[test]
    fn should_carry_github_resume_time_for_a_rate_limit() {
        let resume_at = "2026-11-23T15:45:00Z".parse::<Timestamp>().unwrap();
        assert_eq!(
            map_error(RequestError::RateLimited { resume_at }),
            ConversationError::RateLimited {
                resume_at: "2026-11-23T15:45:00Z".to_owned()
            }
        );
    }

    #[test]
    fn should_report_a_thread_missing_from_the_local_data_as_gone() {
        let (_dir, db) = db_with_thread("Issue", UPDATED);
        assert_eq!(
            lookup(&db, "no-such-thread").err(),
            Some(ConversationError::Gone)
        );
    }
}
