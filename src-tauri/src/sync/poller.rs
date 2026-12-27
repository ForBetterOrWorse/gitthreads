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
    /// links (`link_ci_threads`), and the branch checks (`check_branches`). The check statuses
    /// take none: their changes raise no alert, and `check_statuses` keeps a held baseline in step
    /// with them. Other writes of a tick (poll state, token expiry, team handles, requeued checks)
    /// leave every column an alert reads as it is.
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
                &row.account.login,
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
mod tests {
    use std::net::TcpListener;

    use super::*;
    use crate::actions::Clock;
    use crate::alerts::AlertKind;
    use crate::auth::credentials::{Credential, CredentialStore, FileStore};
    use crate::db;
    use crate::db::test_support::{
        SimpleRule, YOUR_PR_CLOSED, YOUR_PR_MERGED, add_auto_done_rule, fill_activity,
    };
    use crate::dto::{Account, AlertScope, AttentionCategory, AuthMethod, ThreadCheckStatus};
    use crate::github::test_support::mock_config;
    use crate::github::test_support::{
        AliasAnswer, BatchResponder, batch_numbers, head_ref_json, mock_client, set_head_branch,
    };
    use crate::sync::activity_check::RUN_POINT_CEILING;
    use rusqlite::{OptionalExtension, params};
    use serde_json::{Value, json};
    use std::collections::HashMap;
    use tempfile::TempDir;
    use wiremock::matchers::{
        body_partial_json, header, method, path, query_param, query_param_is_missing,
    };
    use wiremock::{Mock, MockServer, ResponseTemplate};

    const ACCOUNT_ID: i64 = 42;

    #[test]
    fn should_count_failures_in_a_row_and_record_the_recovery() {
        let mut streak = FailureStreak::default();
        // Tests run in parallel and share the log, so this streak uses its own stage name and a
        // length no other test reaches.
        let lines = crate::diagnostics::test_log::lines_during(|| {
            for kind in [
                FailureKind::Offline,
                FailureKind::Offline,
                FailureKind::ServerError,
                FailureKind::ServerError,
            ] {
                streak.failed("streak_test", kind, None);
            }
            streak.succeeded();
            streak.succeeded();
        });
        let expected = [
            "WARN sync.failed stage=streak_test kind=offline consecutive=1",
            "WARN sync.failed stage=streak_test kind=server_error consecutive=3",
            "INFO sync.recovered after=4",
        ];
        let ours: Vec<String> = lines
            .into_iter()
            .filter(|line| line.contains("stage=streak_test") || line.ends_with("after=4"))
            .collect();
        assert_eq!(ours, expected);
        assert_eq!(streak.count, 0);
    }

    #[test]
    fn should_record_a_check_backlog_once_and_its_end_after_the_runs_it_took() {
        let mut backlog = CheckBacklog::default();
        // Tests share the log, so this backlog uses a count no other test writes.
        let lines = crate::diagnostics::test_log::lines_during(|| {
            backlog.emptied();
            backlog.left_queued(9_871, 12, CheckStop::Deadline);
            backlog.left_queued(9_870, 0, CheckStop::RunBudget);
            backlog.left_queued(9_869, 0, CheckStop::Deadline);
            backlog.emptied();
            backlog.emptied();
        });
        let ours: Vec<String> = lines
            .into_iter()
            .filter(|line| line.contains("left=987") || line.ends_with("caught_up after=3"))
            .collect();
        assert_eq!(
            ours,
            [
                "INFO checks.backlog left=9871 held=12 stop=deadline",
                "INFO checks.caught_up after=3",
            ]
        );
    }

    const STORED_EXPIRY: &str = "2026-11-23T07:00:00Z";
    const STORED_EXPIRY_HEADER: &str = "2026-11-23 07:00:00 UTC";
    const WAIT_LIMIT: Duration = Duration::from_secs(10);

    #[derive(Debug, Clone, PartialEq, Eq)]
    enum Event {
        InboxChanged(InboxChangeSource),
        Status(SyncStatus),
        Session(Session),
        Alerts(Vec<AlertItem>, i64),
        Badge(i64),
    }

    #[derive(Default)]
    struct Recorder {
        events: Mutex<Vec<Event>>,
    }

    impl Recorder {
        fn events(&self) -> Vec<Event> {
            self.events.lock().unwrap().clone()
        }

        fn inbox_change_sources(&self) -> Vec<InboxChangeSource> {
            self.events()
                .into_iter()
                .filter_map(|event| match event {
                    Event::InboxChanged(source) => Some(source),
                    _ => None,
                })
                .collect()
        }

        fn statuses(&self) -> Vec<SyncStatus> {
            self.events()
                .into_iter()
                .filter_map(|event| match event {
                    Event::Status(status) => Some(status),
                    _ => None,
                })
                .collect()
        }

        fn alert_batches(&self) -> Vec<Vec<AlertItem>> {
            self.events()
                .into_iter()
                .filter_map(|event| match event {
                    Event::Alerts(items, _) => Some(items),
                    _ => None,
                })
                .collect()
        }

        fn alert_account_ids(&self) -> Vec<i64> {
            self.events()
                .into_iter()
                .filter_map(|event| match event {
                    Event::Alerts(_, account_id) => Some(account_id),
                    _ => None,
                })
                .collect()
        }

        fn badges(&self) -> Vec<i64> {
            self.events()
                .into_iter()
                .filter_map(|event| match event {
                    Event::Badge(unread) => Some(unread),
                    _ => None,
                })
                .collect()
        }

        fn sessions(&self) -> Vec<Session> {
            self.events()
                .into_iter()
                .filter_map(|event| match event {
                    Event::Session(session) => Some(session),
                    _ => None,
                })
                .collect()
        }
    }

    impl SyncEvents for Recorder {
        fn inbox_changed(&self, source: InboxChangeSource) {
            self.events
                .lock()
                .unwrap()
                .push(Event::InboxChanged(source));
        }

        fn sync_status(&self, status: &SyncStatus) {
            self.events
                .lock()
                .unwrap()
                .push(Event::Status(status.clone()));
        }

        fn session_changed(&self, session: &Session) {
            self.events
                .lock()
                .unwrap()
                .push(Event::Session(session.clone()));
        }

        fn alerts(&self, items: &[AlertItem], account_id: i64) {
            self.events
                .lock()
                .unwrap()
                .push(Event::Alerts(items.to_vec(), account_id));
        }

        fn badge(&self, unread: i64) {
            self.events.lock().unwrap().push(Event::Badge(unread));
        }
    }

    #[test]
    fn should_record_a_new_line_when_the_cause_changes_inside_a_streak() {
        let mut streak = FailureStreak::default();
        let lines = crate::diagnostics::test_log::lines_on_this_thread(|| {
            for (kind, cause) in [
                (FailureKind::Offline, Some(OfflineCause::Dns)),
                (FailureKind::Offline, Some(OfflineCause::Dns)),
                (FailureKind::Offline, Some(OfflineCause::Timeout)),
                (FailureKind::Other, None),
                (FailureKind::Other, None),
            ] {
                streak.failed("poll", kind, cause);
            }
        });
        assert_eq!(
            lines,
            [
                "WARN sync.failed stage=poll kind=offline consecutive=1 cause=dns",
                "WARN sync.failed stage=poll kind=offline consecutive=3 cause=timeout",
                "WARN sync.failed stage=poll kind=other consecutive=4",
            ]
        );
    }

    #[test]
    fn should_name_the_later_step_that_could_not_reach_github() {
        // One thread runs the whole case, so the capture holds only its own lines.
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let lines = crate::diagnostics::test_log::lines_on_this_thread(|| {
            runtime.block_on(async {
                let server = start_server().await;
                mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
                let mut harness = Harness::new(&server.uri());
                // The listings use REST and answer; the activity check uses GraphQL.
                let mut config = mock_config(&server.uri());
                config.graphql_url = format!("http://{}/graphql", reserve_closed_port());
                harness.shared.github = GitHubClient::new(&config).unwrap();
                let mut syncer = harness.syncer();
                let result = syncer.run_work(Work::Poll).await;
                syncer.settle(result).await;
            });
        });
        let failed: Vec<&String> = lines
            .iter()
            .filter(|line| line.contains("sync.failed"))
            .collect();
        assert_eq!(
            failed,
            ["WARN sync.failed stage=activity_checks kind=offline consecutive=1 cause=connect"]
        );
    }

    #[tokio::test]
    async fn should_name_a_repeated_run_from_its_first_step() {
        let harness = Harness::new(&format!("http://{}", reserve_closed_port()));
        let mut syncer = harness.syncer();
        syncer.stage = "ci_links";
        let token = SecretString::from("ghp_mock");
        assert!(syncer.run_with_token(Work::Poll, &token).await.is_err());
        assert_eq!(syncer.stage, "poll");
    }

    /// Reports each requested wait, then waits for the test to release it.
    struct ScriptedSleeper {
        requests: mpsc::UnboundedSender<Duration>,
        release: Arc<tokio::sync::Mutex<mpsc::UnboundedReceiver<()>>>,
        clock: Arc<SkewedClock>,
    }

    /// The system time plus the waits the test has released, so the client sees a wait pass
    /// without the test sleeping.
    struct SkewedClock {
        skew: Mutex<SignedDuration>,
    }

    impl SkewedClock {
        fn advance(&self, secs: i64) {
            *self.skew.lock().unwrap() += SignedDuration::from_secs(secs);
        }
    }

    impl Clock for SkewedClock {
        fn now(&self) -> Timestamp {
            Timestamp::now() + *self.skew.lock().unwrap()
        }
    }

    impl Sleeper for ScriptedSleeper {
        fn sleep(&self, duration: Duration) -> SleepFuture {
            let requests = self.requests.clone();
            let release = Arc::clone(&self.release);
            let clock = Arc::clone(&self.clock);
            Box::pin(async move {
                let _ = requests.send(duration);
                release.lock().await.recv().await;
                *clock.skew.lock().unwrap() += SignedDuration::try_from(duration).unwrap();
            })
        }
    }

    struct Harness {
        _tmp: TempDir,
        credentials: Arc<FileStore>,
        shared: SyncShared,
        recorder: Arc<Recorder>,
        sleeps: mpsc::UnboundedReceiver<Duration>,
        release: mpsc::UnboundedSender<()>,
        screen: watch::Sender<bool>,
        clock: Arc<SkewedClock>,
    }

    impl Harness {
        fn new(api_url: &str) -> Self {
            let tmp = tempfile::tempdir().unwrap();
            let conn = db::open(&tmp.path().join("test.sqlite3")).unwrap();
            let account = Account {
                id: ACCOUNT_ID,
                login: "mockuser".to_owned(),
                avatar_url: "https://avatars/42".to_owned(),
            };
            account::upsert(&conn, &account).unwrap();
            conn.execute(
                "UPDATE account SET check_version = ?1",
                params![CHECK_VERSION],
            )
            .unwrap();
            account::set_token_expires_at(&conn, Some(STORED_EXPIRY)).unwrap();
            let credentials = Arc::new(FileStore::in_dir(tmp.path()));
            credentials
                .set(ACCOUNT_ID, &Credential::pat("ghp_mock"))
                .unwrap();
            let recorder = Arc::new(Recorder::default());
            let (requests, sleeps) = mpsc::unbounded_channel();
            let (release, release_rx) = mpsc::unbounded_channel();
            let clock = Arc::new(SkewedClock {
                skew: Mutex::new(SignedDuration::ZERO),
            });
            let session = Arc::new(RwLock::new(Session {
                status: SessionStatus::SignedIn,
                account: Some(account),
                auth_method: Some(AuthMethod::Pat),
                token_expires_at: Some(STORED_EXPIRY.to_owned()),
                mock_mode: true,
            }));
            let screen = watch::Sender::new(false);
            let notify = Arc::clone(&recorder);
            let auth = Auth::new(
                &mock_config(api_url),
                Arc::clone(&credentials) as Arc<dyn CredentialStore>,
                Arc::clone(&session),
                Arc::new(move |session: &Session| notify.session_changed(session)),
            )
            .unwrap();
            let shared = SyncShared {
                github: mock_client(api_url).with_clock(Arc::clone(&clock) as Arc<dyn Clock>),
                auth: Arc::new(auth),
                db: Arc::new(Mutex::new(Some(conn))),
                session,
                recently_done: Arc::new(RecentlyDone::default()),
                status: Arc::new(Mutex::new(SyncStatus::idle(None, None))),
                events: Arc::clone(&recorder) as Arc<dyn SyncEvents>,
                sleeper: Arc::new(ScriptedSleeper {
                    requests,
                    release: Arc::new(tokio::sync::Mutex::new(release_rx)),
                    clock: Arc::clone(&clock),
                }),
                action_wake: Arc::new(Notify::new()),
                action_tick: SyncTick::default(),
                status_check_wake: Arc::new(Notify::new()),
                window_visible: watch::Sender::new(true).subscribe(),
                screen_locked: screen.subscribe(),
                clock: Arc::clone(&clock) as Arc<dyn Clock>,
            };
            Self {
                screen,
                clock,
                _tmp: tmp,
                credentials,
                shared,
                recorder,
                sleeps,
                release,
            }
        }

        fn syncer(&self) -> Syncer {
            Syncer::new(self.shared.clone(), Arc::new(AtomicBool::new(false)))
        }

        fn spawn(&self) -> (mpsc::Sender<SyncCommand>, tokio::task::JoinHandle<()>) {
            self.spawn_as(SyncStart::Launch)
        }

        fn spawn_as(
            &self,
            start: SyncStart,
        ) -> (mpsc::Sender<SyncCommand>, tokio::task::JoinHandle<()>) {
            let (commands, receiver) = mpsc::channel(COMMAND_BUFFER);
            let task = tokio::spawn(run(
                self.shared.clone(),
                receiver,
                Arc::new(AtomicBool::new(false)),
                start,
            ));
            (commands, task)
        }

        /// The next wait is the poll interval less the time the tick took, which is a few ms here.
        async fn assert_poll_wait(&mut self, interval_secs: u64) {
            let wait = self.next_sleep().await;
            let interval = Duration::from_secs(interval_secs);
            assert!(
                wait <= interval && interval - wait < Duration::from_secs(5),
                "{wait:?} is not about {interval:?}"
            );
        }

        async fn next_sleep(&mut self) -> Duration {
            tokio::time::timeout(WAIT_LIMIT, self.sleeps.recv())
                .await
                .expect("the loop did not ask to sleep")
                .unwrap()
        }

        fn wake(&self) {
            self.release.send(()).unwrap();
        }

        /// Makes every read of the saved sign-in fail, as a locked system keychain does.
        fn make_sign_in_unreadable(&self) {
            let path = self.credentials.path(ACCOUNT_ID);
            std::fs::remove_file(&path).unwrap();
            std::fs::create_dir(&path).unwrap();
        }

        fn make_sign_in_readable(&self) {
            std::fs::remove_dir(self.credentials.path(ACCOUNT_ID)).unwrap();
            self.credentials
                .set(ACCOUNT_ID, &Credential::pat("ghp_mock"))
                .unwrap();
        }

        fn execute(&self, sql: &str) {
            let db = lock_db(&self.shared.db);
            db.as_ref().unwrap().execute(sql, []).unwrap();
        }

        fn query<T: rusqlite::types::FromSql>(&self, sql: &str) -> T {
            let db = lock_db(&self.shared.db);
            db.as_ref()
                .unwrap()
                .query_row(sql, [], |row| row.get(0))
                .unwrap()
        }

        fn thread_count(&self, id: &str) -> i64 {
            let db = lock_db(&self.shared.db);
            db.as_ref()
                .unwrap()
                .query_row(
                    "SELECT COUNT(*) FROM thread WHERE id = ?1 AND is_done = 0",
                    params![id],
                    |row| row.get(0),
                )
                .unwrap()
        }

        fn poll_state(&self) -> PollState {
            let db = lock_db(&self.shared.db);
            poll_state::get(db.as_ref().unwrap()).unwrap()
        }

        fn put_poll_state(&self, state: &PollState) {
            let db = lock_db(&self.shared.db);
            poll_state::put(db.as_ref().unwrap(), state).unwrap();
        }

        fn seed(&self, ids: &[(&str, &str)]) {
            let page: Vec<Notification> = ids
                .iter()
                .map(|(id, updated_at)| {
                    serde_json::from_value(notification(id, updated_at)).unwrap()
                })
                .collect();
            let mut db = lock_db(&self.shared.db);
            let conn = db.as_mut().unwrap();
            let ctx = SyncContext::new("mockuser", &[], HashSet::new());
            let tx = conn.transaction().unwrap();
            apply_page(&tx, &ctx, &page, None).unwrap();
            tx.commit().unwrap();
            fill_activity(conn);
        }
    }

    fn notification(id: &str, updated_at: &str) -> Value {
        json!({
            "id": id, "unread": true, "reason": "subscribed", "updated_at": updated_at,
            "last_read_at": null,
            "subject": {
                "title": format!("Thread {id}"),
                "url": "https://api.github.com/repos/o/r/issues/1",
                "latest_comment_url": null, "type": "Issue"
            },
            "repository": {
                "name": "r", "full_name": "o/r", "private": false,
                "html_url": "https://github.com/o/r", "owner": { "login": "o", "avatar_url": "https://avatars.githubusercontent.com/u/1?v=4", "type": "Organization" }
            }
        })
    }

    fn page(items: &[(&str, &str)]) -> Value {
        Value::Array(
            items
                .iter()
                .map(|(id, updated_at)| notification(id, updated_at))
                .collect(),
        )
    }

    fn next_page_link(page_number: u32) -> String {
        format!(
            "<https://api.github.com/notifications?all=true&per_page=50&page={page_number}>; rel=\"next\""
        )
    }

    /// A mock GitHub whose done listing is empty unless a test mounts one with a higher priority.
    async fn start_server() -> MockServer {
        let server = MockServer::start().await;
        mount_empty_done_listing(&server).await;
        server
    }

