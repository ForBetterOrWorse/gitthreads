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
#[path = "fetch_tests.rs"]
pub(super) mod tests;
