use std::collections::HashSet;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use jiff::{SignedDuration, Timestamp};
use reqwest::StatusCode;
use reqwest::header::{ETAG, HeaderMap};
use rusqlite::Connection;
use secrecy::SecretString;
use tauri::async_runtime::{JoinHandle, RwLock};
use tauri::{AppHandle, Emitter};
use tokio::sync::{Notify, mpsc, watch};
use tokio::time::Instant;

use super::activity_check::{
    CHECK_VERSION, CheckError, CheckFailures, held_check_count, held_count, next_batch,
    queued_count, run_checks,
};
use super::advisory_links::run_advisory_links;
use super::apply::{PageOutcome, SyncContext, apply_done_page, apply_page, finish_reconcile};
use super::branch_check::{self, run_branch_check};
use super::check_status::{self, run_check_status};
use super::ci_links::{LinkReport, run_links};
use super::deployment_links::run_deployment_links;
use super::workflow_waits::{self, run_workflow_wait_check};
use crate::actions::{Clock, RecentlyDone, SyncTick};
use crate::alerts::{self, AlertItem, AlertRules};
use crate::auth::refresh::{Auth, AuthError, fresh_access_token, refresh_after_unauthorized};
use crate::auth::token::token_expires_at;
use crate::classify::attention;
use crate::commands::session::SESSION_CHANGED_EVENT;
use crate::db::account::{self, PollState, poll_state};
use crate::db::alert_rules;
use crate::db::attention_events::{self, AttentionEventKey};
use crate::db::threads::{self, AlertRow};
use crate::diagnostics::event::{CheckStop, ExpiryReason, FailureKind, OfflineCause};
use crate::diagnostics::{DiagEvent, record};
use crate::dto::{InboxChangeSource, InboxChanged, Session, SessionStatus, SyncState, SyncStatus};
use crate::github::api_path::ApiPath;
use crate::github::limits::RequestError;
use crate::github::notification::Notification;
use crate::github::rest::RestResponse;
use crate::github::teams::fetch_team_handles;
use crate::github::{GitHubClient, next_link};
use crate::state::{ClosableDb, lock_db};
use crate::timestamp::rfc3339_secs;

pub const INBOX_CHANGED_EVENT: &str = "inbox-changed";
pub const SYNC_STATUS_EVENT: &str = "sync-status";
pub const RATE_LIMIT_HOLD_EVENT: &str = "rate-limit-hold";

const FIRST_PAGE: &str = "/notifications?all=true&per_page=50";
/// `per_page` must equal `FIRST_PAGE`'s. Both listings sort by `updated_at` descending, so a done
/// thread on page k of the `all=true` listing is within the first k pages of the done listing.
const DONE_FIRST_PAGE: &str = "/notifications?all=true&is_done=true&per_page=50";
const USER_PATH: &str = "/user";
const POLL_INTERVAL_HEADER: &str = "x-poll-interval";
const MIN_POLL_INTERVAL_SECS: u64 = 60;
const OFFLINE_RETRY: Duration = Duration::from_secs(30);
/// The waits after consecutive failures that are neither offline, rate limited, nor a refused
/// token. The last step repeats until a tick succeeds, and no step is shorter than the poll wait.
const OTHER_FAILURE_WAITS: [Duration; 4] = [
    Duration::from_secs(60),
    Duration::from_secs(120),
    Duration::from_secs(240),
    Duration::from_secs(300),
];
const MAX_PAGES: usize = 200;
const WALK_INTERVAL_SECS: i64 = 3600;
const COMMAND_BUFFER: usize = 8;

/// Where the poller reports to: Tauri events in the app, a recorder in tests.
pub trait SyncEvents: Send + Sync {
    fn inbox_changed(&self, source: InboxChangeSource);
    fn sync_status(&self, status: &SyncStatus);
    fn session_changed(&self, session: &Session);
    fn alerts(&self, items: &[AlertItem], account_id: i64);
    fn badge(&self, unread: i64);
}

pub type SleepFuture = Pin<Box<dyn Future<Output = ()> + Send>>;

/// The wait between ticks, injectable so tests control time without a paused clock.
pub trait Sleeper: Send + Sync {
    fn sleep(&self, duration: Duration) -> SleepFuture;
}

pub struct TokioSleeper;

impl Sleeper for TokioSleeper {
    fn sleep(&self, duration: Duration) -> SleepFuture {
        Box::pin(tokio::time::sleep(duration))
    }
}

pub struct TauriEvents {
    app: AppHandle,
}

impl TauriEvents {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

impl SyncEvents for TauriEvents {
    fn inbox_changed(&self, source: InboxChangeSource) {
        #[cfg(debug_assertions)]
        crate::diagnostics::debug_line(format_args!("gitthreads: inbox-changed"));
        let _ = self
            .app
            .emit(INBOX_CHANGED_EVENT, InboxChanged::from_sync(source));
    }

    fn sync_status(&self, status: &SyncStatus) {
        let _ = self.app.emit(SYNC_STATUS_EVENT, status);
    }

    fn session_changed(&self, session: &Session) {
        let _ = self.app.emit(SESSION_CHANGED_EVENT, session);
    }

    fn alerts(&self, items: &[AlertItem], account_id: i64) {
        alerts::raise(&self.app, items, account_id);
    }

    fn badge(&self, unread: i64) {
        alerts::update_badge(&self.app, unread);
    }
}

/// Everything the loop reads or writes. The token comes from `auth` at the start of each unit of work.
#[derive(Clone)]
pub struct SyncShared {
    pub github: GitHubClient,
    pub auth: Arc<Auth>,
    pub db: Arc<ClosableDb>,
    pub session: Arc<RwLock<Session>>,
    pub recently_done: Arc<RecentlyDone>,
    pub status: Arc<Mutex<SyncStatus>>,
    pub events: Arc<dyn SyncEvents>,
    pub sleeper: Arc<dyn Sleeper>,
    /// Wakes the action queue worker after each successful unit of work, so actions held while
    /// offline or after a failed request go out once GitHub answers again.
    pub action_wake: Arc<Notify>,
    /// Sent before `action_wake` after each successful unit of work, with the time of the next
    /// one. It releases the queued actions GitHub failed to apply, so they are sent again.
    pub action_tick: SyncTick,
    /// Woken when the sync starts failing, so the GitHub status check runs now and the failing
    /// banner can name an open incident without waiting for the next scheduled check.
    pub status_check_wake: Arc<Notify>,
    /// Whether anyone can see the main window. Check statuses are only read for a window in view.
    pub window_visible: watch::Receiver<bool>,
    /// Whether the sidebar's Your PRs row is on, `None` until the UI reports it. Workflow waits are
    /// only read while it is.
    pub your_prs_shown: watch::Receiver<Option<bool>>,
    /// Whether the screen is locked. No unit starts while it is.
    pub screen_locked: watch::Receiver<bool>,
    /// The wall clock the schedule reads, injectable so tests can move it.
    pub clock: Arc<dyn Clock>,
}

/// What the app asks of the loop. Commands queued together act as one request (see `run`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncCommand {
    RefreshNow,
    CheckNow,
    /// A request outside the loop could not read the saved sign-in. The loop enters that state
    /// without waiting for its next unit.
    SignInUnreadable,
    Stop,
}

pub struct SyncHandle {
    commands: mpsc::Sender<SyncCommand>,
    stopped: Arc<AtomicBool>,
    task: JoinHandle<()>,
}

/// What started a sync session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncStart {
    /// App start, a restart after a backup import, or any start that did not just ask GitHub for
    /// the account.
    Launch,
    /// A sign-in just fetched `/user` and stored its result, so the session's first launch skips
    /// that request.
    AfterSignIn,
}

impl SyncHandle {
    pub fn start(shared: SyncShared, start: SyncStart) -> Self {
        let (commands, receiver) = mpsc::channel(COMMAND_BUFFER);
        let stopped = Arc::new(AtomicBool::new(false));
        let task = tauri::async_runtime::spawn(run(shared, receiver, Arc::clone(&stopped), start));
        Self {
            commands,
            stopped,
            task,
        }
    }