    async fn mount_empty_done_listing(server: &MockServer) {
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param("is_done", "true"))
            .respond_with(ResponseTemplate::new(200).set_body_json(page(&[])))
            .with_priority(255)
            .mount(server)
            .await;
    }

    async fn mount_user(server: &MockServer, expiry_header: &str) {
        Mock::given(method("GET"))
            .and(path("/user"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(json!({"id": ACCOUNT_ID, "login": "mockuser", "avatar_url": "https://avatars/42"}))
                    .insert_header("x-oauth-scopes", "notifications, read:org, repo")
                    .insert_header("github-authentication-token-expiration", expiry_header),
            )
            .mount(server)
            .await;
    }

    async fn mount_teams(server: &MockServer, teams: Value) {
        Mock::given(method("GET"))
            .and(path("/user/teams"))
            .respond_with(ResponseTemplate::new(200).set_body_json(teams))
            .mount(server)
            .await;
    }

    async fn mount_teams_failing(server: &MockServer, status: u16) {
        Mock::given(method("GET"))
            .and(path("/user/teams"))
            .respond_with(ResponseTemplate::new(status))
            .mount(server)
            .await;
    }

    async fn mount_signed_in_basics(server: &MockServer) {
        mount_user(server, STORED_EXPIRY_HEADER).await;
        mount_teams(server, json!([])).await;
    }

    /// Page 1 without `If-None-Match` returns `items` with `etag`; with it, a `304`.
    async fn mount_single_page_inbox(server: &MockServer, items: &[(&str, &str)], etag: &str) {
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .and(header("if-none-match", etag))
            .respond_with(ResponseTemplate::new(304).insert_header("etag", etag))
            .mount(server)
            .await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(page(items))
                    .insert_header("etag", etag),
            )
            .mount(server)
            .await;
    }

    async fn notification_requests(server: &MockServer) -> Vec<wiremock::Request> {
        server
            .received_requests()
            .await
            .unwrap()
            .into_iter()
            .filter(|request| {
                request.url.path() == "/notifications"
                    && !request.url.query_pairs().any(|(key, _)| key == "is_done")
            })
            .collect()
    }

    fn reserve_closed_port() -> std::net::SocketAddr {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.local_addr().unwrap()
    }

    #[tokio::test]
    async fn should_poll_at_the_larger_of_x_poll_interval_and_sixty_seconds() {
        let server = start_server().await;
        mount_signed_in_basics(&server).await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .and(header("if-none-match", "\"e1\""))
            .respond_with(
                ResponseTemplate::new(304)
                    .insert_header("etag", "\"e1\"")
                    .insert_header("x-poll-interval", "30"),
            )
            .up_to_n_times(1)
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .and(header("if-none-match", "\"e1\""))
            .respond_with(
                ResponseTemplate::new(304)
                    .insert_header("etag", "\"e1\"")
                    .insert_header("x-poll-interval", "120"),
            )
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(page(&[("1", "2026-11-16T06:00:00Z")]))
                    .insert_header("etag", "\"e1\"")
                    .insert_header("x-poll-interval", "30"),
            )
            .mount(&server)
            .await;
        let mut harness = Harness::new(&server.uri());
        let (_commands, _task) = harness.spawn();

        harness.assert_poll_wait(60).await;
        harness.wake();
        harness.assert_poll_wait(120).await;
        assert_eq!(harness.poll_state().poll_interval_secs, 120);
        assert_eq!(notification_requests(&server).await.len(), 3);
    }

    #[tokio::test]
    async fn should_send_the_stored_etag_verbatim_and_store_the_new_one_after_a_200() {
        let server = start_server().await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .and(query_param("all", "true"))
            .and(query_param("per_page", "50"))
            .and(header("if-none-match", "\"abc\""))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(page(&[("1", "2026-11-16T06:00:00Z")]))
                    .insert_header("etag", "\"def\"")
                    .insert_header("x-poll-interval", "90"),
            )
            .expect(1)
            .mount(&server)
            .await;
        let harness = Harness::new(&server.uri());
        harness.put_poll_state(&PollState {
            etag: Some("\"abc\"".to_owned()),
            ..PollState::default()
        });

        let mut syncer = harness.syncer();
        syncer.poll(&SecretString::from("ghp_mock")).await.unwrap();

        let requests = notification_requests(&server).await;
        assert_eq!(requests.len(), 1);
        let sent = &requests[0].headers;
        assert_eq!(sent.get("if-none-match").unwrap(), "\"abc\"");
        assert!(sent.get("if-modified-since").is_none());
        let state = harness.poll_state();
        assert_eq!(state.etag.as_deref(), Some("\"def\""));
        assert_eq!(state.poll_interval_secs, 90);
        assert_eq!(
            state.high_water_updated_at.as_deref(),
            Some("2026-11-16T06:00:00Z")
        );
        assert!(state.last_success_at.is_some());
        assert_eq!(harness.thread_count("1"), 1);
    }

    #[tokio::test]
    async fn should_wait_nothing_after_a_tick_that_took_longer_than_the_poll_interval() {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        let mut syncer = harness.syncer();
        syncer.tick_started = Instant::now()
            .checked_sub(syncer.poll_wait() + Duration::from_secs(30))
            .unwrap();

        let next = syncer.settle(Ok(())).await;

        assert!(matches!(next, Next::Continue(wait) if wait.is_zero()));
    }

    #[tokio::test]
    async fn should_wait_the_rest_of_the_poll_interval_after_a_shorter_tick() {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        let mut syncer = harness.syncer();
        syncer.tick_started = Instant::now().checked_sub(Duration::from_secs(20)).unwrap();

        let next = syncer.settle(Ok(())).await;

        let Next::Continue(wait) = next else {
            panic!("a successful tick continues");
        };
        let rest = syncer.poll_wait() - Duration::from_secs(20);
        assert!(
            wait <= rest && rest - wait < Duration::from_secs(5),
            "{wait:?}"
        );
    }

    #[tokio::test]
    async fn should_emit_no_inbox_changed_after_a_304() {
        let server = start_server().await;
        mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
        let harness = Harness::new(&server.uri());
        harness.mark_first_sync_done();
        harness.put_poll_state(&PollState {
            etag: Some("\"e1\"".to_owned()),
            ..PollState::default()
        });

        let mut syncer = harness.syncer();
        let result = syncer.run_work(Work::Poll).await;
        assert!(matches!(syncer.settle(result).await, Next::Continue(_)));

        assert!(harness.recorder.inbox_change_sources().is_empty());
        assert!(harness.recorder.alert_batches().is_empty());
        assert!(harness.recorder.badges().is_empty());
        let statuses = harness.recorder.statuses();
        assert_eq!(statuses.len(), 1);
        assert_eq!(statuses[0].state, SyncState::Idle);
        assert!(statuses[0].last_updated_at.is_some());
        assert_eq!(harness.thread_count("1"), 0);
    }

    #[tokio::test]
    async fn should_emit_inbox_changed_after_a_changed_poll() {
        let server = start_server().await;
        mount_single_page_inbox(
            &server,
            &[("2", "2026-11-16T07:00:00Z"), ("1", "2026-11-16T06:00:00Z")],
            "\"e2\"",
        )
        .await;
        let harness = Harness::new(&server.uri());
        harness.seed(&[("1", "2026-11-16T06:00:00Z")]);
        harness.put_poll_state(&PollState {
            etag: Some("\"e1\"".to_owned()),
            high_water_updated_at: Some("2026-11-16T06:00:00Z".to_owned()),
            ..PollState::default()
        });

        let mut syncer = harness.syncer();
        let result = syncer.run_work(Work::Poll).await;
        syncer.settle(result).await;

        let events = harness.recorder.events();
        assert!(matches!(
            &events[0],
            Event::InboxChanged(InboxChangeSource::FirstSync)
        ));
        assert!(matches!(&events[1], Event::Badge(2)));
        assert!(matches!(&events[2], Event::Status(status) if status.state == SyncState::Idle));
    }

    #[tokio::test]
    async fn should_set_rate_limited_and_skip_requests_until_resume_at() {
        let server = start_server().await;
        Mock::given(method("GET"))
            .and(path("/user"))
            .respond_with(
                ResponseTemplate::new(403)
                    .set_body_json(json!({"message": "API rate limit exceeded"}))
                    .insert_header("retry-after", "120"),
            )
            .up_to_n_times(1)
            .mount(&server)
            .await;
        mount_signed_in_basics(&server).await;
        mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
        let mut harness = Harness::new(&server.uri());

        let before = Timestamp::now();
        let (commands, _task) = harness.spawn();
        let first_wait = harness.next_sleep().await;
        let after = Timestamp::now();

        let status = harness.recorder.statuses().last().cloned().unwrap();
        let SyncState::RateLimited { resume_at } = status.state else {
            panic!("expected a rate limit, got {:?}", status.state);
        };
        let resume_at = resume_at.parse::<Timestamp>().unwrap();
        let earliest = before + SignedDuration::from_secs(119);
        let latest = after + SignedDuration::from_secs(120);
        assert!(resume_at >= earliest && resume_at <= latest, "{resume_at}");
        assert!(first_wait > Duration::from_secs(118) && first_wait <= Duration::from_secs(120));
        assert_eq!(server.received_requests().await.unwrap().len(), 1);

        commands.send(SyncCommand::CheckNow).await.unwrap();
        let second_wait = harness.next_sleep().await;
        assert!(second_wait > Duration::from_secs(117) && second_wait <= Duration::from_secs(120));
        commands.send(SyncCommand::RefreshNow).await.unwrap();
        harness.next_sleep().await;
        assert_eq!(server.received_requests().await.unwrap().len(), 1);

        harness.wake();
        harness.assert_poll_wait(60).await;
        let last = harness.recorder.statuses().last().cloned().unwrap();
        assert_eq!(last.state, SyncState::Idle);
        assert_eq!(harness.thread_count("1"), 1);
    }

    #[tokio::test]
    async fn should_go_offline_on_connection_failure_and_recover_on_the_next_request() {
        let addr = reserve_closed_port();
        let mut harness = Harness::new(&format!("http://{addr}"));
        let (_commands, _task) = harness.spawn();

        assert_eq!(harness.next_sleep().await, OFFLINE_RETRY);
        let offline = harness.recorder.statuses().last().cloned().unwrap();
        assert_eq!(offline.state, SyncState::Offline);
        assert_eq!(offline.last_updated_at, None);

        let listener = TcpListener::bind(addr).expect("the reserved port was taken");
        let server = MockServer::builder().listener(listener).start().await;
        mount_signed_in_basics(&server).await;
        mount_empty_done_listing(&server).await;
        mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;

        harness.wake();
        harness.assert_poll_wait(60).await;
        let recovered = harness.recorder.statuses().last().cloned().unwrap();
        assert_eq!(recovered.state, SyncState::Idle);
        assert!(recovered.last_updated_at.is_some());
        assert_eq!(harness.thread_count("1"), 1);
    }

    async fn start_server_at(address: std::net::SocketAddr) -> MockServer {
        let listener = TcpListener::bind(address).expect("the reserved port was taken");
        let server = MockServer::builder().listener(listener).start().await;
        mount_signed_in_basics(&server).await;
        mount_empty_done_listing(&server).await;
        server
    }

    fn an_old_walk_start() -> Option<Timestamp> {
        Some(Timestamp::now() - SignedDuration::from_secs(2 * WALK_INTERVAL_SECS))
    }

    #[tokio::test]
    async fn should_walk_again_after_a_due_walk_could_not_reach_github() {
        let address = reserve_closed_port();
        let harness = Harness::new(&format!("http://{address}"));
        // A poll stops at page 1 below this mark, so only a walk asks for page 2.
        harness.put_poll_state(&PollState {
            high_water_updated_at: Some("2026-11-16T07:00:00Z".to_owned()),
            ..PollState::default()
        });
        let mut syncer = harness.syncer();
        syncer.walk_started_at = an_old_walk_start();
        let offline = syncer.run_work(Work::Reconcile).await;
        assert!(matches!(offline, Err(Failure::Offline(_))), "{offline:?}");

        let server = start_server_at(address).await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .and(query_param("page", "2"))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(page(&[("b", "2026-11-16T05:00:00Z")])),
            )
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(page(&[("a", "2026-11-16T06:00:00Z")]))
                    .insert_header("link", next_page_link(2)),
            )
            .mount(&server)
            .await;
        let retry = scheduled_work(Work::Reconcile, syncer.walk_started_at, Timestamp::now());
        syncer.run_work(retry).await.unwrap();

        assert_eq!(harness.thread_count("b"), 1);
    }

    #[tokio::test]
    async fn should_stay_offline_until_github_answers_a_retried_launch_or_walk() {
        for (work, walk_started_at) in
            [(Work::Launch, None), (Work::Reconcile, an_old_walk_start())]
        {
            let address = reserve_closed_port();
            let harness = Harness::new(&format!("http://{address}"));
            let mut syncer = harness.syncer();
            syncer.walk_started_at = walk_started_at;
            for _ in 0..2 {
                let offline = syncer.run_work(work).await;
                syncer.settle(offline).await;
            }

            let server = start_server_at(address).await;
            mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
            let answered = syncer.run_work(work).await;
            syncer.settle(answered).await;

            let states: Vec<SyncState> = harness
                .recorder
                .statuses()
                .into_iter()
                .map(|status| status.state)
                .collect();
            assert_eq!(
                states,
                [
                    SyncState::Syncing,
                    SyncState::Offline,
                    SyncState::Syncing,
                    SyncState::Idle
                ],
                "{work:?}"
            );
        }
    }

    #[tokio::test]
    async fn should_stop_paging_at_items_at_or_below_the_high_water_mark() {
        let server = start_server().await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .and(query_param("page", "2"))
            .respond_with(ResponseTemplate::new(200).set_body_json(page(&[])))
            .expect(0)
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .and(query_param_is_missing("page"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(page(&[
                        ("new", "2026-11-16T06:00:00Z"),
                        ("known", "2026-11-16T05:00:00Z"),
                    ]))
                    .insert_header("etag", "\"e2\"")
                    .insert_header("link", next_page_link(2)),
            )
            .expect(1)
            .mount(&server)
            .await;
        let harness = Harness::new(&server.uri());
        harness.put_poll_state(&PollState {
            etag: Some("\"e1\"".to_owned()),
            high_water_updated_at: Some("2026-11-16T05:00:00Z".to_owned()),
            ..PollState::default()
        });

        harness
            .syncer()
            .poll(&SecretString::from("ghp_mock"))
            .await
            .unwrap();

        assert_eq!(
            harness.poll_state().high_water_updated_at.as_deref(),
            Some("2026-11-16T06:00:00Z")
        );
        server.verify().await;
    }

    #[tokio::test]
    async fn should_follow_next_links_while_every_item_is_newer_than_the_high_water_mark() {
        let server = start_server().await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .and(query_param("page", "2"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(page(&[("known", "2026-11-16T05:00:00Z")]))
                    .insert_header("link", next_page_link(3)),
            )
            .expect(1)
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .and(query_param("page", "3"))
            .respond_with(ResponseTemplate::new(200).set_body_json(page(&[])))
            .expect(0)
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .and(query_param_is_missing("page"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(page(&[("new", "2026-11-16T06:00:00Z")]))
                    .insert_header("link", next_page_link(2)),
            )
            .mount(&server)
            .await;
        let harness = Harness::new(&server.uri());
        harness.put_poll_state(&PollState {
            high_water_updated_at: Some("2026-11-16T05:00:00Z".to_owned()),
            ..PollState::default()
        });

        harness
            .syncer()
            .poll(&SecretString::from("ghp_mock"))
            .await
            .unwrap();

        assert_eq!(harness.thread_count("new"), 1);
        assert_eq!(harness.thread_count("known"), 1);
        server.verify().await;
    }

    #[tokio::test]
    async fn should_mark_nothing_done_when_a_reconcile_fails_on_a_later_page() {
        let server = start_server().await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .and(query_param("page", "2"))
            .respond_with(ResponseTemplate::new(500).set_body_json(json!({"message": "boom"})))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .and(query_param_is_missing("page"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(page(&[("a", "2026-11-16T06:00:00Z")]))
                    .insert_header("etag", "\"walk\"")
                    .insert_header("link", next_page_link(2)),
            )
            .mount(&server)
            .await;
        let harness = Harness::new(&server.uri());
        harness.seed(&[("old", "2026-11-01T00:00:00Z")]);
        harness.put_poll_state(&PollState {
            etag: Some("\"before\"".to_owned()),
            ..PollState::default()
        });

        let mut syncer = harness.syncer();
        let result = syncer.reconcile(&SecretString::from("ghp_mock")).await;

        assert_eq!(result, Err(Failure::Other));
        assert_eq!(harness.thread_count("old"), 1);
        assert_eq!(harness.thread_count("a"), 1);
        assert_eq!(harness.poll_state().etag.as_deref(), Some("\"before\""));
    }

    fn at(time: &str) -> Timestamp {
        time.parse::<Timestamp>().unwrap()
    }

    #[test]
    fn should_treat_a_walk_as_due_only_outside_the_hour_after_the_last_start() {
        let started = Some(at("2026-11-23T10:00:00Z"));
        for (last, now, due) in [
            (None, "2026-11-23T10:00:00Z", true),
            (started, "2026-11-23T10:00:00Z", false),
            (started, "2026-11-23T10:59:59Z", false),
            (started, "2026-11-23T11:00:00Z", true),
            (started, "2026-11-23T09:59:00Z", true),
        ] {
            assert_eq!(walk_due(last, at(now)), due, "{last:?} {now}");
        }
    }

    #[test]
    fn should_pick_the_work_after_a_refresh() {
        let started = Some(at("2026-11-23T10:00:00Z"));
        let launch_now = at("2026-11-23T10:00:00Z");
        let cases = [
            (
                "page one until a walk is due",
                Work::Poll,
                started,
                at("2026-11-23T10:30:00Z"),
                Work::RefreshCheck,
            ),
            (
                "a walk once one is due",
                Work::Poll,
                started,
                at("2026-11-23T11:00:00Z"),
                Work::Reconcile,
            ),
            (
                "a retrying refresh check upgrades to a walk once one is due",
                Work::RefreshCheck,
                started,
                at("2026-11-23T11:10:00Z"),
                Work::Reconcile,
            ),
            (
                "launch stays launch",
                Work::Launch,
                None,
                launch_now,
                Work::Launch,
            ),
            (
                "a pending walk stays pending",
                Work::Reconcile,
                Some(launch_now),
                launch_now,
                Work::Reconcile,
            ),
        ];
        for (name, current, started, now, expected) in cases {
            assert_eq!(refresh_work(current, started, now), expected, "case {name}");
        }
    }

    #[test]
    fn should_pick_the_scheduled_work() {
        let started = Some(at("2026-11-23T10:00:00Z"));
        let cases = [
            (
                "poll in between walks",
                Work::Poll,
                at("2026-11-23T10:59:00Z"),
                Work::Poll,
            ),
            (
                "a walk once an hour",
                Work::Poll,
                at("2026-11-23T11:00:00Z"),
                Work::Reconcile,
            ),
            (
                "a refresh check is retried",
                Work::RefreshCheck,
                at("2026-11-23T10:30:00Z"),
                Work::RefreshCheck,
            ),
            (
                "poll after a failed walk until the next one is due",
                Work::Reconcile,
                at("2026-11-23T10:01:00Z"),
                Work::Poll,
            ),
            (
                "poll after a launch whose walk has started",
                Work::Launch,
                at("2026-11-23T10:01:00Z"),
                Work::Poll,
            ),
            (
                "a walk when a launch's walk is due again",
                Work::Launch,
                at("2026-11-23T11:00:00Z"),
                Work::Reconcile,
            ),
        ];
        for (name, current, now, expected) in cases {
            assert_eq!(
                scheduled_work(current, started, now),
                expected,
                "case {name}"
            );
        }
    }

    #[test]
    fn should_retry_launch_as_launch_until_its_walk_starts() {
        assert_eq!(
            scheduled_work(Work::Launch, None, at("2026-11-23T10:01:00Z")),
            Work::Launch
        );
    }

    fn ci_notification(id: &str, updated_at: &str) -> Value {
        let mut value = notification(id, updated_at);
        value["reason"] = json!("ci_activity");
        value["subject"] = json!({
            "title": "Notification test workflow run failed for feat/login-form branch",
            "url": null, "latest_comment_url": null, "type": "CheckSuite"
        });
        value
    }

    /// Names a fork's pull request on the branch of `ci_notification`, so linking it goes on to
    /// read the branch's runs.
    async fn mount_ci_branch_pull_request(server: &MockServer) {
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(
                json!({"operationName": "BranchPullRequestsBatch"}),
            ))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "data": {"t0": {"pullRequests": {"nodes": [{
                    "number": 1, "title": "Fix login", "isCrossRepository": true,
                    "headRefName": "feat/login-form", "headRefOid": "abc",
                    "viewerDidAuthor": false, "author": null, "authorAssociation": "NONE",
                    "state": "OPEN", "isDraft": false,
                    "baseRepository": {"viewerPermission": "READ"},
                }]}}},
            })))
            .mount(server)
            .await;
    }

    #[tokio::test]
    async fn should_walk_once_and_poll_afterwards_when_ci_linking_keeps_failing() {
        let server = start_server().await;
        mount_ci_branch_pull_request(&server).await;
        mount_signed_in_basics(&server).await;
        Mock::given(method("GET"))
            .and(path("/repos/o/r/actions/runs"))
            .respond_with(ResponseTemplate::new(500).set_body_json(json!({"message": "boom"})))
            .mount(&server)
            .await;
        let ci_page = Value::Array(vec![ci_notification("ci", "2026-11-16T06:00:00Z")]);
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .and(header("if-none-match", "\"e1\""))
            .respond_with(ResponseTemplate::new(304).insert_header("etag", "\"e1\""))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(ci_page)
                    .insert_header("etag", "\"e1\""),
            )
            .mount(&server)
            .await;
        let mut harness = Harness::new(&server.uri());
        let (_commands, _task) = harness.spawn();

        // The launch walk's page 1 and its recheck, then one conditional poll per retry.
        for ticks in 1..=4 {
            harness.assert_poll_wait(60).await;
            assert_eq!(
                notification_requests(&server).await.len(),
                if ticks == 1 { 2 } else { 1 + ticks },
                "after tick {ticks}"
            );
            harness.wake();
        }

        assert_eq!(requests_to(&server, "/user").await, 1);
        // The third failure gives up on the run, so the fourth tick asks nothing.
        assert_eq!(requests_to(&server, "/repos/o/r/actions/runs").await, 3);
        let last = harness.recorder.statuses().last().cloned().unwrap();
        assert_eq!(last.state, SyncState::Idle);
        assert!(last.last_updated_at.is_some());
    }

    #[tokio::test]
    async fn should_wake_the_action_queue_when_only_ci_linking_fails() {
        let server = start_server().await;
        mount_ci_branch_pull_request(&server).await;
        mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
        Mock::given(method("GET"))
            .and(path("/repos/o/r/actions/runs"))
            .respond_with(ResponseTemplate::new(500))
            .mount(&server)
            .await;
        let harness = Harness::new(&server.uri());
        harness.seed_values(vec![ci_notification("ci", "2026-11-16T06:00:00Z")]);
        let mut syncer = harness.syncer();

        let result = syncer.run_work(Work::Poll).await;

        assert_eq!(result, Ok(()));
        assert!(matches!(syncer.settle(result).await, Next::Continue(_)));
        assert!(woke(&harness.shared.action_wake).await);
        assert_eq!(requests_to(&server, "/repos/o/r/actions/runs").await, 1);
    }

    #[tokio::test]
    async fn should_not_rerun_launch_after_a_deep_listing_page_fails_and_back_off_between_retries()
    {
        let server = start_server().await;
        mount_signed_in_basics(&server).await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .and(query_param("page", "2"))
            .respond_with(ResponseTemplate::new(500).set_body_json(json!({"message": "boom"})))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .and(query_param_is_missing("page"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(page(&[("a", "2026-11-16T06:00:00Z")]))
                    .insert_header("etag", "\"walk\"")
                    .insert_header("link", next_page_link(2)),
            )
            .mount(&server)
            .await;
        let mut harness = Harness::new(&server.uri());
        let (_commands, _task) = harness.spawn();

        for minutes in [1, 2, 4, 5, 5] {
            assert_eq!(
                harness.next_sleep().await,
                Duration::from_secs(minutes * 60)
            );
            harness.wake();
        }

        assert_eq!(requests_to(&server, "/user").await, 1);
    }

    #[tokio::test]
    async fn should_start_the_failure_waits_over_after_a_success() {
        let server = start_server().await;
        mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
        let harness = Harness::new(&server.uri());
        let mut syncer = harness.syncer();
        let mut waits = Vec::new();
        for result in [
            Err(Failure::Other),
            Err(Failure::Other),
            Ok(()),
            Err(Failure::Other),
        ] {
            match syncer.settle(result).await {
                Next::Retry(wait) => waits.push(wait.as_secs()),
                Next::Continue(_) => {}
                Next::WaitForCommand | Next::Stop => panic!("the loop stopped retrying"),
            }
        }
        assert_eq!(waits, [60, 120, 60]);
    }

    fn failing_retry_at(status: &SyncStatus) -> Timestamp {
        match &status.state {
            SyncState::Failing { retry_at } => retry_at.parse().unwrap(),
            other => panic!("expected Failing, got {other:?}"),
        }
    }

    fn after_a_good_sync(harness: &Harness) {
        harness.put_poll_state(&PollState {
            last_success_at: Some("2026-11-16T06:00:00Z".to_owned()),
            ..PollState::default()
        });
    }

    #[tokio::test]
    async fn should_report_failing_on_the_second_failed_sync_in_a_row_and_clear_it_on_a_good_one() {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        after_a_good_sync(&harness);
        let mut syncer = harness.syncer();

        syncer.settle(Err(Failure::Other)).await;
        assert_eq!(syncer.status.state, SyncState::Idle);
        syncer.settle(Err(Failure::Other)).await;
        assert!(matches!(syncer.status.state, SyncState::Failing { .. }));
        syncer.settle(Ok(())).await;
        assert_eq!(syncer.status.state, SyncState::Idle);
        syncer.settle(Err(Failure::Other)).await;
        assert_eq!(syncer.status.state, SyncState::Idle);
    }

    /// Whether `settle` woke the status check: a listener armed before it reports the wake.
    async fn wakes_status_check(syncer: &mut Syncer, result: Result<(), Failure>) -> bool {
        let wake = Arc::clone(&syncer.shared.status_check_wake);
        let mut notified = std::pin::pin!(wake.notified());
        notified.as_mut().enable();
        syncer.settle(result).await;
        let mut context = std::task::Context::from_waker(std::task::Waker::noop());
        notified.as_mut().poll(&mut context).is_ready()
    }

    #[tokio::test]
    async fn should_wake_the_status_check_once_when_the_sync_starts_failing() {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        after_a_good_sync(&harness);
        let mut syncer = harness.syncer();

        assert!(!wakes_status_check(&mut syncer, Err(Failure::Other)).await);
        assert!(wakes_status_check(&mut syncer, Err(Failure::Other)).await);
        assert!(!wakes_status_check(&mut syncer, Err(Failure::Other)).await);
        assert!(!wakes_status_check(&mut syncer, Ok(())).await);
    }

    #[tokio::test]
    async fn should_report_failing_at_once_when_no_sync_has_ever_succeeded() {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        let mut syncer = harness.syncer();

        syncer.settle(Err(Failure::Other)).await;

        assert!(matches!(syncer.status.state, SyncState::Failing { .. }));
    }

    #[tokio::test]
    async fn should_carry_the_time_of_the_next_sync_in_failing() {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        after_a_good_sync(&harness);
        let mut syncer = harness.syncer();

        syncer.settle(Err(Failure::Other)).await;
        let before = Timestamp::now();
        syncer.settle(Err(Failure::Other)).await;

        let wait = failing_retry_at(&syncer.status) - before;
        assert!(
            wait >= SignedDuration::from_secs(119) && wait <= SignedDuration::from_secs(122),
            "the second failure waits 120 seconds, got {wait}"
        );
        let published = harness.recorder.statuses();
        assert_eq!(
            failing_retry_at(published.last().unwrap()),
            failing_retry_at(&syncer.status)
        );
    }

    #[tokio::test]
    async fn should_record_the_walk_start_time_even_when_the_walk_fails() {
        let server = start_server().await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .respond_with(ResponseTemplate::new(500).set_body_json(json!({"message": "boom"})))
            .mount(&server)
            .await;
        let harness = Harness::new(&server.uri());
        let before = Timestamp::now();

        let mut syncer = harness.syncer();
        let result = syncer.reconcile(&SecretString::from("ghp_mock")).await;

        assert_eq!(result, Err(Failure::Other));
        assert!(
            syncer
                .walk_started_at
                .is_some_and(|started| started >= before)
        );
    }

    #[tokio::test]
    async fn should_send_one_conditional_request_with_the_syncing_state_on_refresh_after_launch() {
        let server = start_server().await;
        mount_signed_in_basics(&server).await;
        mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
        let mut harness = Harness::new(&server.uri());
        let (commands, _task) = harness.spawn();
        harness.next_sleep().await;
        assert_eq!(notification_requests(&server).await.len(), 2);

        commands.send(SyncCommand::RefreshNow).await.unwrap();
        harness.next_sleep().await;

        let requests = notification_requests(&server).await;
        assert_eq!(requests.len(), 3);
        assert_eq!(requests[2].headers.get("if-none-match").unwrap(), "\"e1\"");
        let states: Vec<SyncState> = harness
            .recorder
            .statuses()
            .into_iter()
            .map(|status| status.state)
            .collect();
        assert_eq!(
            states[states.len() - 2..],
            [SyncState::Syncing, SyncState::Idle]
        );
    }

    #[tokio::test]
    async fn should_skip_the_user_request_in_the_first_launch_after_a_sign_in() {
        let server = start_server().await;
        mount_signed_in_basics(&server).await;
        mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
        let mut harness = Harness::new(&server.uri());
        let (_commands, _task) = harness.spawn_as(SyncStart::AfterSignIn);
        harness.next_sleep().await;

        assert_eq!(requests_to(&server, "/user").await, 0);
        assert_eq!(requests_to(&server, "/user/teams").await, 1);
        assert_eq!(harness.thread_count("1"), 1);
    }

    #[tokio::test]
    async fn should_send_the_user_request_in_a_launch_that_no_sign_in_started() {
        let server = start_server().await;
        mount_signed_in_basics(&server).await;
        mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
        let mut harness = Harness::new(&server.uri());
        let (_commands, _task) = harness.spawn_as(SyncStart::Launch);
        harness.next_sleep().await;

        assert_eq!(requests_to(&server, "/user").await, 1);
        assert_eq!(requests_to(&server, "/user/teams").await, 1);
    }

    #[tokio::test]
    async fn should_ask_for_the_user_again_when_the_launch_after_a_sign_in_is_retried() {
        let server = start_server().await;
        mount_user(&server, STORED_EXPIRY_HEADER).await;
        Mock::given(method("GET"))
            .and(path("/user/teams"))
            .respond_with(ResponseTemplate::new(401))
            .up_to_n_times(1)
            .with_priority(1)
            .mount(&server)
            .await;
        mount_teams(&server, json!([])).await;
        mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
        let harness = Harness::new(&server.uri());
        let token = SecretString::from("ghp_mock");
        let mut syncer = harness.syncer();
        syncer.user_checked_by_sign_in = true;

        assert_eq!(syncer.launch(&token).await, Err(Failure::Unauthorized));
        assert_eq!(requests_to(&server, "/user").await, 0);
        assert_eq!(syncer.launch(&token).await, Ok(()));
        assert_eq!(requests_to(&server, "/user").await, 1);
    }

    /// A team fetch that answers 500 once, then lists `mock-org/frontend`; a seeded team-mention
    /// thread whose check is current, so only a requeue checks it again.
    async fn harness_with_flaky_teams(server: &MockServer) -> Harness {
        mount_issue_check(server, 1, "ping @mock-org/frontend", "2026-11-16T06:00:00Z").await;
        mount_user(server, STORED_EXPIRY_HEADER).await;
        Mock::given(method("GET"))
            .and(path("/user/teams"))
            .respond_with(ResponseTemplate::new(500))
            .up_to_n_times(1)
            .with_priority(1)
            .mount(server)
            .await;
        mount_teams(
            server,
            json!([{"slug": "frontend", "organization": {"login": "mock-org"}}]),
        )
        .await;
        let page = json!([mention_notification(
            "t1",
            "2026-11-16T06:00:00Z",
            "team_mention",
            1
        )]);
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .respond_with(ResponseTemplate::new(200).set_body_json(page))
            .mount(server)
            .await;
        let harness = Harness::new(&server.uri());
        harness.seed_values(vec![mention_notification(
            "t1",
            "2026-11-16T06:00:00Z",
            "team_mention",
            1,
        )]);
        {
            let db = lock_db(&harness.shared.db);
            db.as_ref()
                .unwrap()
                .execute("UPDATE thread SET checked_for = updated_at", [])
                .unwrap();
        }
        harness
    }

    #[tokio::test]
    async fn should_fetch_teams_again_on_the_next_tick_and_requeue_when_the_set_changed() {
        let server = start_server().await;
        let harness = harness_with_flaky_teams(&server).await;
        let never_ends: Arc<dyn Sleeper> = Arc::new(NeverEnds);
        harness.shared.recently_done.hold("t1", &never_ends);
        let mut syncer = harness.syncer();

        syncer.run_work(Work::Launch).await.unwrap();
        assert_eq!(requests_to(&server, "/user/teams").await, 1);
        assert_eq!(harness.attention_of("t1"), None);

        syncer.run_work(Work::Poll).await.unwrap();
        assert_eq!(requests_to(&server, "/user/teams").await, 2);
        assert_eq!(harness.attention_of("t1").as_deref(), Some("team-mention"));
    }

    #[tokio::test]
    async fn should_stop_fetching_teams_on_ticks_once_a_fetch_succeeded() {
        let server = start_server().await;
        let harness = harness_with_flaky_teams(&server).await;
        let mut syncer = harness.syncer();

        syncer.run_work(Work::Launch).await.unwrap();
        syncer.run_work(Work::Poll).await.unwrap();
        syncer.run_work(Work::Poll).await.unwrap();
        syncer.run_work(Work::Reconcile).await.unwrap();

        assert_eq!(requests_to(&server, "/user/teams").await, 2);
    }

    #[tokio::test]
    async fn should_ask_for_teams_once_per_tick_without_failing_the_tick_while_the_fetch_keeps_failing()
     {
        let server = start_server().await;
        mount_user(&server, STORED_EXPIRY_HEADER).await;
        mount_teams_failing(&server, 500).await;
        mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
        let harness = Harness::new(&server.uri());
        let mut syncer = harness.syncer();

        syncer.run_work(Work::Launch).await.unwrap();
        syncer.run_work(Work::Poll).await.unwrap();
        syncer.run_work(Work::Poll).await.unwrap();

        assert_eq!(requests_to(&server, "/user/teams").await, 3);
    }

    #[tokio::test]
    async fn should_not_ask_for_teams_again_on_later_ticks_after_github_refuses_them() {
        let server = start_server().await;
        mount_user(&server, STORED_EXPIRY_HEADER).await;
        mount_teams_failing(&server, 403).await;
        mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
        let harness = Harness::new(&server.uri());
        let mut syncer = harness.syncer();

        syncer.run_work(Work::Launch).await.unwrap();
        syncer.run_work(Work::Poll).await.unwrap();
        syncer.run_work(Work::Poll).await.unwrap();

        assert_eq!(requests_to(&server, "/user/teams").await, 1);
    }

    #[tokio::test]
    async fn should_keep_a_thread_that_moves_to_page_one_during_a_reconcile_walk() {
        let server = start_server().await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .and(query_param("page", "2"))
            .respond_with(ResponseTemplate::new(200).set_body_json(page(&[])))
            .expect(1)
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .and(header("if-none-match", "\"walk\""))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(page(&[
                        ("moved", "2026-11-16T07:00:00Z"),
                        ("a", "2026-11-16T06:00:00Z"),
                    ]))
                    .insert_header("etag", "\"recheck\""),
            )
            .expect(1)
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .and(query_param_is_missing("page"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(page(&[("a", "2026-11-16T06:00:00Z")]))
                    .insert_header("etag", "\"walk\"")
                    .insert_header("link", next_page_link(2)),
            )
            .expect(1)
            .mount(&server)
            .await;
        let harness = Harness::new(&server.uri());
        harness.seed(&[
            ("a", "2026-11-16T06:00:00Z"),
            ("moved", "2026-11-10T00:00:00Z"),
            ("gone", "2026-11-01T00:00:00Z"),
        ]);

        let mut syncer = harness.syncer();
        syncer
            .reconcile(&SecretString::from("ghp_mock"))
            .await
            .unwrap();

        assert_eq!(harness.thread_count("moved"), 1);
        assert_eq!(harness.thread_count("a"), 1);
        assert_eq!(harness.thread_count("gone"), 0);
        let updated: String = harness.query("SELECT updated_at FROM thread WHERE id = 'moved'");
        assert_eq!(updated, "2026-11-16T07:00:00Z");
        let state = harness.poll_state();
        assert_eq!(state.etag.as_deref(), Some("\"recheck\""));
        assert_eq!(
            state.high_water_updated_at.as_deref(),
            Some("2026-11-16T07:00:00Z")
        );
        assert!(syncer.changes.changed);
        server.verify().await;
    }

    #[tokio::test]
    async fn should_keep_the_walk_etag_when_the_page_one_recheck_is_not_modified() {
        let server = start_server().await;
        mount_single_page_inbox(&server, &[("a", "2026-11-16T06:00:00Z")], "\"walk\"").await;
        let harness = Harness::new(&server.uri());

        harness
            .syncer()
            .reconcile(&SecretString::from("ghp_mock"))
            .await
            .unwrap();

        assert_eq!(harness.poll_state().etag.as_deref(), Some("\"walk\""));
        let requests = notification_requests(&server).await;
        assert_eq!(requests.len(), 2);
        assert!(requests[0].headers.get("if-none-match").is_none());
        assert_eq!(
            requests[1].headers.get("if-none-match").unwrap(),
            "\"walk\""
        );
    }

    #[tokio::test]
    async fn should_set_token_invalid_and_stop_on_a_401() {
        let server = start_server().await;
        Mock::given(method("GET"))
            .and(path("/user"))
            .respond_with(
                ResponseTemplate::new(401).set_body_json(json!({"message": "Bad credentials"})),
            )
            .mount(&server)
            .await;
        let harness = Harness::new(&server.uri());
        harness.seed(&[("kept", "2026-11-16T06:00:00Z")]);

        let (_commands, task) = harness.spawn();
        tokio::time::timeout(WAIT_LIMIT, task)
            .await
            .expect("the loop kept running")
            .unwrap();

        let sessions = harness.recorder.sessions();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].status, SessionStatus::TokenInvalid);
        assert_eq!(sessions[0].account.as_ref().unwrap().id, ACCOUNT_ID);
        assert_eq!(
            harness.shared.session.read().await.status,
            SessionStatus::TokenInvalid
        );
        assert_eq!(harness.thread_count("kept"), 1);
        assert_eq!(server.received_requests().await.unwrap().len(), 1);
    }

    fn oauth_with_time_left() -> Credential {
        let at = |secs: i64| rfc3339_secs(Timestamp::now() + SignedDuration::from_secs(secs));
        Credential::OAuth {
            access_token: "gho_old".into(),
            access_expires_at: Some(at(28_000)),
            refresh_token: Some("ghr_old".into()),
            refresh_expires_at: Some(at(15_897_600)),
        }
    }

    async fn mount_refresh(server: &MockServer, body: Value) {
        Mock::given(method("POST"))
            .and(path("/login/oauth/access_token"))
            .respond_with(ResponseTemplate::new(200).set_body_json(body))
            .mount(server)
            .await;
    }

    fn rotated_pair() -> Value {
        json!({
            "access_token": "gho_new", "refresh_token": "ghr_new",
            "expires_in": 28_800, "refresh_token_expires_in": 15_897_600,
        })
    }

    async fn requests_to(server: &MockServer, request_path: &str) -> usize {
        server
            .received_requests()
            .await
            .unwrap()
            .iter()
            .filter(|request| request.url.path() == request_path)
            .count()
    }

    async fn run_to_end(harness: &Harness) {
        let (_commands, task) = harness.spawn();
        tokio::time::timeout(WAIT_LIMIT, task)
            .await
            .expect("the loop kept running")
            .unwrap();
    }

    #[tokio::test]
    async fn should_refresh_once_and_retry_the_unit_after_a_401_on_an_oauth_token() {
        let server = start_server().await;
        mount_refresh(&server, rotated_pair()).await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .and(header("authorization", "Bearer gho_old"))
            .respond_with(ResponseTemplate::new(401))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .and(header("authorization", "Bearer gho_new"))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(page(&[("1", "2026-11-16T06:00:00Z")])),
            )
            .mount(&server)
            .await;
        let harness = Harness::new(&server.uri());
        harness
            .credentials
            .set(ACCOUNT_ID, &oauth_with_time_left())
            .unwrap();

        let mut syncer = harness.syncer();
        let result = syncer.run_work(Work::Poll).await;

        assert_eq!(result, Ok(()));
        assert_eq!(requests_to(&server, "/login/oauth/access_token").await, 1);
        assert_eq!(notification_requests(&server).await.len(), 2);
        assert_eq!(harness.thread_count("1"), 1);
        assert_eq!(
            harness
                .credentials
                .get(ACCOUNT_ID)
                .unwrap()
                .unwrap()
                .exposed_access_token(),
            "gho_new"
        );
    }

    #[tokio::test]
    async fn should_stop_after_one_refresh_when_the_new_token_also_gets_401() {
        let server = start_server().await;
        mount_refresh(&server, rotated_pair()).await;
        Mock::given(method("GET"))
            .and(path("/user"))
            .respond_with(ResponseTemplate::new(401))
            .mount(&server)
            .await;
        let harness = Harness::new(&server.uri());
        harness
            .credentials
            .set(ACCOUNT_ID, &oauth_with_time_left())
            .unwrap();

        run_to_end(&harness).await;

        assert_eq!(requests_to(&server, "/login/oauth/access_token").await, 1);
        assert_eq!(requests_to(&server, "/user").await, 2);
        let sessions = harness.recorder.sessions();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].status, SessionStatus::TokenInvalid);
    }

    #[tokio::test]
    async fn should_set_token_invalid_once_and_stop_when_the_refresh_is_refused() {
        let server = start_server().await;
        mount_refresh(&server, json!({"error": "bad_refresh_token"})).await;
        Mock::given(method("GET"))
            .and(path("/user"))
            .respond_with(ResponseTemplate::new(401))
            .mount(&server)
            .await;
        let harness = Harness::new(&server.uri());
        harness.seed(&[("kept", "2026-11-16T06:00:00Z")]);
        harness
            .credentials
            .set(ACCOUNT_ID, &oauth_with_time_left())
            .unwrap();

        run_to_end(&harness).await;

        assert_eq!(requests_to(&server, "/login/oauth/access_token").await, 1);
        assert_eq!(requests_to(&server, "/user").await, 1);
        let sessions = harness.recorder.sessions();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].status, SessionStatus::TokenInvalid);
        assert_eq!(harness.thread_count("kept"), 1);
    }

    #[test]
    fn should_record_one_expiry_when_the_sync_loop_also_sees_the_refused_refresh() {
        // One thread runs the loop and the mock refresh, so the capture holds only their lines.
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let lines = crate::diagnostics::test_log::lines_on_this_thread(|| {
            runtime.block_on(async {
                let server = start_server().await;
                mount_refresh(&server, json!({"error": "bad_refresh_token"})).await;
                Mock::given(method("GET"))
                    .and(path("/user"))
                    .respond_with(ResponseTemplate::new(401))
                    .mount(&server)
                    .await;
                let harness = Harness::new(&server.uri());
                harness
                    .credentials
                    .set(ACCOUNT_ID, &oauth_with_time_left())
                    .unwrap();
                run_to_end(&harness).await;
            });
        });
        let expired: Vec<String> = lines
            .into_iter()
            .filter(|line| line.contains("session.expired"))
            .collect();
        assert_eq!(
            expired,
            ["WARN session.expired reason=refresh_refused status=200"]
        );
    }

    #[tokio::test]
    async fn should_retry_offline_when_the_refresh_cannot_reach_github() {
        let server = start_server().await;
        Mock::given(method("POST"))
            .and(path("/login/oauth/access_token"))
            .respond_with(ResponseTemplate::new(503))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/user"))
            .respond_with(ResponseTemplate::new(401))
            .mount(&server)
            .await;
        let mut harness = Harness::new(&server.uri());
        harness
            .credentials
            .set(ACCOUNT_ID, &oauth_with_time_left())
            .unwrap();
        let (_commands, _task) = harness.spawn();

        assert_eq!(harness.next_sleep().await, OFFLINE_RETRY);
        assert!(harness.recorder.sessions().is_empty());
        assert_eq!(
            harness.shared.session.read().await.status,
            SessionStatus::SignedIn
        );
    }

    #[tokio::test]
    async fn should_store_and_announce_a_new_token_expiry() {
        let server = start_server().await;
        mount_user(&server, "2026-12-01 07:00:00 UTC").await;
        let harness = Harness::new(&server.uri());
        let syncer = harness.syncer();

        syncer
            .check_user(&SecretString::from("ghp_mock"))
            .await
            .unwrap();
        syncer
            .check_user(&SecretString::from("ghp_mock"))
            .await
            .unwrap();

        let stored: String = harness.query("SELECT token_expires_at FROM account WHERE id = 42");
        assert_eq!(stored, "2026-12-01T07:00:00Z");
        let sessions = harness.recorder.sessions();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].status, SessionStatus::SignedIn);
        assert_eq!(
            sessions[0].token_expires_at.as_deref(),
            Some("2026-12-01T07:00:00Z")
        );
        assert_eq!(
            harness
                .shared
                .session
                .read()
                .await
                .token_expires_at
                .as_deref(),
            Some("2026-12-01T07:00:00Z")
        );
    }

    #[tokio::test]
    async fn should_report_whether_the_team_handles_changed() {
        let server = start_server().await;
        mount_teams(
            &server,
            json!([{"slug": "web", "organization": {"login": "mock-org"}}]),
        )
        .await;
        let harness = Harness::new(&server.uri());
        let mut syncer = harness.syncer();

        assert!(
            syncer
                .refresh_teams(&SecretString::from("ghp_mock"))
                .await
                .unwrap()
        );
        assert!(
            !syncer
                .refresh_teams(&SecretString::from("ghp_mock"))
                .await
                .unwrap()
        );
        let stored: String = harness.query("SELECT org_login || '/' || slug FROM team");
        assert_eq!(stored, "mock-org/web");
    }

    #[tokio::test]
    async fn should_emit_inbox_changed_once_after_the_launch_sequence() {
        let server = start_server().await;
        mount_signed_in_basics(&server).await;
        mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
        let mut harness = Harness::new(&server.uri());
        let (_commands, _task) = harness.spawn();

        harness.next_sleep().await;

        assert_eq!(
            harness.recorder.inbox_change_sources(),
            vec![InboxChangeSource::FirstSync]
        );
        let states: Vec<SyncState> = harness
            .recorder
            .statuses()
            .iter()
            .map(|status| status.state.clone())
            .collect();
        assert_eq!(states, vec![SyncState::Syncing, SyncState::Idle]);
        assert_eq!(
            *harness.shared.status.lock().unwrap(),
            harness.recorder.statuses()[1]
        );
    }

    async fn wait_for_state(recorder: &Recorder, state: SyncState) {
        tokio::time::timeout(WAIT_LIMIT, async {
            while recorder.statuses().last().map(|status| &status.state) != Some(&state) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap_or_else(|_| panic!("the sync never reported {state:?}"));
    }

    #[tokio::test]
    async fn should_wait_for_a_refresh_after_the_saved_sign_in_cannot_be_read() {
        let server = start_server().await;
        mount_signed_in_basics(&server).await;
        mount_single_page_inbox(&server, &[], "\"e1\"").await;
        let mut harness = Harness::new(&server.uri());
        harness.make_sign_in_unreadable();
        let (commands, _task) = harness.spawn();

        wait_for_state(&harness.recorder, SyncState::SignInUnreadable).await;
        harness.make_sign_in_readable();

        let timer = tokio::time::timeout(Duration::from_millis(150), harness.sleeps.recv()).await;
        assert!(timer.is_err(), "the loop set a retry timer");
        commands.send(SyncCommand::CheckNow).await.unwrap();
        tokio::time::sleep(Duration::from_millis(150)).await;
        assert_eq!(requests_to(&server, "/user").await, 0);
        assert_eq!(
            harness.recorder.statuses().last().unwrap().state,
            SyncState::SignInUnreadable
        );

        commands.send(SyncCommand::RefreshNow).await.unwrap();

        wait_for_state(&harness.recorder, SyncState::Idle).await;
        assert_eq!(requests_to(&server, "/user").await, 1);
        assert!(woke(&harness.shared.action_wake).await);
    }

    #[tokio::test]
    async fn should_enter_the_sign_in_unreadable_state_at_once_when_a_request_outside_the_sync_reports_it()
     {
        let server = start_server().await;
        mount_signed_in_basics(&server).await;
        mount_single_page_inbox(&server, &[], "\"e1\"").await;
        let mut harness = Harness::new(&server.uri());
        let (commands, _task) = harness.spawn();
        harness.assert_poll_wait(60).await;
        let requests = notification_requests(&server).await.len();

        commands.send(SyncCommand::SignInUnreadable).await.unwrap();

        wait_for_state(&harness.recorder, SyncState::SignInUnreadable).await;
        assert_eq!(
            harness.shared.status.lock().unwrap().state,
            SyncState::SignInUnreadable
        );
        commands.send(SyncCommand::CheckNow).await.unwrap();
        tokio::time::sleep(Duration::from_millis(150)).await;
        assert_eq!(notification_requests(&server).await.len(), requests);
    }

    /// Long enough for the loop to take what the test sent, and to send a request if it were
    /// going to.
    async fn let_the_loop_run() {
        tokio::time::sleep(Duration::from_millis(150)).await;
    }

    /// Whether a full walk ran since `seen` statuses were recorded. A poll shows no syncing state.
    fn walked_since(harness: &Harness, seen: usize) -> bool {
        harness.recorder.statuses()[seen..]
            .iter()
            .any(|status| status.state == SyncState::Syncing)
    }

    /// A loop that finished its launch, then saw the screen lock during its wait for the next poll.
    async fn locked_after_launch(
        server: &MockServer,
    ) -> (
        Harness,
        mpsc::Sender<SyncCommand>,
        tokio::task::JoinHandle<()>,
    ) {
        mount_signed_in_basics(server).await;
        mount_single_page_inbox(server, &[], "\"e1\"").await;
        let mut harness = Harness::new(&server.uri());
        let (commands, task) = harness.spawn();
        harness.next_sleep().await;
        harness.screen.send_replace(true);
        harness.next_sleep().await;
        (harness, commands, task)
    }

    #[tokio::test]
    async fn should_hold_a_due_sync_while_locked_and_send_it_at_the_unlock() {
        let server = start_server().await;
        let (mut harness, _commands, _task) = locked_after_launch(&server).await;
        let requests = notification_requests(&server).await.len();

        harness.wake();
        let_the_loop_run().await;
        assert_eq!(notification_requests(&server).await.len(), requests);

        harness.screen.send_replace(false);
        harness.next_sleep().await;
        assert!(notification_requests(&server).await.len() > requests);
    }

    #[tokio::test]
    async fn should_send_nothing_early_when_unlocked_before_the_next_sync_is_due() {
        let server = start_server().await;
        let (mut harness, _commands, _task) = locked_after_launch(&server).await;
        let requests = notification_requests(&server).await.len();

        harness.screen.send_replace(false);

        let remaining = harness.next_sleep().await;
        assert!(
            remaining > Duration::from_secs(55) && remaining <= Duration::from_secs(60),
            "{remaining:?}"
        );
        assert_eq!(notification_requests(&server).await.len(), requests);
    }

    #[tokio::test]
    async fn should_walk_at_the_unlock_when_a_walk_came_due_during_the_lock() {
        let server = start_server().await;
        let (mut harness, _commands, _task) = locked_after_launch(&server).await;
        harness.wake();
        let_the_loop_run().await;
        let seen = harness.recorder.statuses().len();

        harness.clock.advance(WALK_INTERVAL_SECS);
        harness.screen.send_replace(false);
        harness.next_sleep().await;

        assert!(walked_since(&harness, seen));
    }

    #[tokio::test]
    async fn should_sync_at_the_unlock_when_the_computer_slept_past_the_next_sync() {
        let server = start_server().await;
        let (mut harness, _commands, _task) = locked_after_launch(&server).await;
        let requests = notification_requests(&server).await.len();
        let seen = harness.recorder.statuses().len();

        // The wall clock moves while the timer, which stops during sleep, has not fired.
        harness.clock.advance(WALK_INTERVAL_SECS);
        harness.screen.send_replace(false);
        harness.next_sleep().await;

        assert!(notification_requests(&server).await.len() > requests);
        assert!(walked_since(&harness, seen));
    }

    /// A focus clears the lock and sends its check at once, so both can reach the loop together.
    #[tokio::test]
    async fn should_sync_after_a_sleep_when_a_check_arrives_with_the_unlock() {
        let server = start_server().await;
        let (mut harness, commands, _task) = locked_after_launch(&server).await;
        let requests = notification_requests(&server).await.len();

        harness.clock.advance(WALK_INTERVAL_SECS);
        harness.screen.send_replace(false);
        commands.try_send(SyncCommand::CheckNow).unwrap();
        harness.next_sleep().await;

        assert!(notification_requests(&server).await.len() > requests);
    }

    #[tokio::test]
    async fn should_hold_a_reconnect_check_until_the_unlock() {
        let address = reserve_closed_port();
        let mut harness = Harness::new(&format!("http://{address}"));
        let (commands, _task) = harness.spawn();
        assert_eq!(harness.next_sleep().await, OFFLINE_RETRY);
        let server = start_server_at(address).await;
        mount_signed_in_basics(&server).await;
        mount_single_page_inbox(&server, &[], "\"e1\"").await;
        harness.screen.send_replace(true);
        harness.next_sleep().await;

        commands.send(SyncCommand::CheckNow).await.unwrap();
        let_the_loop_run().await;
        assert!(server.received_requests().await.unwrap().is_empty());

        harness.screen.send_replace(false);
        harness.assert_poll_wait(60).await;
        assert!(!notification_requests(&server).await.is_empty());
    }

    #[tokio::test]
    async fn should_end_the_loop_on_stop_while_a_due_sync_waits_for_the_unlock() {
        let server = start_server().await;
        let (harness, commands, task) = locked_after_launch(&server).await;
        harness.wake();
        let_the_loop_run().await;

        commands.send(SyncCommand::Stop).await.unwrap();

        tokio::time::timeout(WAIT_LIMIT, task)
            .await
            .expect("the loop kept running")
            .unwrap();
    }

    #[tokio::test]
    async fn should_end_the_loop_on_stop() {
        let server = start_server().await;
        mount_signed_in_basics(&server).await;
        mount_single_page_inbox(&server, &[], "\"e1\"").await;
        let mut harness = Harness::new(&server.uri());
        let (commands, task) = harness.spawn();
        harness.next_sleep().await;

        commands.send(SyncCommand::Stop).await.unwrap();

        tokio::time::timeout(WAIT_LIMIT, task)
            .await
            .expect("the loop kept running")
            .unwrap();
    }

    #[tokio::test]
    async fn should_start_no_extra_tick_for_checks_queued_during_a_tick() {
        let server = start_server().await;
        mount_signed_in_basics(&server).await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(page(&[]))
                    .insert_header("etag", "\"e1\"")
                    .set_delay(Duration::from_millis(300)),
            )
            .mount(&server)
            .await;
        let mut harness = Harness::new(&server.uri());
        let (commands, _task) = harness.spawn();
        tokio::time::sleep(Duration::from_millis(50)).await;
        for _ in 0..3 {
            commands.send(SyncCommand::CheckNow).await.unwrap();
        }

        harness.assert_poll_wait(60).await;

        assert_eq!(notification_requests(&server).await.len(), 2);
    }

    #[tokio::test]
    async fn should_not_start_a_tick_on_a_check_soon_after_a_successful_tick() {
        let server = start_server().await;
        mount_signed_in_basics(&server).await;
        mount_single_page_inbox(&server, &[], "\"e1\"").await;
        let mut harness = Harness::new(&server.uri());
        let (commands, _task) = harness.spawn();
        harness.assert_poll_wait(60).await;

        commands.send(SyncCommand::CheckNow).await.unwrap();

        harness.assert_poll_wait(60).await;
        assert_eq!(notification_requests(&server).await.len(), 2);
    }

    #[tokio::test]
    async fn should_start_a_tick_at_once_on_a_check_after_an_offline_tick() {
        let addr = reserve_closed_port();
        let mut harness = Harness::new(&format!("http://{addr}"));
        let (commands, _task) = harness.spawn();
        assert_eq!(harness.next_sleep().await, OFFLINE_RETRY);

        commands.send(SyncCommand::CheckNow).await.unwrap();

        assert_eq!(harness.next_sleep().await, OFFLINE_RETRY);
    }

    #[tokio::test]
    async fn should_stop_when_a_stop_is_queued_with_checks() {
        let server = start_server().await;
        mount_signed_in_basics(&server).await;
        mount_single_page_inbox(&server, &[], "\"e1\"").await;
        let mut harness = Harness::new(&server.uri());
        let (commands, task) = harness.spawn();
        harness.next_sleep().await;

        commands.send(SyncCommand::CheckNow).await.unwrap();
        commands.send(SyncCommand::Stop).await.unwrap();
        commands.send(SyncCommand::CheckNow).await.unwrap();

        tokio::time::timeout(WAIT_LIMIT, task)
            .await
            .expect("the loop kept running")
            .unwrap();
        assert_eq!(notification_requests(&server).await.len(), 2);
    }

    #[tokio::test]
    async fn should_wake_on_a_check_only_after_an_offline_tick() {
        let harness = Harness::new("http://127.0.0.1:1");
        for (label, state, expected) in [
            ("after a success or another failure", SyncState::Idle, false),
            (
                "during a rate limit",
                SyncState::RateLimited {
                    resume_at: "2026-11-16T07:00:00Z".to_owned(),
                },
                false,
            ),
            ("after an offline tick", SyncState::Offline, true),
        ] {
            let mut syncer = harness.syncer();
            syncer.status = syncer.build_status(state);
            // Long past the poll wait, as during a rate limit or a failure's backoff.
            syncer.tick_started = Instant::now()
                .checked_sub(Duration::from_secs(600))
                .unwrap();
            assert_eq!(syncer.check_wakes(), expected, "{label}");
        }
    }

    #[tokio::test]
    async fn should_write_nothing_once_stopped() {
        let server = start_server().await;
        mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
        let harness = Harness::new(&server.uri());
        let stopped = Arc::new(AtomicBool::new(false));
        let mut syncer = Syncer::new(harness.shared.clone(), Arc::clone(&stopped));
        stopped.store(true, Ordering::SeqCst);

        assert_eq!(
            syncer.poll(&SecretString::from("ghp_mock")).await,
            Err(Failure::Stopped)
        );
        let count: i64 = harness.query("SELECT COUNT(*) FROM thread");
        assert_eq!(count, 0);
    }

    #[test]
    fn should_read_the_stored_status_from_poll_state() {
        let harness = Harness::new("http://127.0.0.1:9");
        harness.put_poll_state(&PollState {
            last_success_at: Some("2026-11-16T07:00:00Z".to_owned()),
            ..PollState::default()
        });
        let db = lock_db(&harness.shared.db);
        assert_eq!(
            stored_status(db.as_ref().unwrap()),
            SyncStatus::idle(Some("2026-11-16T07:00:00Z".to_owned()), Some(0))
        );
    }

    fn mention_notification(id: &str, updated_at: &str, reason: &str, number: u32) -> Value {
        let mut value = notification(id, updated_at);
        value["reason"] = json!(reason);
        value["subject"]["url"] =
            json!(format!("https://api.github.com/repos/o/r/issues/{number}"));
        value
    }

    impl Harness {
        fn seed_values(&self, values: Vec<Value>) {
            let page: Vec<Notification> = values
                .into_iter()
                .map(|value| serde_json::from_value(value).unwrap())
                .collect();
            let mut db = lock_db(&self.shared.db);
            let conn = db.as_mut().unwrap();
            let ctx = SyncContext::new("mockuser", &[], HashSet::new());
            let tx = conn.transaction().unwrap();
            apply_page(&tx, &ctx, &page, None).unwrap();
            tx.commit().unwrap();
        }

        /// The category of the thread's newest stored attention event.
        fn attention_of(&self, id: &str) -> Option<String> {
            let db = lock_db(&self.shared.db);
            db.as_ref()
                .unwrap()
                .query_row(
                    "SELECT category FROM attention_event WHERE thread_id = ?1
                     ORDER BY created_at DESC, event_id LIMIT 1",
                    params![id],
                    |row| row.get(0),
                )
                .optional()
                .unwrap()
        }

        /// Stands in for a check that stored a mention earlier.
        /// Stores a mention event and fills the thread's empty `activity_at`, as a check would.
        fn store_mention_event(&self, thread_id: &str, event_id: &str, created_at: &str) {
            let db = lock_db(&self.shared.db);
            let conn = db.as_ref().unwrap();
            conn.execute(
                "INSERT INTO attention_event (thread_id, event_id, category, created_at)
                 VALUES (?1, ?2, 'mention', ?3)",
                params![thread_id, event_id, created_at],
            )
            .unwrap();
            fill_activity(conn);
        }
    }

    fn comment_nodes(body: &str, created_at: &str) -> Value {
        json!([{"__typename": "IssueComment", "id": format!("IC_{created_at}"), "body": body, "createdAt": created_at}])
    }

    /// Answers `ActivityBatch` with an open issue whose timeline is `nodes` for each listed number,
    /// and `NOT_FOUND` for any other.
    async fn mount_issue_activities(server: &MockServer, timelines: HashMap<i64, Value>) {
        issue_activities(timelines, 4000).mount(server).await;
    }

    /// The `mount_issue_activities` answer, reporting `remaining` GraphQL points.
    fn issue_activities(timelines: HashMap<i64, Value>, remaining: i64) -> Mock {
        let answer = move |number: i64| match timelines.get(&number) {
            Some(nodes) => AliasAnswer::Value(json!({"issueOrPullRequest": {
                "__typename": "Issue",
                "viewerDidAuthor": false,
                "state": "OPEN",
                "stateReason": null,
                "body": "opening",
                "createdAt": "2026-11-01T00:00:00Z",
                "timelineItems": {"nodes": nodes}
            }})),
            None => AliasAnswer::Error("NOT_FOUND"),
        };
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(json!({"operationName": "ActivityBatch"})))
            .respond_with(BatchResponder { answer, remaining })
    }

    async fn mount_issue_check(server: &MockServer, number: i64, body: &str, created_at: &str) {
        mount_issue_check_nodes(server, number, comment_nodes(body, created_at)).await;
    }

    async fn mount_issue_check_nodes(server: &MockServer, number: i64, nodes: Value) {
        mount_issue_activities(server, HashMap::from([(number, nodes)])).await;
    }

    async fn checked_numbers(server: &MockServer) -> Vec<i64> {
        server
            .received_requests()
            .await
            .unwrap()
            .iter()
            .filter(|request| request.url.path() == "/graphql")
            .flat_map(batch_numbers)
            .collect()
    }

    #[tokio::test]
    async fn should_drain_every_queued_check_in_one_tick_and_then_stay_silent() {
        let server = start_server().await;
        let mut timelines: HashMap<i64, Value> = (1..30)
            .map(|number| (number, comment_nodes("thanks", "2026-11-16T06:30:00Z")))
            .collect();
        timelines.insert(30, comment_nodes("ping @mockuser", "2026-11-16T06:30:00Z"));
        mount_issue_activities(&server, timelines).await;
        mount_single_page_inbox(&server, &[("1", "2026-11-16T06:01:00Z")], "\"e1\"").await;
        let harness = Harness::new(&server.uri());
        harness.seed_values(
            (1..=30)
                .map(|n| {
                    mention_notification(
                        &format!("t{n}"),
                        &format!("2026-11-16T06:{n:02}:00Z"),
                        "mention",
                        n,
                    )
                })
                .collect(),
        );
        harness.put_poll_state(&PollState {
            etag: Some("\"e1\"".to_owned()),
            ..PollState::default()
        });
        let mut syncer = harness.syncer();

        let result = syncer.run_work(Work::Poll).await;
        syncer.settle(result).await;
        let first = checked_numbers(&server).await;
        assert_eq!(first.len(), 30);
        assert_eq!(first[0], 30);
        assert_eq!(harness.attention_of("t30").as_deref(), Some("mention"));
        assert_eq!(
            harness.recorder.inbox_change_sources(),
            vec![InboxChangeSource::FirstSync]
        );

        let requests_before = server.received_requests().await.unwrap().len();
        let result = syncer.run_work(Work::Poll).await;
        syncer.settle(result).await;
        let requests_after = server.received_requests().await.unwrap().len();
        // The done listing's page 1 and the `all=true` page 1.
        assert_eq!(requests_after - requests_before, 2);
        assert_eq!(checked_numbers(&server).await.len(), 30);
        assert_eq!(harness.recorder.inbox_change_sources().len(), 1);
    }

    impl Harness {
        /// Two checked threads with a conversation each, and `check_version` set to `version`.
        fn arrange_checked_threads(&self, version: u32) {
            self.seed_values(vec![
                notification("t1", "2026-11-16T06:00:00Z"),
                notification("t2", "2026-11-16T06:00:00Z"),
            ]);
            let db = lock_db(&self.shared.db);
            let conn = db.as_ref().unwrap();
            conn.execute("UPDATE thread SET checked_for = updated_at", [])
                .unwrap();
            for id in ["t1", "t2"] {
                crate::db::conversations::put(conn, id, "2026-11-16T06:00:00Z", 1, "{}", 0)
                    .unwrap();
            }
            conn.execute("UPDATE account SET check_version = ?1", params![version])
                .unwrap();
        }
    }

    #[tokio::test]
    async fn should_rebuild_derived_data_at_launch_when_the_stored_version_is_lower_even_offline() {
        let address = reserve_closed_port();
        let harness = Harness::new(&format!("http://{address}"));
        harness.arrange_checked_threads(CHECK_VERSION - 1);

        let mut syncer = harness.syncer();
        assert!(syncer.run_work(Work::Launch).await.is_err());

        assert_eq!(
            harness.query::<i64>("SELECT COUNT(*) FROM thread WHERE checked_for IS NULL"),
            2
        );
        assert_eq!(harness.query::<i64>("SELECT COUNT(*) FROM conversation"), 2);
        assert_eq!(
            harness.query::<i64>("SELECT check_version FROM account"),
            i64::from(CHECK_VERSION)
        );
    }

    #[tokio::test]
    async fn should_keep_derived_data_at_launch_when_the_stored_version_is_current() {
        let address = reserve_closed_port();
        let harness = Harness::new(&format!("http://{address}"));
        harness.arrange_checked_threads(CHECK_VERSION);

        let mut syncer = harness.syncer();
        assert!(syncer.run_work(Work::Launch).await.is_err());

        assert_eq!(
            harness.query::<i64>("SELECT COUNT(*) FROM thread WHERE checked_for IS NOT NULL"),
            2
        );
        assert_eq!(harness.query::<i64>("SELECT COUNT(*) FROM conversation"), 2);
    }

    #[tokio::test]
    async fn should_requeue_activity_checks_at_launch_when_the_team_list_changed() {
        let server = start_server().await;
        mount_issue_check(
            &server,
            1,
            "ping @mock-org/frontend",
            "2026-11-16T06:00:00Z",
        )
        .await;
        mount_user(&server, STORED_EXPIRY_HEADER).await;
        mount_teams(
            &server,
            json!([{"slug": "frontend", "organization": {"login": "mock-org"}}]),
        )
        .await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(json!([mention_notification(
                    "t1",
                    "2026-11-16T06:00:00Z",
                    "team_mention",
                    1
                )])),
            )
            .mount(&server)
            .await;
        let harness = Harness::new(&server.uri());
        harness.seed_values(vec![mention_notification(
            "t1",
            "2026-11-16T06:00:00Z",
            "team_mention",
            1,
        )]);
        {
            let db = lock_db(&harness.shared.db);
            db.as_ref()
                .unwrap()
                .execute("UPDATE thread SET checked_for = updated_at", [])
                .unwrap();
        }
        let never_ends: Arc<dyn Sleeper> = Arc::new(NeverEnds);
        harness.shared.recently_done.hold("t1", &never_ends);
        assert_eq!(harness.attention_of("t1"), None);

        let mut syncer = harness.syncer();
        syncer.run_work(Work::Launch).await.unwrap();

        assert_eq!(harness.attention_of("t1").as_deref(), Some("team-mention"));
        assert!(syncer.changes.changed);
    }

    impl Harness {
        fn mark_first_sync_done(&self) {
            let db = lock_db(&self.shared.db);
            account::set_first_sync_done(db.as_ref().unwrap()).unwrap();
        }

        fn first_sync_done(&self) -> bool {
            let db = lock_db(&self.shared.db);
            account::get(db.as_ref().unwrap())
                .unwrap()
                .unwrap()
                .first_sync_done
        }

        fn unread_item_count(&self) -> i64 {
            let db = lock_db(&self.shared.db);
            threads::unread_item_count(db.as_ref().unwrap()).unwrap()
        }

        /// A queued mention thread that an activity check on the next tick turns into
        /// Need attention, behind a `304` page 1. The mention is created at `updated_at`.
        async fn arrange_mention_tick(&self, server: &MockServer, updated_at: &str) {
            mount_issue_check(server, 1, "ping @mockuser", updated_at).await;
            mount_single_page_inbox(server, &[("t1", updated_at)], "\"e1\"").await;
            self.seed_values(vec![mention_notification("t1", updated_at, "mention", 1)]);
            self.put_poll_state(&PollState {
                etag: Some("\"e1\"".to_owned()),
                last_success_at: Some("2026-11-16T05:00:00Z".to_owned()),
                ..PollState::default()
            });
        }
    }

    impl Harness {
        /// Like `arrange_mention_tick`, for `count` queued mention threads `t1` to `t{count}`.
        async fn arrange_mention_ticks(&self, server: &MockServer, count: i64) {
            let updated_at = "2026-11-16T06:00:00Z";
            let timelines: HashMap<i64, Value> = (1..=count)
                .map(|n| (n, comment_nodes("ping @mockuser", updated_at)))
                .collect();
            mount_issue_activities(server, timelines).await;
            mount_single_page_inbox(server, &[("t1", updated_at)], "\"e1\"").await;
            self.seed_values(
                (1..=count)
                    .map(|n| {
                        mention_notification(&format!("t{n}"), updated_at, "mention", n as u32)
                    })
                    .collect(),
            );
            self.put_poll_state(&PollState {
                etag: Some("\"e1\"".to_owned()),
                last_success_at: Some("2026-11-16T05:00:00Z".to_owned()),
                ..PollState::default()
            });
        }
    }

    async fn tick(syncer: &mut Syncer) {
        let result = syncer.run_work(Work::Poll).await;
        assert!(matches!(syncer.settle(result).await, Next::Continue(_)));
    }

    #[tokio::test]
    async fn should_tag_inbox_changes_of_the_first_sync_after_sign_in_and_of_a_refresh() {
        for (first_sync_done, refresh_requested, expected) in [
            (false, false, InboxChangeSource::FirstSync),
            (false, true, InboxChangeSource::FirstSync),
            (true, true, InboxChangeSource::Refresh),
            (true, false, InboxChangeSource::Sync),
        ] {
            let server = start_server().await;
            let harness = Harness::new(&server.uri());
            harness
                .arrange_mention_tick(&server, "2026-11-16T06:00:00Z")
                .await;
            if first_sync_done {
                harness.mark_first_sync_done();
            }
            let mut syncer = harness.syncer();
            syncer.refresh_requested = refresh_requested;

            tick(&mut syncer).await;

            assert_eq!(harness.recorder.inbox_change_sources(), vec![expected]);
        }
    }

    #[tokio::test]
    async fn should_alert_once_when_an_activity_check_finds_a_mention() {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        harness
            .arrange_mention_tick(&server, "2026-11-16T06:00:00Z")
            .await;
        harness.mark_first_sync_done();
        let mut syncer = harness.syncer();

        tick(&mut syncer).await;

        assert_eq!(
            harness.recorder.alert_batches(),
            vec![vec![AlertItem {
                thread_id: "t1".to_owned(),
                kind: AlertKind::NeedAttention(AttentionCategory::Mention),
                title: "Thread t1".to_owned(),
            }]]
        );
        assert_eq!(harness.recorder.alert_account_ids(), vec![ACCOUNT_ID]);
        tick(&mut syncer).await;
        assert_eq!(harness.recorder.alert_batches().len(), 1);
    }

    const BRANCH_ENABLED_AT: &str = "2026-11-10T00:00:00Z";
    const BRANCH_UPDATED_AT: &str = "2026-11-16T06:00:00Z";

    /// Seeds the thread `t1` as the user's merged pull request whose head branch was last seen, with
    /// the activity check already done, and mounts an inbox that lists it unchanged.
    async fn arrange_merged_pull_request(server: &MockServer, harness: &Harness, rule_on: bool) {
        mount_single_page_inbox(server, &[("t1", BRANCH_UPDATED_AT)], "\"e1\"").await;
        let mut pull_request = mention_notification("t1", BRANCH_UPDATED_AT, "author", 1);
        pull_request["subject"]["type"] = json!("PullRequest");
        pull_request["subject"]["url"] = json!("https://api.github.com/repos/o/r/pulls/1");
        harness.seed_values(vec![pull_request]);
        {
            let db = lock_db(&harness.shared.db);
            let conn = db.as_ref().unwrap();
            fill_activity(conn);
            conn.execute(
                "UPDATE thread SET is_author = 1, subject_state = 'merged', head_branch_exists = 1,
                    subject_number = 1, checked_for = updated_at WHERE id = 't1'",
                [],
            )
            .unwrap();
            if rule_on {
                add_auto_done_rule(
                    conn,
                    YOUR_PR_MERGED,
                    BRANCH_ENABLED_AT.parse::<Timestamp>().unwrap(),
                );
            }
        }
        harness.put_poll_state(&PollState {
            etag: Some("\"e1\"".to_owned()),
            last_success_at: Some("2026-11-16T05:00:00Z".to_owned()),
            ..PollState::default()
        });
        harness.mark_first_sync_done();
    }

    async fn mount_branch_answer(server: &MockServer, head_ref: Value) {
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(json!({"operationName": "BranchBatch"})))
            .respond_with(BatchResponder {
                answer: move |_| {
                    let mut pull_request = json!({"__typename": "PullRequest"});
                    set_head_branch(&mut pull_request, head_ref.clone());
                    AliasAnswer::Value(json!({"issueOrPullRequest": pull_request}))
                },
                remaining: 4000,
            })
            .mount(server)
            .await;
    }

    async fn branch_requests(server: &MockServer) -> usize {
        server
            .received_requests()
            .await
            .unwrap()
            .iter()
            .filter(|request| {
                serde_json::from_slice::<Value>(&request.body)
                    .is_ok_and(|body| body["operationName"] == "BranchBatch")
            })
            .count()
    }

    #[tokio::test]
    async fn should_send_no_branch_request_within_fifteen_minutes_of_the_last_one() {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        arrange_merged_pull_request(&server, &harness, true).await;
        mount_branch_answer(&server, head_ref_json()).await;
        let mut syncer = harness.syncer();

        tick(&mut syncer).await;
        tick(&mut syncer).await;
        assert_eq!(branch_requests(&server).await, 1);

        syncer.last_branch_check = Instant::now().checked_sub(Duration::from_secs(16 * 60));
        tick(&mut syncer).await;
        assert_eq!(branch_requests(&server).await, 2);
    }

    #[tokio::test]
    async fn should_wait_fifteen_minutes_after_a_branch_request_that_failed() {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        arrange_merged_pull_request(&server, &harness, true).await;
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(json!({"operationName": "BranchBatch"})))
            .respond_with(ResponseTemplate::new(500))
            .mount(&server)
            .await;
        let mut syncer = harness.syncer();

        tick(&mut syncer).await;
        tick(&mut syncer).await;

        assert_eq!(branch_requests(&server).await, 1);
    }

    #[tokio::test]
    async fn should_send_no_branch_request_with_no_rule() {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        arrange_merged_pull_request(&server, &harness, false).await;
        mount_branch_answer(&server, Value::Null).await;
        let mut syncer = harness.syncer();

        tick(&mut syncer).await;

        assert_eq!(branch_requests(&server).await, 0);
    }

    #[tokio::test]
    async fn should_queue_a_merged_pull_request_whose_branch_is_gone_and_wake_the_action_queue() {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        arrange_merged_pull_request(&server, &harness, true).await;
        mount_branch_answer(&server, Value::Null).await;
        let mut syncer = harness.syncer();

        tick(&mut syncer).await;

        let queued: i64 = harness
            .query("SELECT COUNT(*) FROM action_queue WHERE thread_id = 't1' AND want_done = 1");
        assert_eq!(queued, 1);
        assert!(woke(&harness.shared.action_wake).await);
    }

    fn turn_rule_on(harness: &Harness, rule: SimpleRule) {
        let db = lock_db(&harness.shared.db);
        let enabled_at = BRANCH_ENABLED_AT.parse::<Timestamp>().unwrap();
        add_auto_done_rule(db.as_ref().unwrap(), rule, enabled_at);
    }

    fn queued_done(harness: &Harness) -> Vec<String> {
        let db = lock_db(&harness.shared.db);
        db.as_ref()
            .unwrap()
            .prepare("SELECT thread_id FROM action_queue WHERE want_done = 1 ORDER BY 1")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    }

    /// The pull request numbers of each branch request.
    async fn branch_batches(server: &MockServer) -> Vec<Vec<i64>> {
        server
            .received_requests()
            .await
            .unwrap()
            .iter()
            .filter(|request| {
                serde_json::from_slice::<Value>(&request.body)
                    .is_ok_and(|body| body["operationName"] == "BranchBatch")
            })
            .map(|request| {
                let mut numbers = batch_numbers(request);
                numbers.sort_unstable();
                numbers
            })
            .collect()
    }

    #[tokio::test]
    async fn should_ask_about_the_branch_in_the_sync_that_learns_of_the_users_merge() {
        for request_fails in [false, true] {
            let server = start_server().await;
            let harness = Harness::new(&server.uri());
            arrange_open_pull_requests(&server, &harness).await;
            // t1 is merged by the user during this sync. t2 is a regular candidate.
            harness.execute("DELETE FROM thread WHERE id = 't3'");
            harness.execute(
                "UPDATE thread SET subject_state = 'merged', head_branch_exists = 1
                 WHERE id = 't2'",
            );
            turn_rule_on(&harness, YOUR_PR_MERGED);
            {
                let db = lock_db(&harness.shared.db);
                let conn = db.as_ref().unwrap();
                alert_rules::set(conn, AlertScope::Group, alert_rules::YOUR_PRS, true).unwrap();
            }
            mount_status(&server, "MERGED", "SUCCESS").await;
            if request_fails {
                Mock::given(method("POST"))
                    .and(path("/graphql"))
                    .and(body_partial_json(json!({"operationName": "BranchBatch"})))
                    .respond_with(ResponseTemplate::new(500))
                    .mount(&server)
                    .await;
            } else {
                mount_branch_answer(&server, Value::Null).await;
            }
            let mut syncer = harness.syncer();
            syncer.last_branch_check = Some(Instant::now());

            tick(&mut syncer).await;

            assert_eq!(branch_batches(&server).await, [vec![1, 2]]);
            if !request_fails {
                assert_eq!(queued_done(&harness), ["t1", "t2"]);
                assert!(woke(&harness.shared.action_wake).await);
            }
            // The user's own merge alerts nobody, whether or not the row could be marked Done.
            assert!(
                harness.recorder.alert_batches().is_empty(),
                "fails: {request_fails}"
            );
            tick(&mut syncer).await;
            assert_eq!(
                branch_batches(&server).await.len(),
                1,
                "fails: {request_fails}"
            );
        }
    }

    #[tokio::test]
    async fn should_keep_the_early_branch_check_until_a_request_goes_out() {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        arrange_open_pull_requests(&server, &harness).await;
        // The check status answer leaves too little budget for the branch check after it.
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(
                json!({"operationName": "CheckStatusBatch"}),
            ))
            .respond_with(BatchResponder {
                answer: |_| {
                    AliasAnswer::Value(json!({"issueOrPullRequest": {
                        "__typename": "PullRequest",
                        "state": "MERGED",
                        "isDraft": false,
                        "commits": {"nodes": [{"commit": {"statusCheckRollup": null}}]},
                    }}))
                },
                remaining: 10,
            })
            .mount(&server)
            .await;
        mount_branch_answer(&server, Value::Null).await;
        let mut syncer = harness.syncer();
        syncer.last_branch_check = Some(Instant::now());

        tick(&mut syncer).await;

        assert_eq!(branch_requests(&server).await, 0);
        assert!(syncer.branch_check_due);
    }

    #[tokio::test]
    async fn should_mark_a_row_of_runs_done_when_a_sync_learns_its_pull_request_ended() {
        // (the state GitHub answers, the rule On, learned by the lookup of a new run)
        let cases = [
            ("CLOSED", YOUR_PR_CLOSED, false),
            ("CLOSED", YOUR_PR_CLOSED, true),
            // The run finishes after the merge, with the window hidden.
            ("MERGED", YOUR_PR_MERGED, true),
        ];
        for (state, rule, by_lookup) in cases {
            let server = start_server().await;
            let mut harness;
            if by_lookup {
                harness = ci_alert_harness(&server);
                mount_ci_listing(&server, "failed").await;
                mount_ci_lookup(&server, state).await;
                harness.shared.window_visible = watch::Sender::new(false).subscribe();
            } else {
                harness = Harness::new(&server.uri());
                arrange_open_pull_requests(&server, &harness).await;
                add_failed_run_of_only_pull_request(&harness);
                harness.execute("DELETE FROM thread WHERE id = 't1'");
                mount_status(&server, state, "FAILURE").await;
            }
            turn_rule_on(&harness, rule);
            mount_branch_answer(&server, Value::Null).await;
            let mut syncer = harness.syncer();
            syncer.last_branch_check = Some(Instant::now());

            tick(&mut syncer).await;

            let id = if by_lookup { "ci" } else { "run" };
            assert_eq!(queued_done(&harness), [id], "{state}, lookup: {by_lookup}");
            assert!(woke(&harness.shared.action_wake).await);
            assert!(harness.recorder.alert_batches().is_empty(), "{state}");
        }
    }

    #[tokio::test]
    async fn should_not_alert_for_a_merged_pull_request_that_auto_done_queued_as_done() {
        const ENABLED_AT: &str = "2026-11-10T00:00:00Z";
        const UPDATED_AT: &str = "2026-11-16T06:00:00Z";
        for (rule_on, expected_alerts, expected_badge) in [
            (true, Vec::new(), 0),
            (
                false,
                vec![vec![AlertItem {
                    thread_id: "t1".to_owned(),
                    kind: AlertKind::PullRequestMerged,
                    title: "Thread t1".to_owned(),
                }]],
                1,
            ),
        ] {
            let server = start_server().await;
            let harness = Harness::new(&server.uri());
            let mut merged = json!({
                "__typename": "PullRequest",
                "viewerDidAuthor": true,
                "state": "MERGED",
                "stateReason": null,
                "body": "opening",
                "createdAt": "2026-11-01T00:00:00Z",
                "headRef": null,
                "timelineItems": {"nodes": []}
            });
            merged["isDraft"] = json!(false);
            Mock::given(method("POST"))
                .and(path("/graphql"))
                .and(body_partial_json(json!({"operationName": "ActivityBatch"})))
                .respond_with(BatchResponder {
                    answer: move |_| {
                        AliasAnswer::Value(json!({"issueOrPullRequest": merged.clone()}))
                    },
                    remaining: 4000,
                })
                .mount(&server)
                .await;
            mount_single_page_inbox(&server, &[("t1", UPDATED_AT)], "\"e1\"").await;
            let mut pull_request = mention_notification("t1", UPDATED_AT, "author", 1);
            pull_request["subject"]["type"] = json!("PullRequest");
            pull_request["subject"]["url"] = json!("https://api.github.com/repos/o/r/pulls/1");
            harness.seed_values(vec![pull_request]);
            {
                let db = lock_db(&harness.shared.db);
                let conn = db.as_ref().unwrap();
                conn.execute(
                    "UPDATE thread SET is_author = 1, subject_state = 'open', activity_at = updated_at
                     WHERE id = 't1'",
                    [],
                )
                .unwrap();
                alert_rules::set(conn, AlertScope::Group, alert_rules::YOUR_PRS, true).unwrap();
                if rule_on {
                    add_auto_done_rule(
                        conn,
                        YOUR_PR_MERGED,
                        ENABLED_AT.parse::<Timestamp>().unwrap(),
                    );
                }
            }
            harness.put_poll_state(&PollState {
                etag: Some("\"e1\"".to_owned()),
                last_success_at: Some("2026-11-16T05:00:00Z".to_owned()),
                ..PollState::default()
            });
            harness.mark_first_sync_done();
            let mut syncer = harness.syncer();

            tick(&mut syncer).await;

            assert_eq!(
                harness.recorder.alert_batches(),
                expected_alerts,
                "rule on: {rule_on}"
            );
            assert_eq!(
                harness.recorder.badges().last(),
                Some(&expected_badge),
                "rule on: {rule_on}"
            );
        }
    }

    #[tokio::test]
    async fn should_not_alert_for_a_category_the_user_turned_off() {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        harness
            .arrange_mention_tick(&server, "2026-11-16T06:00:00Z")
            .await;
        harness.mark_first_sync_done();
        {
            let db = lock_db(&harness.shared.db);
            alert_rules::set(
                db.as_ref().unwrap(),
                AlertScope::Category,
                AttentionCategory::Mention.as_str(),
                false,
            )
            .unwrap();
        }
        let mut syncer = harness.syncer();

        tick(&mut syncer).await;

        assert!(harness.recorder.alert_batches().is_empty());
    }

    #[tokio::test]
    async fn should_alert_on_new_activity_in_a_repo_whose_owner_rule_is_on() {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        let updated_at = "2026-11-16T06:00:00Z";
        mount_issue_check(&server, 1, "thanks", updated_at).await;
        mount_single_page_inbox(&server, &[("t1", updated_at)], "\"e1\"").await;
        harness.seed_values(vec![mention_notification(
            "t1",
            "2026-11-16T04:00:00Z",
            "subscribed",
            1,
        )]);
        harness.put_poll_state(&PollState {
            etag: Some("\"e0\"".to_owned()),
            last_success_at: Some("2026-11-16T05:00:00Z".to_owned()),
            ..PollState::default()
        });
        harness.mark_first_sync_done();
        {
            let db = lock_db(&harness.shared.db);
            let conn = db.as_ref().unwrap();
            alert_rules::set(conn, AlertScope::Group, alert_rules::ORGANIZATIONS, true).unwrap();
            alert_rules::set(conn, AlertScope::Owner, "O", true).unwrap();
        }
        let mut syncer = harness.syncer();

        tick(&mut syncer).await;

        assert_eq!(
            harness.recorder.alert_batches(),
            vec![vec![AlertItem {
                thread_id: "t1".to_owned(),
                kind: AlertKind::Repo("o/r".to_owned()),
                title: "Thread t1".to_owned(),
            }]]
        );
    }

    #[tokio::test]
    async fn should_alert_on_a_new_mention_in_a_thread_that_already_has_an_attention_event() {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        mount_issue_check(&server, 1, "ping @mockuser again", "2026-11-16T06:00:00Z").await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(json!([mention_notification(
                        "t1",
                        "2026-11-16T06:00:00Z",
                        "mention",
                        1
                    )]))
                    .insert_header("etag", "\"e1\""),
            )
            .mount(&server)
            .await;
        harness.seed_values(vec![mention_notification(
            "t1",
            "2026-11-16T04:00:00Z",
            "mention",
            1,
        )]);
        {
            let db = lock_db(&harness.shared.db);
            db.as_ref()
                .unwrap()
                .execute(
                    "UPDATE thread SET latest_comment_body = 'hi @mockuser', checked_for = updated_at
                     WHERE id = 't1'",
                    [],
                )
                .unwrap();
        }
        harness.store_mention_event("t1", "IC_old", "2026-11-16T04:00:00Z");
        harness.put_poll_state(&PollState {
            etag: Some("\"e0\"".to_owned()),
            last_success_at: Some("2026-11-16T05:00:00Z".to_owned()),
            ..PollState::default()
        });
        harness.mark_first_sync_done();
        let mut syncer = harness.syncer();

        tick(&mut syncer).await;

        assert_eq!(
            harness.recorder.alert_batches(),
            vec![vec![AlertItem {
                thread_id: "t1".to_owned(),
                kind: AlertKind::NeedAttention(AttentionCategory::Mention),
                title: "Thread t1".to_owned(),
            }]]
        );
    }

    #[tokio::test]
    async fn should_not_alert_when_a_check_sees_a_stored_event_again_after_updated_at_moves() {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        mount_issue_check_nodes(
            &server,
            1,
            json!([
                {"__typename": "IssueComment", "id": "IC_a", "body": "hi @mockuser", "createdAt": "2026-11-16T04:00:00Z"},
                {"__typename": "IssueComment", "id": "IC_b", "body": "thanks", "createdAt": "2026-11-16T06:00:00Z"}
            ]),
        )
        .await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(json!([mention_notification(
                        "t1",
                        "2026-11-16T06:00:00Z",
                        "mention",
                        1
                    )]))
                    .insert_header("etag", "\"e1\""),
            )
            .mount(&server)
            .await;
        harness.seed_values(vec![mention_notification(
            "t1",
            "2026-11-16T04:00:00Z",
            "mention",
            1,
        )]);
        {
            let db = lock_db(&harness.shared.db);
            db.as_ref()
                .unwrap()
                .execute(
                    "UPDATE thread SET checked_for = updated_at WHERE id = 't1'",
                    [],
                )
                .unwrap();
        }
        harness.store_mention_event("t1", "IC_a", "2026-11-16T04:00:00Z");
        harness.put_poll_state(&PollState {
            etag: Some("\"e0\"".to_owned()),
            last_success_at: Some("2026-11-16T05:00:00Z".to_owned()),
            ..PollState::default()
        });
        harness.mark_first_sync_done();
        let mut syncer = harness.syncer();

        tick(&mut syncer).await;

        assert_eq!(harness.attention_of("t1").as_deref(), Some("mention"));
        assert!(harness.recorder.alert_batches().is_empty());
    }

    #[tokio::test]
    async fn should_not_alert_for_old_backlog_surfacing_through_a_check() {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        harness
            .arrange_mention_tick(&server, "2026-11-16T04:00:00Z")
            .await;
        harness.mark_first_sync_done();
        let mut syncer = harness.syncer();

        tick(&mut syncer).await;

        assert_eq!(harness.attention_of("t1").as_deref(), Some("mention"));
        assert!(harness.recorder.alert_batches().is_empty());
    }

    #[tokio::test]
    async fn should_not_alert_on_the_first_sync_and_then_mark_it_done() {
        // (case, items when more than one, first sync reset after being done, thread to check)
        for (name, many, reset, thread) in [
            ("one item", None, false, "t1"),
            ("many items", Some(5), false, "t5"),
            ("many items after sign back in", Some(5), true, "t5"),
        ] {
            let server = start_server().await;
            let harness = Harness::new(&server.uri());
            match many {
                None => {
                    harness
                        .arrange_mention_tick(&server, "2026-11-16T06:00:00Z")
                        .await;
                }
                Some(count) => harness.arrange_mention_ticks(&server, count).await,
            }
            if reset {
                harness.mark_first_sync_done();
                let db = lock_db(&harness.shared.db);
                account::reset_first_sync_done(db.as_ref().unwrap()).unwrap();
            }
            assert!(!harness.first_sync_done(), "case {name}");
            let mut syncer = harness.syncer();

            tick(&mut syncer).await;

            assert_eq!(
                harness.attention_of(thread).as_deref(),
                Some("mention"),
                "case {name}"
            );
            assert!(harness.recorder.alert_batches().is_empty(), "case {name}");
            assert!(harness.first_sync_done(), "case {name}");
        }
    }

    #[tokio::test]
    async fn should_keep_the_first_sync_going_until_every_thread_had_its_first_check() {
        let harness = Harness::new("http://127.0.0.1:9");
        harness.seed(&[
            ("t1", "2026-11-16T06:00:00Z"),
            ("t2", "2026-11-16T05:00:00Z"),
        ]);
        harness.execute("UPDATE thread SET activity_at = NULL");
        let mut syncer = harness.syncer();

        // (thread a tick checks, first sync done afterward, threads left in the status)
        for (id, first_sync_done, left) in [("t1", false, Some(1)), ("t2", true, None)] {
            harness.execute(&format!(
                "UPDATE thread SET activity_at = updated_at, checked_for = updated_at WHERE id = '{id}'"
            ));
            syncer.capture_baseline().unwrap();
            syncer.baseline.as_mut().unwrap().changed = true;
            syncer.settle(Ok(())).await;

            assert_eq!(harness.first_sync_done(), first_sync_done, "after {id}");
            assert_eq!(
                harness.recorder.statuses().last().unwrap().first_sync_left,
                left,
                "after {id}"
            );
        }
    }

    #[tokio::test]
    async fn should_load_the_inbox_again_when_a_rebuild_leaves_threads_waiting_for_a_check() {
        // (case, threads have an activity time, first sync done afterward)
        for (name, checked, first_sync_done) in [
            ("threads hidden until checked", false, false),
            ("threads still showing", true, true),
        ] {
            let address = reserve_closed_port();
            let harness = Harness::new(&format!("http://{address}"));
            harness.arrange_checked_threads(CHECK_VERSION - 1);
            if checked {
                harness.execute("UPDATE thread SET activity_at = updated_at");
            }
            harness.mark_first_sync_done();

            let mut syncer = harness.syncer();
            assert!(syncer.run_work(Work::Launch).await.is_err());

            assert_eq!(harness.first_sync_done(), first_sync_done, "case {name}");
        }
    }

    #[tokio::test]
    async fn should_not_alert_for_a_plain_new_notification() {
        let server = start_server().await;
        mount_single_page_inbox(&server, &[("2", "2026-11-16T07:00:00Z")], "\"e2\"").await;
        let harness = Harness::new(&server.uri());
        harness.mark_first_sync_done();
        harness.put_poll_state(&PollState {
            etag: Some("\"e1\"".to_owned()),
            last_success_at: Some("2026-11-16T05:00:00Z".to_owned()),
            ..PollState::default()
        });
        let mut syncer = harness.syncer();

        tick(&mut syncer).await;

        assert_eq!(
            harness.recorder.inbox_change_sources(),
            vec![InboxChangeSource::Sync]
        );
        assert!(harness.recorder.alert_batches().is_empty());
    }

    #[tokio::test]
    async fn should_keep_alert_state_across_a_failed_tick() {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        harness
            .arrange_mention_tick(&server, "2026-11-16T06:00:00Z")
            .await;
        harness.mark_first_sync_done();
        let mut syncer = harness.syncer();
        syncer.capture_baseline().unwrap();
        syncer
            .settle(Err(Failure::Offline(OfflineCause::Connect)))
            .await;
        harness.put_poll_state(&PollState {
            etag: Some("\"e1\"".to_owned()),
            last_success_at: Some("2026-11-16T05:30:00Z".to_owned()),
            ..PollState::default()
        });

        tick(&mut syncer).await;

        assert_eq!(harness.recorder.alert_batches().len(), 1);
    }

    #[tokio::test]
    async fn should_take_no_baseline_in_a_tick_that_writes_nothing() {
        let server = start_server().await;
        mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
        let harness = Harness::new(&server.uri());
        harness.mark_first_sync_done();
        harness.put_poll_state(&PollState {
            etag: Some("\"e1\"".to_owned()),
            ..PollState::default()
        });
        let mut syncer = harness.syncer();

        syncer.run_work(Work::Poll).await.unwrap();

        assert!(syncer.baseline.is_none());
    }

    #[tokio::test]
    async fn should_raise_no_alert_for_a_tick_that_recorded_no_change() {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        harness
            .arrange_mention_tick(&server, "2026-11-16T06:00:00Z")
            .await;
        harness.mark_first_sync_done();
        let mut syncer = harness.syncer();
        syncer.capture_baseline().unwrap();
        harness.store_mention_event("t1", "IC_new", "2026-11-16T06:00:00Z");

        syncer.settle(Ok(())).await;

        assert!(harness.recorder.alert_batches().is_empty());
        assert!(syncer.baseline.is_some());
    }

    #[tokio::test]
    async fn should_alert_when_a_quiet_success_follows_a_failed_tick_that_changed_rows() {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        harness
            .arrange_mention_tick(&server, "2026-11-16T06:00:00Z")
            .await;
        harness.mark_first_sync_done();
        let mut syncer = harness.syncer();
        syncer.capture_baseline().unwrap();
        harness.store_mention_event("t1", "IC_new", "2026-11-16T06:00:00Z");
        syncer.changes.mark_changed();
        syncer
            .settle(Err(Failure::Offline(OfflineCause::Connect)))
            .await;

        syncer.settle(Ok(())).await;

        assert_eq!(harness.recorder.alert_batches().len(), 1);
    }

    #[tokio::test]
    async fn should_alert_on_a_new_mention_after_a_failed_tick_and_a_quiet_success() {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        harness
            .arrange_mention_tick(&server, "2026-11-16T06:00:00Z")
            .await;
        harness.mark_first_sync_done();
        let mut syncer = harness.syncer();
        syncer.capture_baseline().unwrap();
        syncer
            .settle(Err(Failure::Offline(OfflineCause::Connect)))
            .await;
        syncer.settle(Ok(())).await;
        assert!(syncer.baseline.is_some());

        tick(&mut syncer).await;

        assert_eq!(harness.recorder.alert_batches().len(), 1);
    }

    #[tokio::test]
    async fn should_alert_once_for_a_mention_whose_check_failed_in_a_successful_tick() {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        harness
            .arrange_mention_tick(&server, "2026-11-16T06:00:00Z")
            .await;
        harness.mark_first_sync_done();
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .respond_with(ResponseTemplate::new(502))
            .up_to_n_times(1)
            .with_priority(1)
            .mount(&server)
            .await;
        let mut syncer = harness.syncer();

        tick(&mut syncer).await;
        assert_eq!(harness.attention_of("t1"), None);
        tick(&mut syncer).await;
        tick(&mut syncer).await;

        let batches = harness.recorder.alert_batches();
        assert_eq!(batches.len(), 1);
        assert_eq!(batches[0].len(), 1);
    }

    #[tokio::test]
    async fn should_alert_once_per_thread_when_a_check_run_stops_early() {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        harness.arrange_mention_ticks(&server, 30).await;
        harness.mark_first_sync_done();
        // The second request shows the run's points spent, which ends it with threads queued.
        let timelines: HashMap<i64, Value> = (1..=30)
            .map(|n| (n, comment_nodes("ping @mockuser", "2026-11-16T06:00:00Z")))
            .collect();
        for (priority, remaining) in [(1, 4000), (2, 4000 - RUN_POINT_CEILING)] {
            issue_activities(timelines.clone(), remaining)
                .up_to_n_times(1)
                .with_priority(priority)
                .mount(&server)
                .await;
        }
        let mut syncer = harness.syncer();

        tick(&mut syncer).await;
        assert_eq!(checked_numbers(&server).await.len(), 20);
        tick(&mut syncer).await;
        assert_eq!(checked_numbers(&server).await.len(), 30);
        tick(&mut syncer).await;

        let mut alerted: Vec<String> = harness
            .recorder
            .alert_batches()
            .into_iter()
            .flatten()
            .map(|item| item.thread_id)
            .collect();
        alerted.sort();
        let mut expected: Vec<String> = (1..=30).map(|n| format!("t{n}")).collect();
        expected.sort();
        assert_eq!(alerted, expected);
    }

    /// Seeds `t1` to `t3` as open pull requests of the user's that list and need no activity check,
    /// each with the stored check status `running`, and mounts an inbox that lists them unchanged.
    async fn arrange_open_pull_requests(server: &MockServer, harness: &Harness) {
        mount_single_page_inbox(server, &[], "\"e1\"").await;
        let pull_requests = (1..=3)
            .map(|number| {
                let id = format!("t{number}");
                let mut value = mention_notification(&id, BRANCH_UPDATED_AT, "author", number);
                value["subject"]["type"] = json!("PullRequest");
                value
            })
            .collect();
        harness.seed_values(pull_requests);
        fill_activity(lock_db(&harness.shared.db).as_ref().unwrap());
        harness.execute(
            "UPDATE thread SET is_author = 1, subject_state = 'open', checked_for = updated_at,
                subject_number = CAST(substr(id, 2) AS INTEGER), check_status = 'running'",
        );
        harness.put_poll_state(&PollState {
            etag: Some("\"e1\"".to_owned()),
            last_success_at: Some("2026-11-16T05:00:00Z".to_owned()),
            ..PollState::default()
        });
        harness.mark_first_sync_done();
    }

    /// Answers pull request 1 as failing, 2 as a draft with no checks, and 3 as unreadable.
    async fn mount_check_status_answer(server: &MockServer) {
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(
                json!({"operationName": "CheckStatusBatch"}),
            ))
            .respond_with(BatchResponder {
                answer: |number| {
                    if number == 3 {
                        return AliasAnswer::Error("FORBIDDEN");
                    }
                    let rollup = (number == 1).then(|| json!({"state": "FAILURE"}));
                    AliasAnswer::Value(json!({"issueOrPullRequest": {
                        "__typename": "PullRequest",
                        "state": "OPEN",
                        "isDraft": number == 2,
                        "commits": {"nodes": [{"commit": {"statusCheckRollup": rollup}}]},
                    }}))
                },
                remaining: 4000,
            })
            .mount(server)
            .await;
    }

    #[tokio::test]
    async fn should_store_a_changed_check_status_without_making_the_thread_look_updated() {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        arrange_open_pull_requests(&server, &harness).await;
        mount_check_status_answer(&server).await;
        let listed = || {
            let db = lock_db(&harness.shared.db);
            threads::list_for_ui(db.as_ref().unwrap()).unwrap()
        };
        let mut expected = listed();
        for thread in &mut expected {
            thread.check_status = match thread.id.as_str() {
                "t1" => Some(ThreadCheckStatus::Failing),
                "t2" => None,
                _ => Some(ThreadCheckStatus::Running),
            };
            thread.is_draft = thread.id == "t2";
        }
        let unread = threads::unread_item_count(lock_db(&harness.shared.db).as_ref().unwrap());
        let mut syncer = harness.syncer();

        tick(&mut syncer).await;
        tick(&mut syncer).await;

        assert_eq!(listed(), expected);
        // The second tick reads the same statuses, so only the first reloads the list.
        assert_eq!(
            harness.recorder.inbox_change_sources(),
            [InboxChangeSource::Sync]
        );
        assert_eq!(harness.recorder.badges(), [unread.unwrap()]);
        assert!(harness.recorder.alert_batches().is_empty());
    }

    /// Answers every check status as `state`, with checks combined to `rollup`.
    async fn mount_status(server: &MockServer, state: &'static str, rollup: &'static str) {
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(
                json!({"operationName": "CheckStatusBatch"}),
            ))
            .respond_with(BatchResponder {
                answer: move |_| {
                    AliasAnswer::Value(json!({"issueOrPullRequest": {
                        "__typename": "PullRequest",
                        "state": state,
                        "isDraft": false,
                        "commits": {"nodes": [
                            {"commit": {"statusCheckRollup": {"state": rollup}}}
                        ]},
                    }}))
                },
                remaining: 4000,
            })
            .mount(server)
            .await;
    }

    /// Leaves `t1` of `arrange_open_pull_requests` alone in the inbox, with a failed run `run` of it
    /// that is unread, and turns the alerts of Your PRs on.
    fn add_failed_run_of_only_pull_request(harness: &Harness) {
        harness.execute("DELETE FROM thread WHERE id <> 't1'");
        harness.execute(
            "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, repo_owner_avatar_url, owner_type, subject_type, subject_title,
                reason, unread_remote, updated_at, activity_at, is_author, subject_state,
                ci_pr_number, ci_pr_title, ci_pr_checked_for, ci_outcome, ci_from_viewer_pr)
             SELECT 'run', repo_full_name, repo_owner, repo_name, repo_private, repo_html_url,
                repo_owner_avatar_url, owner_type, 'CheckSuite',
                'CI workflow run failed for fix branch', 'ci_activity', 1, updated_at,
                activity_at, 1, 'open', 1, subject_title, updated_at, 'failure', 1
             FROM thread WHERE id = 't1'",
        );
        let db = lock_db(&harness.shared.db);
        alert_rules::set(
            db.as_ref().unwrap(),
            AlertScope::Group,
            alert_rules::YOUR_PRS,
            true,
        )
        .unwrap();
    }

    #[tokio::test]
    async fn should_read_a_failure_and_update_the_badge_in_the_sync_whose_checks_pass() {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        arrange_open_pull_requests(&server, &harness).await;
        add_failed_run_of_only_pull_request(&harness);
        harness.execute("UPDATE thread SET unread_remote = id = 'run', check_status = 'passing'");
        mount_status(&server, "OPEN", "SUCCESS").await;

        tick(&mut harness.syncer()).await;

        assert_eq!(harness.recorder.badges(), [0]);
        assert_eq!(
            harness.recorder.inbox_change_sources(),
            [InboxChangeSource::Sync]
        );
    }

    #[tokio::test]
    async fn should_raise_no_alert_for_a_merge_that_brought_no_notification() {
        for held in [false, true] {
            let server = start_server().await;
            let harness = Harness::new(&server.uri());
            arrange_open_pull_requests(&server, &harness).await;
            add_failed_run_of_only_pull_request(&harness);
            mount_status(&server, "MERGED", "SUCCESS").await;
            let mut syncer = harness.syncer();
            if held {
                syncer.capture_baseline().unwrap();
            }

            tick(&mut syncer).await;
            // A later change makes the next sync compare again.
            syncer.capture_baseline().unwrap();
            syncer.changes.mark_changed();
            tick(&mut syncer).await;

            let state: String = harness.query("SELECT subject_state FROM thread WHERE id = 't1'");
            assert_eq!(state, "merged", "held: {held}");
            assert!(harness.recorder.alert_batches().is_empty(), "held: {held}");
        }
    }

    #[tokio::test]
    async fn should_alert_for_someone_elses_merge_and_read_the_failures_of_the_pull_request() {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        arrange_open_pull_requests(&server, &harness).await;
        add_failed_run_of_only_pull_request(&harness);
        // The merge updated the own notification, which the user read on GitHub since. The run's
        // still says open.
        harness.execute("UPDATE thread SET checked_for = NULL, unread_remote = 0 WHERE id = 't1'");
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(json!({"operationName": "ActivityBatch"})))
            .respond_with(BatchResponder {
                answer: |_| {
                    AliasAnswer::Value(json!({"issueOrPullRequest": {
                        "__typename": "PullRequest", "viewerDidAuthor": true, "state": "MERGED",
                        "stateReason": null, "body": "opening", "isDraft": false,
                        "createdAt": "2026-11-01T00:00:00Z", "headRef": null,
                        "timelineItems": {"nodes": []}
                    }}))
                },
                remaining: 4000,
            })
            .mount(&server)
            .await;
        mount_status(&server, "MERGED", "FAILURE").await;

        tick(&mut harness.syncer()).await;

        assert_eq!(
            harness.recorder.alert_batches(),
            [vec![AlertItem {
                thread_id: "t1".to_owned(),
                kind: AlertKind::PullRequestMerged,
                title: "Thread t1".to_owned(),
            }]]
        );
        assert_eq!(harness.recorder.badges().last(), Some(&0));
    }

    #[tokio::test]
    async fn should_give_a_new_ci_thread_its_pull_requests_check_status_in_the_same_sync() {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        arrange_open_pull_requests(&server, &harness).await;
        // Without its own notification, the row of pull request 1 is the CI thread alone.
        harness.execute("DELETE FROM thread WHERE id = 't1'");
        harness.seed_values(vec![ci_notification("ci", BRANCH_UPDATED_AT)]);
        mount_check_status_answer(&server).await;
        let login = account::get(lock_db(&harness.shared.db).as_ref().unwrap())
            .unwrap()
            .unwrap()
            .account
            .login;
        Mock::given(method("GET"))
            .and(path("/repos/o/r/actions/runs"))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(json!({"workflow_runs": [{
                    "id": 1, "name": "Notification test", "head_branch": "feat/login-form",
                    "conclusion": "failure", "updated_at": BRANCH_UPDATED_AT, "run_attempt": 1,
                    "run_number": 1, "triggering_actor": {"login": login},
                    "html_url": "https://github.com/o/r/actions/runs/1", "head_sha": "abc",
                    "event": "pull_request",
                }]})),
            )
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(
                json!({"operationName": "BranchPullRequestsBatch"}),
            ))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "data": {"t0": {
                    "pullRequests": {"nodes": [{
                        "number": 1, "title": "Fix login", "isCrossRepository": false,
                        "headRefName": "feat/login-form", "headRefOid": "abc",
                        "viewerDidAuthor": true, "author": null, "authorAssociation": "MEMBER",
                        "state": "OPEN", "isDraft": false,
                        "baseRepository": {"viewerPermission": "WRITE"},
                    }]},
                }},
            })))
            .mount(&server)
            .await;

        tick(&mut harness.syncer()).await;

        let listed = threads::list_for_ui(lock_db(&harness.shared.db).as_ref().unwrap()).unwrap();
        let ci = listed.iter().find(|thread| thread.id == "ci").unwrap();
        assert_eq!(ci.number, Some(1));
        assert_eq!(ci.check_status, Some(ThreadCheckStatus::Failing));
    }

    #[tokio::test]
    async fn should_ask_for_no_check_status_of_pull_requests_the_user_can_only_read() {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        arrange_open_pull_requests(&server, &harness).await;
        harness.execute("UPDATE thread SET is_author = 0, check_status = NULL");
        mount_check_status_answer(&server).await;

        tick(&mut harness.syncer()).await;

        let asked = server
            .received_requests()
            .await
            .unwrap()
            .iter()
            .any(|request| request.url.path() == "/graphql");
        assert!(!asked);
    }

    #[tokio::test]
    async fn should_ask_for_no_check_status_while_the_window_is_hidden() {
        let server = start_server().await;
        let mut harness = Harness::new(&server.uri());
        harness.shared.window_visible = watch::Sender::new(false).subscribe();
        arrange_open_pull_requests(&server, &harness).await;
        mount_check_status_answer(&server).await;

        tick(&mut harness.syncer()).await;

        let asked = server
            .received_requests()
            .await
            .unwrap()
            .iter()
            .any(|request| request.url.path() == "/graphql");
        assert!(!asked);
    }

    struct NeverEnds;

    impl Sleeper for NeverEnds {
        fn sleep(&self, _: Duration) -> SleepFuture {
            Box::pin(std::future::pending())
        }
    }

    #[tokio::test]
    async fn should_not_bring_back_a_queued_done_thread_that_a_poll_lists() {
        let server = start_server().await;
        mount_single_page_inbox(
            &server,
            &[("2", "2026-11-16T09:00:00Z"), ("1", "2026-11-16T08:00:00Z")],
            "\"e2\"",
        )
        .await;
        let harness = Harness::new(&server.uri());
        harness.seed(&[("1", "2026-11-16T06:00:00Z")]);
        harness.put_poll_state(&PollState {
            etag: Some("\"e1\"".to_owned()),
            ..PollState::default()
        });
        {
            let db = lock_db(&harness.shared.db);
            db::action_queue::set_wanted(
                db.as_ref().unwrap(),
                "1",
                db::action_queue::Wanted::Done,
                db::action_queue::Origin::User,
                Timestamp::now(),
            )
            .unwrap();
        }
        let mut syncer = harness.syncer();

        tick(&mut syncer).await;

        assert_eq!(
            harness.recorder.inbox_change_sources(),
            vec![InboxChangeSource::FirstSync]
        );
        assert_eq!(
            harness.query::<String>("SELECT updated_at FROM thread WHERE id = '1'"),
            "2026-11-16T06:00:00Z"
        );
        let listed: Vec<String> = {
            let db = lock_db(&harness.shared.db);
            threads::list_for_ui(db.as_ref().unwrap())
                .unwrap()
                .into_iter()
                .map(|thread| thread.id)
                .collect()
        };
        assert_eq!(listed, ["2"]);
    }

    async fn mount_done_listing(server: &MockServer, items: &[(&str, &str)], etag: &str) {
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param("is_done", "true"))
            .and(header("if-none-match", etag))
            .respond_with(ResponseTemplate::new(304).insert_header("etag", etag))
            .mount(server)
            .await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param("is_done", "true"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(page(items))
                    .insert_header("etag", etag),
            )
            .mount(server)
            .await;
    }

    impl Harness {
        fn visible_ids(&self) -> Vec<String> {
            let db = lock_db(&self.shared.db);
            threads::list_for_ui(db.as_ref().unwrap())
                .unwrap()
                .into_iter()
                .map(|thread| thread.id)
                .collect()
        }

        fn hide(&self, id: &str) {
            let db = lock_db(&self.shared.db);
            db.as_ref()
                .unwrap()
                .execute("UPDATE thread SET is_done = 1 WHERE id = ?1", params![id])
                .unwrap();
        }
    }

    #[tokio::test]
    async fn should_keep_a_thread_hidden_when_both_listings_name_it_and_no_row_exists() {
        for work in [Work::Poll, Work::Reconcile] {
            let server = start_server().await;
            mount_done_listing(&server, &[("1", "2026-11-16T06:00:00Z")], "\"d1\"").await;
            mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
            let harness = Harness::new(&server.uri());
            let mut syncer = harness.syncer();

            let result = syncer.run_work(work).await;
            syncer.settle(result).await;

            assert_eq!(harness.visible_ids(), Vec::<String>::new(), "{work:?}");
            assert_eq!(
                harness.recorder.inbox_change_sources(),
                Vec::<InboxChangeSource>::new(),
                "{work:?}"
            );
            assert_eq!(
                harness.poll_state().done_etag.as_deref(),
                Some("\"d1\""),
                "{work:?}"
            );
        }
    }

    #[tokio::test]
    async fn should_keep_a_hidden_row_hidden_when_the_done_listing_is_not_modified() {
        let server = start_server().await;
        mount_done_listing(&server, &[("1", "2026-11-16T06:00:00Z")], "\"d1\"").await;
        mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
        let harness = Harness::new(&server.uri());
        harness.seed(&[("1", "2026-11-16T06:00:00Z")]);
        harness.hide("1");
        harness.put_poll_state(&PollState {
            done_etag: Some("\"d1\"".to_owned()),
            ..PollState::default()
        });
        let mut syncer = harness.syncer();

        tick(&mut syncer).await;

        assert_eq!(harness.visible_ids(), Vec::<String>::new());
        assert_eq!(harness.poll_state().done_etag.as_deref(), Some("\"d1\""));
    }

    #[tokio::test]
    async fn should_show_a_done_thread_again_when_its_updated_at_moved() {
        let server = start_server().await;
        mount_single_page_inbox(&server, &[("1", "2026-11-16T07:00:00Z")], "\"e1\"").await;
        let harness = Harness::new(&server.uri());
        harness.seed(&[("1", "2026-11-16T06:00:00Z")]);
        harness.hide("1");
        let mut syncer = harness.syncer();

        tick(&mut syncer).await;

        assert_eq!(harness.visible_ids(), ["1"]);
    }

    async fn woke(wake: &Notify) -> bool {
        tokio::time::timeout(Duration::from_millis(100), wake.notified())
            .await
            .is_ok()
    }

    #[tokio::test]
    async fn should_wake_the_action_queue_after_a_successful_tick_and_not_while_offline() {
        let server = start_server().await;
        mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
        let harness = Harness::new(&server.uri());
        let mut syncer = harness.syncer();

        syncer
            .settle(Err(Failure::Offline(OfflineCause::Connect)))
            .await;
        assert!(!woke(&harness.shared.action_wake).await);

        tick(&mut syncer).await;
        assert!(woke(&harness.shared.action_wake).await);
    }

    /// A failed sync must not release the queued actions GitHub failed to apply, or it would count
    /// as a retry.
    #[tokio::test]
    async fn should_tick_the_action_queue_with_the_next_sync_only_after_a_good_sync() {
        let server = start_server().await;
        mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
        let harness = Harness::new(&server.uri());
        let mut syncer = harness.syncer();

        syncer.settle(Err(Failure::Other)).await;
        syncer
            .settle(Err(Failure::Offline(OfflineCause::Connect)))
            .await;
        assert_eq!(harness.shared.action_tick.next_sync_at(), None);

        let before = Timestamp::now();
        tick(&mut syncer).await;
        let next_sync_at = harness.shared.action_tick.next_sync_at().unwrap();
        let wait = Duration::try_from(next_sync_at - before).unwrap();
        assert!(wait <= syncer.poll_wait() + Duration::from_secs(1));
        assert!(wait >= syncer.poll_wait() - Duration::from_secs(5));
    }

    #[tokio::test]
    async fn should_set_the_badge_to_the_unread_item_count_after_a_change() {
        let server = start_server().await;
        mount_single_page_inbox(
            &server,
            &[("2", "2026-11-16T07:00:00Z"), ("1", "2026-11-16T06:00:00Z")],
            "\"e2\"",
        )
        .await;
        let harness = Harness::new(&server.uri());
        harness.seed(&[("1", "2026-11-16T06:00:00Z")]);
        harness.put_poll_state(&PollState {
            etag: Some("\"e1\"".to_owned()),
            ..PollState::default()
        });
        let mut syncer = harness.syncer();

        tick(&mut syncer).await;

        assert_eq!(harness.unread_item_count(), 2);
        assert_eq!(harness.recorder.badges(), vec![2]);
    }

    /// A harness after its first sync, with alerts on for Your PRs and organization repos, and a
    /// successful poll before the CI notifications of these tests.
    fn ci_alert_harness(server: &MockServer) -> Harness {
        let harness = Harness::new(&server.uri());
        harness.mark_first_sync_done();
        harness.put_poll_state(&PollState {
            etag: Some("\"e0\"".to_owned()),
            last_success_at: Some("2026-11-16T05:00:00Z".to_owned()),
            ..PollState::default()
        });
        let db = lock_db(&harness.shared.db);
        let conn = db.as_ref().unwrap();
        alert_rules::set(conn, AlertScope::Group, alert_rules::YOUR_PRS, true).unwrap();
        alert_rules::set(conn, AlertScope::Group, alert_rules::ORGANIZATIONS, true).unwrap();
        drop(db);
        harness
    }

    /// Lists one CI notification titled for a run that ended in `outcome`.
    async fn mount_ci_listing(server: &MockServer, outcome: &str) {
        let mut ci = ci_notification("ci", "2026-11-16T06:00:00Z");
        ci["subject"]["title"] = json!(format!(
            "Notification test workflow run {outcome} for feat/login-form branch"
        ));
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .and(header("if-none-match", "\"e1\""))
            .respond_with(ResponseTemplate::new(304).insert_header("etag", "\"e1\""))
            .mount(server)
            .await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(query_param_is_missing("is_done"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(Value::Array(vec![ci]))
                    .insert_header("etag", "\"e1\""),
            )
            .mount(server)
            .await;
    }

    /// The lookup finds the user's pull request in `state`.
    async fn mount_ci_lookup(server: &MockServer, state: &str) {
        let nodes = json!([{
            "number": 1, "title": "Fix login", "isCrossRepository": false,
            "headRefName": "feat/login-form", "headRefOid": "abc",
            "viewerDidAuthor": true, "author": null, "authorAssociation": "MEMBER",
            "state": state, "isDraft": false,
            "baseRepository": {"viewerPermission": "WRITE"},
        }]);
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(
                json!({"operationName": "BranchPullRequestsBatch"}),
            ))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "data": {"t0": {"pullRequests": {"nodes": nodes}}},
            })))
            .mount(server)
            .await;
        // The harness account is `mockuser`, who started the run.
        Mock::given(method("GET"))
            .and(path("/repos/o/r/actions/runs"))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(json!({"workflow_runs": [{
                    "id": 1, "name": "Notification test", "head_branch": "feat/login-form",
                    "conclusion": "failure", "updated_at": "2026-11-16T06:00:00Z",
                    "run_attempt": 1, "run_number": 1,
                    "triggering_actor": {"login": "mockuser"},
                    "html_url": "https://github.com/o/r/actions/runs/1", "head_sha": "abc",
                    "event": "pull_request",
                }]})),
            )
            .mount(server)
            .await;
    }

    /// The lookup fails once, then finds the user's pull request or none on the branch.
    async fn mount_ci_lookup_failing_once(server: &MockServer, has_pull_request: bool) {
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .respond_with(ResponseTemplate::new(502))
            .up_to_n_times(1)
            .with_priority(1)
            .mount(server)
            .await;
        let nodes = if has_pull_request {
            json!([{
                "number": 1, "title": "Fix login", "isCrossRepository": false,
                "headRefName": "feat/login-form", "headRefOid": "abc",
                "viewerDidAuthor": true, "author": null, "authorAssociation": "MEMBER",
                "state": "OPEN", "isDraft": false,
                "baseRepository": {"viewerPermission": "READ"},
            }])
        } else {
            json!([])
        };
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(
                json!({"operationName": "BranchPullRequestsBatch"}),
            ))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "data": {"t0": {"pullRequests": {"nodes": nodes}}},
            })))
            .mount(server)
            .await;
        // The harness account is `mockuser`, who started the run.
        Mock::given(method("GET"))
            .and(path("/repos/o/r/actions/runs"))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(json!({"workflow_runs": [{
                    "id": 1, "name": "Notification test", "head_branch": "feat/login-form",
                    "conclusion": "failure", "updated_at": "2026-11-16T06:00:00Z",
                    "run_attempt": 1, "run_number": 1,
                    "triggering_actor": {"login": "mockuser"},
                    "html_url": "https://github.com/o/r/actions/runs/1", "head_sha": "abc",
                    "event": "pull_request",
                }]})),
            )
            .mount(server)
            .await;
    }

    #[tokio::test]
    async fn should_alert_once_for_a_run_whose_lookup_answers_in_a_later_sync() {
        // (case, outcome in the title, outcome already shown, has a pull request, alert)
        let cases = [
            ("new, no pull request", "failed", None, false, true),
            ("new, pull request", "failed", None, true, true),
            ("new and quiet", "succeeded", None, false, false),
            (
                "shown as passed, now failed",
                "failed",
                Some("success"),
                false,
                true,
            ),
            (
                "shown as failed, now passed",
                "succeeded",
                Some("failure"),
                false,
                false,
            ),
        ];
        for (name, outcome, shown, has_pull_request, alerts) in cases {
            let server = start_server().await;
            mount_ci_listing(&server, outcome).await;
            mount_ci_lookup_failing_once(&server, has_pull_request).await;
            let harness = ci_alert_harness(&server);
            if let Some(shown) = shown {
                harness.seed_values(vec![ci_notification("ci", "2026-11-16T04:00:00Z")]);
                harness.execute(&format!(
                    "UPDATE thread SET ci_outcome = '{shown}', ci_pr_checked_for = updated_at"
                ));
            }
            let mut syncer = harness.syncer();

            tick(&mut syncer).await;
            assert!(harness.recorder.alert_batches().is_empty(), "{name}");
            tick(&mut syncer).await;
            tick(&mut syncer).await;

            let kinds: Vec<AlertKind> = harness
                .recorder
                .alert_batches()
                .into_iter()
                .flatten()
                .map(|item| item.kind)
                .collect();
            let expected = match (alerts, has_pull_request) {
                (false, _) => vec![],
                (true, true) => vec![AlertKind::YourPullRequest],
                (true, false) => vec![AlertKind::Repo("o/r".to_owned())],
            };
            assert_eq!(kinds, expected, "{name}");
        }
    }

    /// The run is stored and waiting, and no listing write takes the baseline first.
    #[tokio::test]
    async fn should_alert_for_a_waiting_run_that_the_sync_does_not_list_again() {
        let server = start_server().await;
        mount_ci_listing(&server, "failed").await;
        mount_ci_lookup_failing_once(&server, false).await;
        let harness = ci_alert_harness(&server);
        harness.put_poll_state(&PollState {
            etag: Some("\"e1\"".to_owned()),
            last_success_at: Some("2026-11-16T05:00:00Z".to_owned()),
            ..PollState::default()
        });
        harness.seed_values(vec![ci_notification("ci", "2026-11-16T06:00:00Z")]);
        let mut syncer = harness.syncer();

        tick(&mut syncer).await;
        tick(&mut syncer).await;

        assert_eq!(harness.recorder.alert_batches().len(), 1);
    }

    #[tokio::test]
    async fn should_report_a_change_when_a_lookup_reveals_a_run_without_a_pull_request() {
        for title in [
            "Notification test workflow run failed for feat/login-form branch",
            "Deployment review requested",
        ] {
            let server = start_server().await;
            mount_single_page_inbox(&server, &[], "\"e1\"").await;
            Mock::given(method("POST"))
                .and(path("/graphql"))
                .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                    "data": {"t0": {"pullRequests": {"nodes": []}}},
                })))
                .mount(&server)
                .await;
            let harness = Harness::new(&server.uri());
            harness.mark_first_sync_done();
            harness.put_poll_state(&PollState {
                etag: Some("\"e1\"".to_owned()),
                ..PollState::default()
            });
            let mut ci = ci_notification("ci", "2026-11-16T06:00:00Z");
            ci["subject"]["title"] = json!(title);
            harness.seed_values(vec![ci]);
            let mut syncer = harness.syncer();

            tick(&mut syncer).await;

            assert_eq!(
                harness.recorder.inbox_change_sources(),
                [InboxChangeSource::Sync],
                "{title}"
            );
            assert_eq!(harness.recorder.badges(), [1], "{title}");
        }
    }

    #[tokio::test]
    async fn should_finish_the_first_sync_once_a_failing_run_shows_as_a_workflow_run() {
        let server = start_server().await;
        mount_single_page_inbox(&server, &[], "\"e1\"").await;
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .respond_with(ResponseTemplate::new(502))
            .mount(&server)
            .await;
        let harness = Harness::new(&server.uri());
        harness.put_poll_state(&PollState {
            etag: Some("\"e1\"".to_owned()),
            ..PollState::default()
        });
        harness.seed_values(vec![ci_notification("ci", "2026-11-16T06:00:00Z")]);
        let listed =
            || threads::list_for_ui(lock_db(&harness.shared.db).as_ref().unwrap()).unwrap();
        let mut syncer = harness.syncer();

        for _ in 0..2 {
            tick(&mut syncer).await;

            assert!(listed().is_empty());
            assert!(!harness.first_sync_done());
            assert_eq!(
                harness.recorder.statuses().last().unwrap().first_sync_left,
                Some(1)
            );
        }
        tick(&mut syncer).await;

        assert_eq!(
            listed()[0].subject_type,
            crate::dto::SubjectType::CheckSuite
        );
        assert!(harness.first_sync_done());
    }
}