    /// A full or closed channel drops the command: the queued commands already ask for a unit of
    /// work, or the loop ended. Queued commands merge into one request, so the drop changes nothing.
    pub fn send(&self, command: SyncCommand) {
        let _ = self.commands.try_send(command);
    }

    /// The flag stops writes at once, even before the task reaches its next await.
    pub fn stop(self) {
        self.stopped.store(true, Ordering::SeqCst);
        let _ = self.commands.try_send(SyncCommand::Stop);
        self.task.abort();
    }
}

/// The status to show before the poller has run: idle, with the stored last success time and the
/// first sync's progress.
pub fn stored_status(conn: &Connection) -> SyncStatus {
    let last_success_at = account::get(conn)
        .ok()
        .flatten()
        .and_then(|_| poll_state::get(conn).ok())
        .and_then(|state| state.last_success_at);
    SyncStatus::idle(last_success_at, first_sync_left(conn).ok().flatten())
}

/// The threads the first sync since sign-in still has to check or look up before they show, or
/// `None` once it finished or without an account.
fn first_sync_left(conn: &Connection) -> rusqlite::Result<Option<u32>> {
    match account::get(conn)? {
        Some(row) if !row.first_sync_done => Ok(Some(held_count(conn)?)),
        _ => Ok(None),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Work {
    Launch,
    Reconcile,
    Poll,
    /// A Refresh press between full walks: a poll that shows the syncing state while it runs.
    RefreshCheck,
}

impl Work {
    fn stage(self) -> &'static str {
        match self {
            Work::Launch => "launch",
            Work::Reconcile => "reconcile",
            Work::Poll => "poll",
            Work::RefreshCheck => "refresh_check",
        }
    }
}

/// A full walk is due when none has started yet, when the last one started an hour ago or more,
/// or when the clock moved back past it. Timing from the start keeps a walk that fails partway
/// from repeating every poll.
fn walk_due(walk_started_at: Option<Timestamp>, now: Timestamp) -> bool {
    let window = SignedDuration::from_secs(WALK_INTERVAL_SECS);
    !matches!(
        walk_started_at.map(|at| now - at),
        Some(elapsed) if elapsed >= SignedDuration::ZERO && elapsed < window
    )
}

/// The next unit: `work` (a poll after success, the failed unit on a retry), turned into a walk
/// when one is due. Launch retries as itself until its walk has started. After that, a failed
/// launch and a failed reconcile both wait for the next due time and poll until then. A walk whose
/// first request was offline has not started.
fn scheduled_work(work: Work, walk_started_at: Option<Timestamp>, now: Timestamp) -> Work {
    match work {
        Work::Launch if walk_started_at.is_none() => Work::Launch,
        _ if walk_due(walk_started_at, now) => Work::Reconcile,
        Work::Launch | Work::Reconcile => Work::Poll,
        other => other,
    }
}

/// What a Refresh press turns the next unit of work into: a walk when one is due, otherwise a
/// refresh check. Launch and a pending walk stay as they are.
fn refresh_work(work: Work, walk_started_at: Option<Timestamp>, now: Timestamp) -> Work {
    match work {
        Work::Poll | Work::RefreshCheck if !walk_due(walk_started_at, now) => Work::RefreshCheck,
        Work::Poll | Work::RefreshCheck => Work::Reconcile,
        _ => work,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Failure {
    Offline(OfflineCause),
    RateLimited(Timestamp),
    Unauthorized,
    /// The saved sign-in could not be read. Every request reads it, so a retry on a timer would
    /// bring the system's access prompt back each time.
    SignInUnreadable,
    Other,
    Stopped,
}

impl Failure {
    /// The failure's class for the diagnostic log. A stop is not a failure.
    fn kind(&self) -> Option<FailureKind> {
        match self {
            Failure::Offline(_) => Some(FailureKind::Offline),
            Failure::RateLimited(_) => Some(FailureKind::RateLimited),
            Failure::Unauthorized => Some(FailureKind::Unauthorized),
            Failure::SignInUnreadable => Some(FailureKind::SignInUnreadable),
            Failure::Other => Some(FailureKind::Other),
            Failure::Stopped => None,
        }
    }

    fn cause(&self) -> Option<OfflineCause> {
        match self {
            Failure::Offline(cause) => Some(*cause),
            _ => None,
        }
    }
}

/// How many units of work in a row failed. The log shows a streak at its start and whenever the
/// kind or cause changes, then its end, so a long outage does not fill it.
#[derive(Debug, Default)]
struct FailureStreak {
    count: u32,
    last: Option<(FailureKind, Option<OfflineCause>)>,
}

impl FailureStreak {
    fn failed(&mut self, stage: &'static str, kind: FailureKind, cause: Option<OfflineCause>) {
        self.count += 1;
        if self.last != Some((kind, cause)) {
            record(DiagEvent::SyncFailed {
                stage,
                kind,
                consecutive: self.count,
                cause,
            });
        }
        self.last = Some((kind, cause));
    }

    fn succeeded(&mut self) {
        if self.count > 0 {
            record(DiagEvent::SyncRecovered { after: self.count });
            self.count = 0;
            self.last = None;
        }
    }
}

/// Activity check runs in a row that ended with threads still queued. The log shows the first such
/// run and the run that empties the queue, so a backlog that takes many ticks writes two lines.
#[derive(Debug, Default)]
struct CheckBacklog {
    runs: u32,
}

impl CheckBacklog {
    /// Whether the next run that leaves threads writes the backlog line.
    fn is_new(&self) -> bool {
        self.runs == 0
    }

    fn left_queued(&mut self, left: u32, held: u32, stop: CheckStop) {
        if self.is_new() {
            record(DiagEvent::ChecksBacklog { left, held, stop });
        }
        self.runs += 1;
    }

    fn emptied(&mut self) {
        if self.runs > 0 {
            record(DiagEvent::ChecksCaughtUp { after: self.runs });
            self.runs = 0;
        }
    }
}

/// What a full walk read, for the launch's log line.
#[derive(Debug, PartialEq, Eq)]
struct WalkSummary {
    pages: usize,
    new_threads: usize,
}

impl From<RequestError> for Failure {
    fn from(error: RequestError) -> Self {
        match error {
            RequestError::Offline(cause) => Failure::Offline(cause),
            RequestError::RateLimited { resume_at } => Failure::RateLimited(resume_at),
            RequestError::Unauthorized => Failure::Unauthorized,
            _ => Failure::Other,
        }
    }
}

/// A refused refresh is a `401`: the session shows the sign-in screen and the loop stops. A refresh
/// that could not reach GitHub retries like any other offline tick.
impl From<AuthError> for Failure {
    fn from(error: AuthError) -> Self {
        match error {
            AuthError::SignedOut => Failure::Stopped,
            AuthError::Rejected => Failure::Unauthorized,
            AuthError::Network => Failure::Offline(OfflineCause::TokenRefresh),
            AuthError::Storage(_) => Failure::SignInUnreadable,
        }
    }
}

impl From<rusqlite::Error> for Failure {
    fn from(_: rusqlite::Error) -> Self {
        Failure::Other
    }
}

enum Next {
    Continue(Duration),
    Retry(Duration),
    /// No unit runs until a Refresh.
    WaitForCommand,
    Stop,
}

/// How long the loop waits before its next unit.
#[derive(Debug, Clone, Copy)]
enum Wait {
    /// Zero starts the unit at once.
    Until(Duration),
    /// Only a Refresh or a stop ends it.
    Command,
}

#[derive(Debug, Default)]
struct Changes {
    changed: bool,
}

impl Changes {
    fn record(&mut self, outcome: &PageOutcome) {
        self.changed |= !outcome.changed_ids.is_empty();
    }

    fn mark_changed(&mut self) {
        self.changed = true;
    }

    fn is_empty(&self) -> bool {
        !self.changed
    }
}

fn later(current: Option<String>, candidate: Option<String>) -> Option<String> {
    match (current, candidate) {
        (Some(current), Some(candidate)) if attention::is_after(&candidate, &current) => {
            Some(candidate)
        }
        (current, candidate) => current.or(candidate),
    }
}

fn etag(headers: &HeaderMap) -> Option<String> {
    headers.get(ETAG)?.to_str().ok().map(str::to_owned)
}

fn poll_interval(headers: &HeaderMap) -> Option<i64> {
    headers
        .get(POLL_INTERVAL_HEADER)?
        .to_str()
        .ok()?
        .trim()
        .parse()
        .ok()
}

fn duration_until(time: Timestamp) -> Duration {
    Duration::try_from(time - Timestamp::now()).unwrap_or(Duration::ZERO)
}

fn is_not_modified(response: &RestResponse) -> bool {
    response.status == StatusCode::NOT_MODIFIED.as_u16()
}

fn parse_page(response: &RestResponse) -> Result<Vec<Notification>, Failure> {
    Ok(response.json()?)
}

/// What a tick compares against: taken just before the tick's first write that can raise an alert
/// and kept until a tick succeeds, so changes made by a failed tick still count when the next one
/// settles. A success that leaves threads queued for their activity check also keeps one: after a
/// comparison it holds the rows and events just read and the old `last_success_at`, so what those
/// checks find later still counts as new. A tick that writes nothing never takes one.
struct TickBaseline {
    threads: Vec<AlertRow>,
    events: Vec<AttentionEventKey>,
    last_success_at: Option<String>,
    first_sync_done: bool,
    /// Set when a tick flushed changes since the rows and events were read, including a tick that
    /// failed. Without it the next success has nothing to announce and compares nothing.
    changed: bool,
}

struct Syncer {
    shared: SyncShared,
    stopped: Arc<AtomicBool>,
    status: SyncStatus,
    last_success_at: Option<String>,
    walk_started_at: Option<Timestamp>,
    poll_interval_secs: i64,
    resume_at: Option<Timestamp>,
    changes: Changes,
    baseline: Option<TickBaseline>,
    /// True from a Refresh press until the unit of work it started settles.
    refresh_requested: bool,
    /// When the unit of work in progress, or the last one, began.
    tick_started: Instant,
    /// `last_success_at` as the unit began, before its poll stores a newer one. A baseline taken
    /// mid-tick compares events against this time.
    last_success_before_tick: Option<String>,
    /// Consecutive ticks that failed for another reason; picks the next wait.
    other_failures: usize,
    check_failures: CheckFailures,
    /// Failed pull request lookups of CI threads.
    link_failures: CheckFailures,
    /// Failed advisory lookups of security advisory threads.
    advisory_failures: CheckFailures,
    /// Failed lookups of deployment review requests.
    deployment_failures: CheckFailures,
    /// The step that ran last, named in the log when it fails.
    stage: &'static str,
    streak: FailureStreak,
    backlog: CheckBacklog,
    /// `SyncStatus.first_sync_left`, read again after each launch and each successful tick.
    first_sync_left: Option<u32>,
    /// When the last branch check sent a request. `None` until the first one after launch.
    last_branch_check: Option<Instant>,
    /// A pull request of the user's was found merged with no branch answer, so the next branch check
    /// doesn't wait for `CHECK_INTERVAL`. Cleared when a request goes out.
    branch_check_due: bool,
    /// When the last workflow wait check sent a request. `None` until the first one, and again
    /// once the Your PRs row is turned on.
    last_workflow_wait_check: Option<Instant>,
    /// Set when a sign-in started this session; the first launch attempt takes it. A retry after
    /// a failed first attempt asks `/user` again, so a token revoked or re-dated in the meantime
    /// is still noticed.
    user_checked_by_sign_in: bool,
    /// True while the last team fetch failed for another reason, so the stored teams may be stale
    /// or empty. Each later tick fetches them again until a fetch succeeds.
    teams_unconfirmed: bool,
}

impl Syncer {
    fn new(shared: SyncShared, stopped: Arc<AtomicBool>) -> Self {
        let (stored, first_sync_left) = {
            let db = lock_db(&shared.db);
            let stored = db.as_ref().and_then(|conn| {
                account::get(conn).ok().flatten()?;
                poll_state::get(conn).ok()
            });
            let left = db
                .as_ref()
                .and_then(|conn| first_sync_left(conn).ok().flatten());
            (stored.unwrap_or_default(), left)
        };
        Self {
            status: SyncStatus::idle(stored.last_success_at.clone(), first_sync_left),
            last_success_at: stored.last_success_at.clone(),
            walk_started_at: None,
            poll_interval_secs: stored.poll_interval_secs,
            shared,
            stopped,
            resume_at: None,
            changes: Changes::default(),
            baseline: None,
            refresh_requested: false,
            tick_started: Instant::now(),
            last_success_before_tick: stored.last_success_at.clone(),
            other_failures: 0,
            check_failures: CheckFailures::default(),
            link_failures: CheckFailures::default(),
            advisory_failures: CheckFailures::default(),
            deployment_failures: CheckFailures::default(),
            stage: Work::Launch.stage(),
            streak: FailureStreak::default(),
            backlog: CheckBacklog::default(),
            first_sync_left,
            last_branch_check: None,
            branch_check_due: false,
            last_workflow_wait_check: None,
            user_checked_by_sign_in: false,
            teams_unconfirmed: false,
        }
    }

    fn is_stopped(&self) -> bool {
        self.stopped.load(Ordering::SeqCst)
    }

    /// Runs `f` under the DB lock. A stopped poller or a closed DB (signed out) never writes.
    fn with_db<T>(
        &self,
        f: impl FnOnce(&mut Connection) -> rusqlite::Result<T>,
    ) -> Result<T, Failure> {
        let mut db = lock_db(&self.shared.db);
        if self.is_stopped() {
            return Err(Failure::Stopped);
        }
        let Some(conn) = db.as_mut() else {
            return Err(Failure::Stopped);
        };
        Ok(f(conn)?)
    }

    async fn token(&self) -> Result<SecretString, Failure> {
        Ok(fresh_access_token(&self.shared.auth).await?)
    }

    /// Stops the run when no account row is saved.
    fn require_account(&self) -> Result<(), Failure> {
        self.with_db(|conn| Ok(account::get(conn)?.is_some()))?
            .then_some(())
            .ok_or(Failure::Stopped)
    }

    fn context(&self) -> Result<SyncContext, Failure> {
        self.with_db(|conn| {
            let Some(row) = account::get(conn)? else {
                return Ok(None);
            };
            let teams = account::teams(conn)?;
            Ok(Some(SyncContext::new(
                &row.account.login,
                &teams,
                HashSet::new(),
            )))
        })?
        .ok_or(Failure::Stopped)
    }

    fn apply(
        &mut self,
        ctx: &mut SyncContext,
        page: &[Notification],
        high_water: Option<&str>,
    ) -> Result<PageOutcome, Failure> {
        self.capture_baseline()?;
        let recently_done = Arc::clone(&self.shared.recently_done);
        let outcome = self.with_db(|conn| {
            ctx.read_pending_done(conn, &recently_done)?;
            let tx = conn.transaction()?;
            let outcome = apply_page(&tx, ctx, page, high_water)?;
            tx.commit()?;
            Ok(outcome)
        })?;
        self.changes.record(&outcome);
        Ok(outcome)
    }

    /// Hides the threads a done page names, in one transaction like `apply`.
    fn apply_done(&mut self, page: &[Notification]) -> Result<(), Failure> {
        if !page.is_empty() {
            self.capture_baseline()?;
        }
        let hidden = self.with_db(|conn| {
            let tx = conn.transaction()?;
            let hidden = apply_done_page(&tx, page)?;
            tx.commit()?;
            Ok(hidden)
        })?;
        if !hidden.is_empty() {
            self.changes.mark_changed();
        }
        Ok(())
    }

    fn save_poll_state(&mut self, state: &PollState) -> Result<(), Failure> {
        self.with_db(|conn| poll_state::put(conn, state))?;
        self.poll_interval_secs = state.poll_interval_secs;
        self.last_success_at.clone_from(&state.last_success_at);
        Ok(())
    }

    async fn fetch(
        &self,
        target: &ApiPath,
        token: &SecretString,
        if_none_match: Option<&str>,
    ) -> Result<RestResponse, Failure> {
        Ok(self
            .shared
            .github
            .rest_get("Notifications", target, token, if_none_match)
            .await?)
    }

    /// The page a `Link` header names.
    async fn fetch_next(&self, link: &str, token: &SecretString) -> Result<RestResponse, Failure> {
        let path = ApiPath::next_page(&self.shared.github, link)?;
        self.fetch(&path, token, None).await
    }

    /// Takes the baseline unless one is held. Every write that can change what `announce_attention`
    /// compares calls this first: listing pages and done pages (`apply`, `apply_done`, and the
    /// reconcile that follows its own `apply`), the activity checks (`check_activity`), the CI
    /// links (`link_ci_threads`), the workflow wait checks (`check_workflow_waits`), and the branch
    /// checks (`check_branches`). The check statuses take none: their changes raise no alert, and
    /// `check_statuses` keeps a held baseline in step with them. Other writes of a tick (poll state,
    /// token expiry, team handles, requeued checks) leave every column an alert reads as it is.
    fn capture_baseline(&mut self) -> Result<(), Failure> {
        if self.baseline.is_some() {
            return Ok(());
        }
        let last_success_at = self.last_success_before_tick.clone();
        self.baseline = self.with_db(|conn| {
            let Some(row) = account::get(conn)? else {
                return Ok(None);
            };
            let threads = threads::alert_rows(conn)?;
            let events = attention_events::alert_keys(conn)?;
            Ok(Some(TickBaseline {
                threads,
                events,
                last_success_at,
                first_sync_done: row.first_sync_done,
                changed: false,
            }))
        })?;
        Ok(())
    }

    /// Alerts for items that became Need attention since the baseline. A baseline whose ticks
    /// flushed no change is not compared, since nothing could have changed an alert. While threads
    /// are queued for their activity check or CI lookup, a baseline stays: the unchanged one, or
    /// the rows and events just compared, which stops a second alert, with the old
    /// `last_success_at`. The first sync after sign-in raises none, including the tick that
    /// finishes it.
    fn announce_attention(&mut self) {
        // A first-sync baseline is never kept: it would suppress every later alert.
        let Some(baseline) = self
            .baseline
            .take()
            .filter(|baseline| baseline.first_sync_done)
        else {
            return;
        };
        let compared = self.with_db(|conn| {
            let Some(row) = account::get(conn)? else {
                return Ok(None);
            };
            let queued = queued_count(conn)? > 0 || threads::ci_waiting_count(conn)? > 0;
            if !baseline.changed {
                return Ok(Some((queued.then_some(baseline), None)));
            }
            let after = threads::alert_rows(conn)?;
            let after_events = attention_events::alert_keys(conn)?;
            let rules = AlertRules::from_rows(&alert_rules::list(conn)?);
            let items = alerts::new_alert_items(
                &baseline.threads,
                &after,
                &baseline.events,
                &after_events,
                baseline.last_success_at.as_deref(),
                &rules,
            );
            let next = queued.then_some(TickBaseline {
                threads: after,
                events: after_events,
                last_success_at: baseline.last_success_at,
                first_sync_done: true,
                changed: false,
            });
            Ok(Some((next, Some((row.account.id, items)))))
        });
        let Ok(Some((next, alerts))) = compared else {
            return;
        };
        self.baseline = next;
        if let Some((account_id, items)) = alerts
            && !items.is_empty()
        {
            self.shared.events.alerts(&items, account_id);
        }
    }

    fn update_badge(&self) {
        let unread = self.with_db(|conn| {
            if account::get(conn)?.is_none() {
                return Ok(0);
            }
            threads::unread_item_count(conn)
        });
        if let Ok(unread) = unread {
            self.shared.events.badge(unread);
        }
    }

    /// One unit of work with one token. A `401` refreshes an OAuth token once and runs the unit once
    /// more with the new token; a second `401` ends it. Page applies are upserts, so a repeat is safe.
    async fn run_work(&mut self, work: Work) -> Result<(), Failure> {
        self.tick_started = Instant::now();
        self.stage = work.stage();
        self.last_success_before_tick
            .clone_from(&self.last_success_at);
        let token = self.token().await?;
        let result = self.run_with_token(work, &token).await;
        if result != Err(Failure::Unauthorized) {
            return result;
        }
        match refresh_after_unauthorized(&self.shared.auth, &token).await {
            Ok(Some(fresh)) => self.run_with_token(work, &fresh).await,
            Ok(None) => result,
            Err(error) => Err(error.into()),
        }
    }

    async fn run_with_token(&mut self, work: Work, token: &SecretString) -> Result<(), Failure> {
        // A run repeated after a `401` starts here with the first run's last step.
        self.stage = work.stage();
        match work {
            Work::Launch => self.launch(token).await?,
            Work::Reconcile => {
                self.reconcile(token).await?;
            }
            Work::Poll => self.poll(token).await?,
            Work::RefreshCheck => {
                self.set_status(SyncState::Syncing);
                self.poll(token).await?;
            }
        }
        // The launch just tried; a failed fetch waits for the next tick.
        if self.teams_unconfirmed && !matches!(work, Work::Launch) {
            self.stage = "teams_refresh";
            if self.refresh_teams(token).await? {
                self.requeue_activity_checks()?;
            }
        }
        self.stage = "activity_checks";
        let checked = self.check_activity(token).await;
        self.tolerate_other(checked)?;
        self.stage = "ci_links";
        let linked = self.link_ci_threads(token).await;
        self.tolerate_other(linked)?;
        // Before the check statuses, so a new wait gets its pull request's status in the same sync.
        self.stage = "workflow_waits";
        let waits = self.check_workflow_waits(token).await;
        self.tolerate_other(waits)?;
        // After the CI links, so a CI thread that was just tied to its pull request gets that one's
        // status too.
        self.stage = "check_statuses";
        let statuses = self.check_statuses(token).await;
        self.tolerate_other(statuses)?;
        // After both, so a merge that either of the two just learned of gets its branch answer in the
        // same sync.
        self.stage = "branch_checks";
        let branches = self.check_branches(token).await;
        self.tolerate_other(branches)?;
        self.stage = "advisory_links";
        let advisories = self.link_advisories(token).await;
        self.tolerate_other(advisories)?;
        self.stage = "deployment_links";
        let deployments = self.link_deployments(token).await;
        self.tolerate_other(deployments)
    }

    /// A later stage that fails for another reason leaves its work queued for the next tick. The
    /// tick that already walked or polled still succeeds, so a failing stage cannot rerun the walk.
    /// The checks record their own failures, so this only notes the retry for a developer.
    fn tolerate_other(&self, result: Result<(), Failure>) -> Result<(), Failure> {
        match result {
            Err(Failure::Other) => {
                #[cfg(debug_assertions)]
                crate::diagnostics::debug_line(format_args!(
                    "gitthreads: {} failed, retrying next tick",
                    self.stage
                ));
                Ok(())
            }
            other => other,
        }
    }

    /// Drains the activity-check queue until the poll interval after the tick's start is over.
    /// Changes stored before a failure still count.
    async fn check_activity(&mut self, token: &SecretString) -> Result<(), Failure> {
        let ctx = self.context()?;
        if !self.with_db(|conn| next_batch(conn, 1))?.is_empty() {
            self.capture_baseline()?;
        }
        let deadline = self.tick_started + self.poll_wait();
        let run = run_checks(
            &self.shared.github,
            token,
            &self.shared.db,
            &self.stopped,
            &ctx,
            deadline,
            &mut self.check_failures,
        )
        .await;
        if run.changed {
            self.changes.mark_changed();
        }
        if run.error.is_none() {
            let left = match run.stop {
                Some(_) => self.with_db(|conn| queued_count(conn))?,
                None => 0,
            };
            match run.stop.filter(|_| left > 0) {
                Some(stop) => {
                    let held = if self.backlog.is_new() {
                        self.with_db(|conn| held_check_count(conn))?
                    } else {
                        0
                    };
                    self.backlog.left_queued(left, held, stop);
                }
                None => self.backlog.emptied(),
            }
        }
        match run.error {
            None => Ok(()),
            Some(CheckError::Request(error)) => Err(error.into()),
            Some(CheckError::Store(_)) => Err(Failure::Other),
            Some(CheckError::Stopped) => Err(Failure::Stopped),
        }
    }

    /// Asks GitHub whether the head branches of merged pull requests are gone, at most once every
    /// `CHECK_INTERVAL`, or at once while `branch_check_due`. The time is kept from the moment a
    /// request goes out, so a failing GitHub is not asked every tick.
    async fn check_branches(&mut self, token: &SecretString) -> Result<(), Failure> {
        if !self.branch_check_due
            && self
                .last_branch_check
                .is_some_and(|at| at.elapsed() < branch_check::CHECK_INTERVAL)
        {
            return Ok(());
        }
        let candidates = self.with_db(|conn| branch_check::candidates(conn))?;
        if candidates.is_empty() {
            return Ok(());
        }
        self.capture_baseline()?;
        let run = run_branch_check(
            &self.shared.github,
            token,
            &self.shared.db,
            &self.stopped,
            &candidates,
        )
        .await;
        if run.sent {
            self.last_branch_check = Some(Instant::now());
            self.branch_check_due = false;
        }
        if run.changed {
            self.changes.mark_changed();
        }
        match run.error {
            None => Ok(()),
            Some(CheckError::Request(error)) => Err(error.into()),
            Some(CheckError::Store(_)) => Err(Failure::Other),
            Some(CheckError::Stopped) => Err(Failure::Stopped),
        }
    }

    /// Asks GitHub which pull requests wait for workflow approval, while the Your PRs row is on: at
    /// most once every `CHECK_INTERVAL`, or at once after the row is turned on or for a Refresh. The
    /// time is kept from the moment a request goes out, so a failing GitHub is not asked every tick.
    /// It runs with the window hidden too.
    async fn check_workflow_waits(&mut self, token: &SecretString) -> Result<(), Failure> {
        let switched = self
            .shared
            .your_prs_shown
            .has_changed()
            .expect("the app state holds the sender while the app runs");
        if *self.shared.your_prs_shown.borrow_and_update() != Some(true) {
            return Ok(());
        }
        if switched {
            self.last_workflow_wait_check = None;
        }
        if !self.refresh_requested
            && self
                .last_workflow_wait_check
                .is_some_and(|at| at.elapsed() < workflow_waits::CHECK_INTERVAL)
        {
            return Ok(());
        }
        self.capture_baseline()?;
        let run = run_workflow_wait_check(
            &self.shared.github,
            token,
            &self.shared.db,
            &self.stopped,
            &self.shared.your_prs_shown,
        )
        .await;
        if run.sent {
            self.last_workflow_wait_check = Some(Instant::now());
        }
        if run.changed {
            self.changes.mark_changed();
        }
        match run.error {
            None => Ok(()),
            Some(CheckError::Request(error)) => Err(error.into()),
            Some(CheckError::Store(_)) => Err(Failure::Other),
            Some(CheckError::Stopped) => Err(Failure::Stopped),
        }
    }

    /// Finds the advisory of each new security advisory thread. It takes no baseline, because alerts
    /// don't read what it stores.
    async fn link_advisories(&mut self, token: &SecretString) -> Result<(), Failure> {
        let mut changed = false;
        let result = run_advisory_links(
            &self.shared.github,
            token,
            &self.shared.db,
            &self.stopped,
            &mut self.advisory_failures,
            &mut changed,
        )
        .await;
        if changed {
            self.changes.mark_changed();
        }
        match result {
            Ok(()) => Ok(()),
            Err(CheckError::Request(error)) => Err(error.into()),
            Err(CheckError::Store(_)) => Err(Failure::Other),
            Err(CheckError::Stopped) => Err(Failure::Stopped),
        }
    }

    /// Finds the environment and workflow run of each new deployment review request. It takes no
    /// baseline, because what it stores changes an alert's title but never raises one.
    async fn link_deployments(&mut self, token: &SecretString) -> Result<(), Failure> {
        let mut changed = false;
        let result = run_deployment_links(
            &self.shared.github,
            token,
            &self.shared.db,
            &self.stopped,
            &mut self.deployment_failures,
            &mut changed,
        )
        .await;
        if changed {
            self.changes.mark_changed();
        }
        match result {
            Ok(()) => Ok(()),
            Err(CheckError::Request(error)) => Err(error.into()),
            Err(CheckError::Store(_)) => Err(Failure::Other),
            Err(CheckError::Stopped) => Err(Failure::Stopped),
        }
    }

    /// Reads the state, draft flag, and check status of the candidate pull requests while the window
    /// is in view. A state learned here raises no alert: the notification has no update for it, so
    /// the user merged or closed the pull request. A held baseline therefore takes the new state too,
    /// and without one the next baseline starts from it. Anyone else's merge also updates the
    /// notification, which alerts. A failure these checks settle is read, so it raises no alert.
    async fn check_statuses(&mut self, token: &SecretString) -> Result<(), Failure> {
        if !*self.shared.window_visible.borrow() {
            return Ok(());
        }
        let candidates = self.with_db(|conn| check_status::candidates(conn))?;
        if candidates.is_empty() {
            return Ok(());
        }
        let run = run_check_status(
            &self.shared.github,
            token,
            &self.shared.db,
            &self.stopped,
            &candidates,
        )
        .await;
        if run.changed {
            self.changes.mark_changed();
        }
        self.branch_check_due |= run.branch_check_due;
        if let Some(baseline) = self.baseline.as_mut() {
            for change in &run.state_changes {
                for row in &mut baseline.threads {
                    if row.id == change.thread_id {
                        row.subject_state = Some(change.state);
                    }
                }
            }
        }
        match run.error {
            None => Ok(()),
            Some(CheckError::Request(error)) => Err(error.into()),
            Some(CheckError::Store(_)) => Err(Failure::Other),
            Some(CheckError::Stopped) => Err(Failure::Stopped),
        }
    }

    /// Looks up the workflow run of new CI threads, within the same tick budget as the activity
    /// checks. A run of the user's pull request moves its thread to Your PRs.
    async fn link_ci_threads(&mut self, token: &SecretString) -> Result<(), Failure> {
        if self.with_db(|conn| threads::ci_waiting_count(conn))? > 0 {
            self.capture_baseline()?;
        }
        let mut report = LinkReport::default();
        let result = run_links(
            &self.shared.github,
            token,
            &self.shared.db,
            &self.stopped,
            self.tick_started + self.poll_wait(),
            &mut self.link_failures,
            &mut report,
        )
        .await;
        if report.changed {
            self.changes.mark_changed();
        }
        self.branch_check_due |= report.branch_check_due;
        match result {
            Ok(()) => Ok(()),
            Err(CheckError::Request(error)) => Err(error.into()),
            Err(CheckError::Store(_)) => Err(Failure::Other),
            Err(CheckError::Stopped) => Err(Failure::Stopped),
        }
    }

    /// Team handles decide how events after a thread's anchor are classified, so the live threads
    /// that get a full check are checked again. Other threads and CI links stay.
    fn requeue_activity_checks(&self) -> Result<(), Failure> {
        self.require_account()?;
        self.with_db(|conn| threads::requeue_full_checks(conn))?;
        Ok(())
    }

    /// Local only, so an offline launch still runs it. When the active account's derived thread data
    /// was built by an older `CHECK_VERSION`, every live thread is checked again. Stored update
    /// events, head commits, CI links, and conversations stay. When threads are hidden until that
    /// check or a CI lookup, as after a migration that adds the activity time, the inbox loads
    /// again like a first sync: it fills in as checks finish, shows its progress, and raises no alerts.
    fn rebuild_outdated_data(&self) -> Result<(), Failure> {
        self.with_db(|conn| {
            let Some(row) = account::get(conn)? else {
                return Ok(());
            };
            if row.check_version < CHECK_VERSION {
                let threads = account::reset_derived_data(conn, CHECK_VERSION)?;
                if threads > 0 {
                    record(DiagEvent::SyncRecheckAll {
                        threads: u32::try_from(threads).unwrap_or(u32::MAX),
                    });
                }
                if held_count(conn)? > 0 {
                    account::reset_first_sync_done(conn)?;
                }
            }
            Ok(())
        })
    }

    async fn launch(&mut self, token: &SecretString) -> Result<(), Failure> {
        self.show_syncing_unless_offline();
        self.rebuild_outdated_data()?;
        self.refresh_first_sync_left();
        self.show_syncing_unless_offline();
        if !std::mem::take(&mut self.user_checked_by_sign_in) {
            self.check_user(token).await?;
            self.set_status(SyncState::Syncing);
        }
        let teams_changed = self.refresh_teams(token).await?;
        self.set_status(SyncState::Syncing);
        if teams_changed {
            self.requeue_activity_checks()?;
        }
        let last_success = self.last_success_at.clone();
        let walk = self.reconcile(token).await?;
        let away_secs = last_success
            .and_then(|at| at.parse::<Timestamp>().ok())
            .and_then(|at| u64::try_from((Timestamp::now() - at).as_secs()).ok());
        record(DiagEvent::SyncLaunched {
            pages: u32::try_from(walk.pages).unwrap_or(u32::MAX),
            new_threads: u32::try_from(walk.new_threads).unwrap_or(u32::MAX),
            away_secs,
        });
        Ok(())
    }

    /// `GET /user`: a `401` surfaces as `Unauthorized`; a new expiry value is stored and announced.
    async fn check_user(&self, token: &SecretString) -> Result<(), Failure> {
        let response = self.fetch(&ApiPath::fixed(USER_PATH), token, None).await?;
        let expires_at = token_expires_at(&response.headers);
        let changed = self.with_db(|conn| {
            let Some(row) = account::get(conn)? else {
                return Ok(false);
            };
            if row.token_expires_at == expires_at {
                return Ok(false);
            }
            account::set_token_expires_at(conn, expires_at.as_deref())?;
            Ok(true)
        })?;
        if !changed {
            return Ok(());
        }
        let mut session = self.shared.session.write().await;
        if self.is_stopped() {
            return Err(Failure::Stopped);
        }
        if session.status != SessionStatus::SignedIn {
            return Ok(());
        }
        session.token_expires_at = expires_at;
        let updated = session.clone();
        drop(session);
        self.shared.events.session_changed(&updated);
        Ok(())
    }

    /// Returns whether the stored team handles changed. A failure other than auth, offline, or a rate
    /// limit keeps the stored teams. A server error marks them unconfirmed, so a later tick fetches
    /// again; a refusal (such as a `403` for a token that cannot read teams) stays until the next
    /// launch, so it does not cost a request every tick.
    async fn refresh_teams(&mut self, token: &SecretString) -> Result<bool, Failure> {
        let fetched = match fetch_team_handles(&self.shared.github, token).await {
            Ok(fetched) => fetched,
            Err(error) => {
                let transient = error.is_transient();
                return match Failure::from(error) {
                    Failure::Other => {
                        self.teams_unconfirmed = transient;
                        Ok(false)
                    }
                    failure => Err(failure),
                };
            }
        };
        self.teams_unconfirmed = false;
        self.with_db(|conn| {
            if account::get(conn)?.is_none() {
                return Ok(false);
            }
            let stored = account::teams(conn)?;
            let stored_set: HashSet<&str> = stored.iter().map(String::as_str).collect();
            let fetched_set: HashSet<&str> = fetched.iter().map(String::as_str).collect();
            if stored_set == fetched_set {
                return Ok(false);
            }
            account::set_teams(conn, &fetched)?;
            Ok(true)
        })
    }

    /// Walks every page, rechecks page 1, then applies the Done-elsewhere rule only when the walk
    /// reached the last page. Any request error aborts before the rule runs.
    async fn reconcile(&mut self, token: &SecretString) -> Result<WalkSummary, Failure> {
        self.show_syncing_unless_offline();
        let last_walk = self.walk_started_at.replace(self.shared.clock.now());
        let mut ctx = self.context()?;
        let previous = self.with_db(|conn| poll_state::get(conn))?;
        let mut seen: HashSet<String> = HashSet::new();
        let mut high_water = None;

        let mut done_response = self
            .fetch(&ApiPath::fixed(DONE_FIRST_PAGE), token, None)
            .await
            .inspect_err(|failure| {
                // A walk that never reached GitHub has not started, so its retry walks again.
                if matches!(failure, Failure::Offline(_)) {
                    self.walk_started_at = last_walk;
                }
            })?;
        self.set_status(SyncState::Syncing);
        let done_etag = etag(&done_response.headers);
        let mut done_pages = 0;
        loop {
            let page = parse_page(&done_response)?;
            self.apply_done(&page)?;
            done_pages += 1;
            match next_link(&done_response.headers) {
                Some(next) if done_pages < MAX_PAGES => {
                    done_response = self.fetch_next(&next, token).await?;
                }
                _ => break,
            }
        }

        let mut response = self.fetch(&ApiPath::fixed(FIRST_PAGE), token, None).await?;
        let walk_etag = etag(&response.headers);
        let mut interval = poll_interval(&response.headers);
        let mut pages = 0;
        let mut new_threads = 0;
        let complete = loop {
            let page = parse_page(&response)?;
            seen.extend(page.iter().map(|n| n.id.clone()));
            let outcome = self.apply(&mut ctx, &page, None)?;
            new_threads += outcome.new_ids.len();
            high_water = later(high_water, outcome.max_updated_at);
            pages += 1;
            match next_link(&response.headers) {
                None => break true,
                Some(_) if pages >= MAX_PAGES => break false,
                Some(next) => response = self.fetch_next(&next, token).await?,
            }
        };

        let recheck = self
            .fetch(&ApiPath::fixed(FIRST_PAGE), token, walk_etag.as_deref())
            .await?;
        interval = poll_interval(&recheck.headers).or(interval);
        let mut stored_etag = walk_etag;
        if !is_not_modified(&recheck) {
            let page = parse_page(&recheck)?;
            seen.extend(page.iter().map(|n| n.id.clone()));
            let outcome = self.apply(&mut ctx, &page, None)?;
            new_threads += outcome.new_ids.len();
            high_water = later(high_water, outcome.max_updated_at);
            stored_etag = etag(&recheck.headers);
        }

        if complete {
            let recently_done = Arc::clone(&self.shared.recently_done);
            let done = self.with_db(|conn| {
                ctx.read_pending_done(conn, &recently_done)?;
                let tx = conn.transaction()?;
                let done = finish_reconcile(&tx, &ctx, &seen)?;
                tx.commit()?;
                Ok(done)
            })?;
            if !done.is_empty() {
                self.changes.mark_changed();
            }
        }

        let state = PollState {
            etag: stored_etag,
            poll_interval_secs: interval.unwrap_or(previous.poll_interval_secs),
            high_water_updated_at: high_water.or(previous.high_water_updated_at),
            last_success_at: Some(rfc3339_secs(Timestamp::now())),
            done_etag,
        };
        self.save_poll_state(&state)?;
        Ok(WalkSummary { pages, new_threads })
    }

    /// One conditional request for page 1; later pages only while every item is newer than the
    /// high-water mark.
    async fn poll(&mut self, token: &SecretString) -> Result<(), Failure> {
        self.require_account()?;
        let previous = self.with_db(|conn| poll_state::get(conn))?;
        let done_first = self
            .fetch(
                &ApiPath::fixed(DONE_FIRST_PAGE),
                token,
                previous.done_etag.as_deref(),
            )
            .await?;
        let mut done_next = None;
        let mut done_etag = previous.done_etag.clone();
        if !is_not_modified(&done_first) {
            self.apply_done(&parse_page(&done_first)?)?;
            done_etag = etag(&done_first.headers);
            done_next = next_link(&done_first.headers);
        }
        let first = self
            .fetch(&ApiPath::fixed(FIRST_PAGE), token, previous.etag.as_deref())
            .await?;
        let mut state = PollState {
            done_etag,
            poll_interval_secs: poll_interval(&first.headers)
                .unwrap_or(previous.poll_interval_secs),
            last_success_at: Some(rfc3339_secs(Timestamp::now())),
            ..previous.clone()
        };
        if !is_not_modified(&first) {
            let mut ctx = self.context()?;
            let known = previous.high_water_updated_at.as_deref();
            state.etag = etag(&first.headers);
            let mut high_water = previous.high_water_updated_at.clone();
            let mut response = first;
            let mut pages = 0;
            loop {
                let page = parse_page(&response)?;
                let outcome = self.apply(&mut ctx, &page, known)?;
                high_water = later(high_water, outcome.max_updated_at.clone());
                pages += 1;
                let next = next_link(&response.headers)
                    .filter(|_| outcome.all_newer_than_high_water && pages < MAX_PAGES);
                let Some(next) = next else { break };
                if let Some(done_link) = done_next.take() {
                    let done_page = self.fetch_next(&done_link, token).await?;
                    self.apply_done(&parse_page(&done_page)?)?;
                    done_next = next_link(&done_page.headers);
                }
                response = self.fetch_next(&next, token).await?;
            }
            state.high_water_updated_at = high_water;
        }
        self.save_poll_state(&state)
    }

    fn poll_wait(&self) -> Duration {
        let secs = u64::try_from(self.poll_interval_secs).unwrap_or(0);
        Duration::from_secs(secs.max(MIN_POLL_INTERVAL_SECS))
    }

    /// Whether a check request starts a unit now: only after an offline failure, since that unit
    /// never reached GitHub. After a success the schedule already runs a unit one poll wait after
    /// the last start, and a check must not cut short a rate limit or a failure's backoff.
    fn check_wakes(&self) -> bool {
        self.status.state == SyncState::Offline
    }

    fn rate_limit_remaining(&self) -> Option<Duration> {
        self.resume_at.map(duration_until)
    }

    fn build_status(&self, state: SyncState) -> SyncStatus {
        SyncStatus {
            last_updated_at: self.last_success_at.clone(),
            first_sync_left: self.first_sync_left,
            state,
        }
    }

    /// Reads the first sync's progress again after a write that can change it. A failed read keeps
    /// the last known value.
    fn refresh_first_sync_left(&mut self) {
        if let Ok(left) = self.with_db(|conn| first_sync_left(conn)) {
            self.first_sync_left = left;
        }
    }

    /// Ends the first sync after a successful tick once no thread waits for its first check or CI
    /// lookup. Until then every tick counts as the first sync, so the inbox fills in as the checks
    /// finish instead of being held, and no alerts are raised.
    fn finish_first_sync(&mut self) {
        self.refresh_first_sync_left();
        if self.first_sync_left == Some(0)
            && self
                .with_db(|conn| account::set_first_sync_done(conn))
                .is_ok()
        {
            self.first_sync_left = None;
            record(DiagEvent::SyncFirstDone);
        }
    }

    fn publish(&mut self, status: SyncStatus) {
        *self
            .shared
            .status
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = status.clone();
        self.shared.events.sync_status(&status);
        self.status = status;
    }

    /// Shows the syncing state as a launch or walk starts. Offline stays until GitHub answers, so a
    /// retry that can't connect doesn't make the offline status flicker.
    fn show_syncing_unless_offline(&mut self) {
        if self.status.state != SyncState::Offline {
            self.set_status(SyncState::Syncing);
        }
    }

    /// Emits only on a transition.
    fn set_status(&mut self, state: SyncState) {
        let status = self.build_status(state);
        if status != self.status {
            self.publish(status);
        }
    }

    fn flush_changes(&mut self) {
        let changes = std::mem::take(&mut self.changes);
        if !changes.is_empty() {
            // A baseline is held until its alerts are raised, and longer while threads are queued
            // for their activity check or CI lookup. It is taken before the writes that matter to
            // alerts, so it is present for every flush except one holding only what a check status run
            // changed.
            if let Some(baseline) = self.baseline.as_mut() {
                baseline.changed = true;
            }
            let first_sync = self
                .baseline
                .as_ref()
                .is_some_and(|baseline| !baseline.first_sync_done);
            let source = if first_sync {
                InboxChangeSource::FirstSync
            } else if self.refresh_requested {
                InboxChangeSource::Refresh
            } else {
                InboxChangeSource::Sync
            };
            self.shared.events.inbox_changed(source);
            self.update_badge();
        }
    }

    async fn invalidate_session(&self) {
        let mut session = self.shared.session.write().await;
        if self.is_stopped() || session.status != SessionStatus::SignedIn {
            return;
        }
        session.status = SessionStatus::TokenInvalid;
        record(DiagEvent::SessionExpired {
            reason: ExpiryReason::TokenRefused,
            status: Some(401),
        });
        let invalid = session.clone();
        drop(session);
        self.shared.events.session_changed(&invalid);
    }

    fn enter_sign_in_unreadable(&mut self) {
        self.set_status(SyncState::SignInUnreadable);
    }

    /// Reports the result of one unit of work and picks the next wait. Rows written before a failure
    /// are still announced. A failure for another reason waits 1, 2, 4, then 5 minutes, and any
    /// success starts the steps over. The second failure in a row reports Failing, and so does the
    /// first when no sync has ever succeeded, because the inbox is empty then.
    async fn settle(&mut self, result: Result<(), Failure>) -> Next {
        if result.is_ok() {
            self.other_failures = 0;
            self.streak.succeeded();
        } else if let Some(kind) = result.as_ref().err().and_then(Failure::kind) {
            let cause = result.as_ref().err().and_then(Failure::cause);
            self.streak.failed(self.stage, kind, cause);
        }
        match result {
            Ok(()) => {
                self.resume_at = None;
                self.flush_changes();
                self.finish_first_sync();
                let status = self.build_status(SyncState::Idle);
                self.publish(status);
                self.announce_attention();
                // The poll interval counts from the tick's start, so a long check run shortens the wait.
                let wait = self.poll_wait().saturating_sub(self.tick_started.elapsed());
                self.shared.action_tick.good_sync(Timestamp::now() + wait);
                self.shared.action_wake.notify_one();
                Next::Continue(wait)
            }
            Err(Failure::Offline(_)) => {
                self.flush_changes();
                self.set_status(SyncState::Offline);
                Next::Retry(OFFLINE_RETRY)
            }
            Err(Failure::RateLimited(resume_at)) => {
                self.flush_changes();
                self.resume_at = Some(resume_at);
                self.set_status(SyncState::RateLimited {
                    resume_at: rfc3339_secs(resume_at),
                });
                Next::Retry(duration_until(resume_at))
            }
            Err(Failure::Unauthorized) => {
                self.flush_changes();
                self.invalidate_session().await;
                Next::Stop
            }
            Err(Failure::Stopped) => Next::Stop,
            Err(Failure::SignInUnreadable) => {
                self.flush_changes();
                self.resume_at = None;
                self.enter_sign_in_unreadable();
                Next::WaitForCommand
            }
            Err(Failure::Other) => {
                self.flush_changes();
                self.resume_at = None;
                let step = self.other_failures.min(OTHER_FAILURE_WAITS.len() - 1);
                self.other_failures += 1;
                let wait = OTHER_FAILURE_WAITS[step].max(self.poll_wait());
                if self.other_failures >= 2 || self.last_success_at.is_none() {
                    let retry_at = Timestamp::now() + wait;
                    let was_failing = matches!(self.status.state, SyncState::Failing { .. });
                    self.set_status(SyncState::Failing {
                        retry_at: rfc3339_secs(retry_at),
                    });
                    if !was_failing {
                        self.shared.status_check_wake.notify_waiters();
                    }
                } else {
                    self.set_status(SyncState::Idle);
                }
                Next::Retry(wait)
            }
        }
    }
}

/// What the commands received so far ask for, strongest last: a stop beats a refresh, a refresh
/// beats a report that the sign-in is unreadable (the unit it starts reads the sign-in again), and
/// that report beats a check.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Pending {
    Check,
    SignInUnreadable,
    Refresh,
    Stop,
}

impl From<Option<SyncCommand>> for Pending {
    /// A closed channel means the app dropped the handle, so it stops the loop like `Stop`.
    fn from(command: Option<SyncCommand>) -> Self {
        match command {
            Some(SyncCommand::CheckNow) => Pending::Check,
            Some(SyncCommand::RefreshNow) => Pending::Refresh,
            Some(SyncCommand::SignInUnreadable) => Pending::SignInUnreadable,
            Some(SyncCommand::Stop) | None => Pending::Stop,
        }
    }
}

/// Takes every command waiting in the channel and merges them into one request.
fn queued(commands: &mut mpsc::Receiver<SyncCommand>) -> Option<Pending> {
    let mut pending = None;
    loop {
        let next = match commands.try_recv() {
            Ok(command) => Pending::from(Some(command)),
            Err(mpsc::error::TryRecvError::Empty) => return pending,
            Err(mpsc::error::TryRecvError::Disconnected) => Pending::Stop,
        };
        pending = pending.max(Some(next));
    }
}

/// The launch sequence, then one unit of work per wake-up. A failed unit is retried after its
/// backoff, as a poll or a due walk once a walk has started (`scheduled_work`).
///
/// Commands that arrive during a unit or a wait are merged into one request, so a burst of
/// commands starts at most one unit. `Stop` wins over everything. `RefreshNow` starts the next
/// unit at once and turns it into a reconcile when a walk is due (`refresh_work`) or into a
/// refresh check otherwise. `CheckNow` starts a unit early only when the last unit failed offline
/// and never reached GitHub; otherwise the regular schedule, or the failure's backoff, covers it.
/// A rate limit in force holds `RefreshNow` too. After the saved sign-in could not be read, the loop
/// waits for a `RefreshNow` and starts no unit on its own, because each unit would bring the
/// system's access prompt back.
///
/// While the screen is locked, no unit starts. A unit that comes due waits for the unlock, and
/// commands are still taken. A wait that ran out by the wall clock ends at the unlock, because
/// the timer stops while the computer sleeps. A walk that came due meanwhile runs as a walk.
pub async fn run(
    shared: SyncShared,
    mut commands: mpsc::Receiver<SyncCommand>,
    stopped: Arc<AtomicBool>,
    start: SyncStart,
) {
    let sleeper = Arc::clone(&shared.sleeper);
    let clock = Arc::clone(&shared.clock);
    let mut screen_locked = shared.screen_locked.clone();
    let mut syncer = Syncer::new(shared, stopped);
    syncer.user_checked_by_sign_in = start == SyncStart::AfterSignIn;
    let mut work = Work::Launch;
    let mut wait = Wait::Until(Duration::ZERO);
    let mut due = Instant::now();
    // When the last unit's wait was set by the wall clock, and how long it was.
    let mut scheduled = (clock.now(), Duration::ZERO);
    // Set when the screen was locked at any point of the wait, so the next unit is picked again.
    let mut was_locked = false;
    loop {
        loop {
            let pending = match queued(&mut commands) {
                Some(pending) => pending,
                None => {
                    // A lock and its unlock can both pass before the loop looks, such as after
                    // a wake, so an unseen change counts as a lock.
                    was_locked |= screen_locked
                        .has_changed()
                        .expect("the app state holds the sender while the app runs");
                    let locked = *screen_locked.borrow_and_update();
                    was_locked |= locked;
                    // The timer stops while the computer sleeps, so after a lock the wall clock
                    // also says whether the wait ran out. It is read on every pass, because a
                    // command can arrive together with the unlock.
                    if was_locked
                        && !locked
                        && let Wait::Until(duration) = wait
                        && !duration.is_zero()
                        // A clock set back counts as no time passed.
                        && Duration::try_from(clock.now() - scheduled.0).unwrap_or(Duration::ZERO)
                            >= scheduled.1
                    {
                        wait = Wait::Until(Duration::ZERO);
                    }
                    // A wait of zero is a unit ready to start. This is the only way out to it.
                    let timer: SleepFuture = match wait {
                        Wait::Until(duration) if duration.is_zero() && !locked => break,
                        Wait::Until(duration) if !duration.is_zero() => sleeper.sleep(duration),
                        Wait::Until(_) | Wait::Command => Box::pin(std::future::pending()),
                    };
                    tokio::select! {
                        biased;
                        command = commands.recv() => {
                            let first = Pending::from(command);
                            first.max(queued(&mut commands).unwrap_or(first))
                        }
                        changed = screen_locked.changed() => {
                            changed.expect("the app state holds the sender while the app runs");
                            was_locked = true;
                            // The timer is made again on the next pass, for what is left.
                            if let Wait::Until(duration) = wait
                                && !duration.is_zero()
                            {
                                wait = Wait::Until(due.saturating_duration_since(Instant::now()));
                            }
                            continue;
                        }
                        () = timer => {
                            wait = Wait::Until(Duration::ZERO);
                            continue;
                        }
                    }
                }
            };
            match pending {
                Pending::Stop => return,
                Pending::Refresh => {
                    work = refresh_work(work, syncer.walk_started_at, clock.now());
                    syncer.refresh_requested = true;
                    wait = Wait::Until(syncer.rate_limit_remaining().unwrap_or(Duration::ZERO));
                }
                Pending::SignInUnreadable => {
                    syncer.enter_sign_in_unreadable();
                    wait = Wait::Command;
                }
                Pending::Check => {
                    if syncer.check_wakes() {
                        wait = Wait::Until(Duration::ZERO);
                    } else if let Wait::Until(duration) = wait
                        && !duration.is_zero()
                    {
                        wait = Wait::Until(due.saturating_duration_since(Instant::now()));
                    }
                }
            }
        }
        if syncer.is_stopped() {
            return;
        }
        if std::mem::take(&mut was_locked) {
            work = scheduled_work(work, syncer.walk_started_at, clock.now());
        }
        #[cfg(debug_assertions)]
        crate::diagnostics::debug_line(format_args!("gitthreads: poll {}", Timestamp::now()));
        let result = syncer.run_work(work).await;
        let settled = syncer.settle(result).await;
        syncer.refresh_requested = false;
        let (next_work, next_wait) = match settled {
            Next::Continue(next_wait) => (Work::Poll, Wait::Until(next_wait)),
            Next::Retry(next_wait) => (work, Wait::Until(next_wait)),
            Next::WaitForCommand => (work, Wait::Command),
            Next::Stop => return,
        };
        work = scheduled_work(next_work, syncer.walk_started_at, clock.now());
        wait = next_wait;
        if let Wait::Until(duration) = next_wait {
            due = Instant::now() + duration;
            scheduled = (clock.now(), duration);
        }
    }
}

#[cfg(test)]
#[path = "poller_tests.rs"]
mod tests;
