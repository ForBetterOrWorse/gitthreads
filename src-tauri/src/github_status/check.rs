//! Keeps the last reading of GitHub's status page current: a check at session start and five
//! minutes after each check starts, and a check on request. A check that comes due while nobody
//! can see the window, or while the screen is locked, waits. `run` takes its source, clock, and
//! sleeper as arguments, so tests drive it with fakes.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use jiff::Timestamp;
use tauri::async_runtime::JoinHandle;
use tokio::sync::{Notify, watch};

use super::fetch::{FetchError, StatusSource};
use super::parse::{GithubStatus, ParseError, parse};
use crate::actions::Clock;
use crate::app_update::wait_until_next_check;
use crate::diagnostics::event::FailureKind;
use crate::diagnostics::{DiagEvent, LastFailure};
use crate::dto::GithubStatusCheck;
use crate::sync::poller::Sleeper;
use crate::timestamp::rfc3339_secs;

pub const GITHUB_STATUS_CHANGED_EVENT: &str = "github-status-changed";

const CHECK_INTERVAL: Duration = Duration::from_secs(5 * 60);
/// A refresh within this long of the last check's start does nothing.
const MIN_REFRESH_GAP: Duration = Duration::from_secs(60);
/// A good check this old no longer says what GitHub's state is now. At three check intervals,
/// a third failed check in a row marks it stale.
const STALE_AFTER: Duration = Duration::from_secs(15 * 60);

/// The last good check and when it started.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GoodCheck {
    pub status: GithubStatus,
    pub started: Timestamp,
}

impl GoodCheck {
    /// The check as the UI reads it at `now`.
    pub fn reading(&self, now: Timestamp) -> GithubStatusCheck {
        // A clock set back counts as no time passed.
        let age = Duration::try_from(now - self.started).unwrap_or(Duration::ZERO);
        GithubStatusCheck {
            status: self.status.clone(),
            checked_at: rfc3339_secs(self.started),
            stale: age >= STALE_AFTER,
        }
    }
}

#[derive(Debug, thiserror::Error)]
enum CheckError {
    #[error(transparent)]
    Fetch(#[from] FetchError),
    #[error("could not read the summary: {0}")]
    Parse(#[from] ParseError),
}

impl CheckError {
    fn kind(&self) -> FailureKind {
        match self {
            CheckError::Fetch(FetchError::Status(status)) if status.is_server_error() => {
                FailureKind::ServerError
            }
            CheckError::Fetch(FetchError::Status(status)) if status.is_client_error() => {
                FailureKind::ClientError
            }
            CheckError::Fetch(FetchError::Status(_)) => FailureKind::Other,
            CheckError::Fetch(FetchError::Network(_)) => FailureKind::Offline,
            CheckError::Fetch(FetchError::TooLarge | FetchError::NotText)
            | CheckError::Parse(_) => FailureKind::BadBody,
        }
    }

    /// The HTTP status, when the server answered with an error.
    fn status(&self) -> Option<u16> {
        match self {
            CheckError::Fetch(FetchError::Status(status)) => Some(status.as_u16()),
            _ => None,
        }
    }
}

async fn check(source: &impl StatusSource) -> Result<GithubStatus, CheckError> {
    Ok(parse(&source.summary().await?)?)
}

/// Checks at once, then five minutes after the start of each check, whether it worked or not.
/// A good check replaces `last_check` and a failed one leaves it. Both emit, and so does the
/// moment the stored check turns stale when that comes between checks, since a refresh can move
/// the schedule off the five-minute grid.
/// A wake-up from `refresh` ends the wait early once the last check started a minute ago or
/// more. A due check waits until the window is visible and the screen unlocked, so a window
/// shown without a missed check sends nothing. Ends when stopped.
#[allow(clippy::too_many_arguments)]
pub async fn run(
    source: impl StatusSource,
    stopped: Arc<AtomicBool>,
    last_check: Arc<Mutex<Option<GoodCheck>>>,
    refresh: Arc<Notify>,
    mut visible: watch::Receiver<bool>,
    mut screen_locked: watch::Receiver<bool>,
    clock: impl Clock,
    sleeper: impl Sleeper,
    emit: impl Fn(),
) {
    let mut last_failure = LastFailure::default();
    while !stopped.load(Ordering::SeqCst) {
        loop {
            visible
                .wait_for(|visible| *visible)
                .await
                .expect("the app state holds the sender while the app runs");
            screen_locked
                .wait_for(|locked| !*locked)
                .await
                .expect("the app state holds the sender while the app runs");
            // The window may have hidden during the wait for the unlock.
            if *visible.borrow() {
                break;
            }
        }
        let started = clock.now();
        let result = check(&source).await;
        if stopped.load(Ordering::SeqCst) {
            return;
        }
        match result {
            Ok(status) => {
                last_failure.succeeded();
                *last_check.lock().unwrap_or_else(PoisonError::into_inner) =
                    Some(GoodCheck { status, started });
            }
            Err(error) => {
                let kind = error.kind();
                last_failure.failed(
                    kind,
                    DiagEvent::StatusCheckFailed {
                        kind,
                        status: error.status(),
                    },
                );
            }
        }
        emit();
        let next_at = started + CHECK_INTERVAL;
        let good_started = last_check
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .as_ref()
            .map(|good| good.started)
            .filter(|good_started| {
                let stale_at = *good_started + STALE_AFTER;
                stale_at > clock.now() && stale_at < next_at
            });
        let next_check = async {
            if let Some(good_started) = good_started {
                wait_until_next_check(good_started, STALE_AFTER, &clock, &sleeper).await;
                emit();
            }
            wait_until_next_check(started, CHECK_INTERVAL, &clock, &sleeper).await;
        };
        tokio::pin!(next_check);
        loop {
            tokio::select! {
                () = &mut next_check => break,
                () = refresh.notified() => {
                    let since_start = Duration::try_from(clock.now() - started).unwrap_or(Duration::ZERO);
                    if since_start >= MIN_REFRESH_GAP {
                        break;
                    }
                }
            }
        }
    }
}

pub struct GithubStatusHandle {
    stopped: Arc<AtomicBool>,
    refresh: Arc<Notify>,
    task: JoinHandle<()>,
}

impl GithubStatusHandle {
    #[expect(
        clippy::too_many_arguments,
        reason = "each argument is one shared piece the tests replace with a fake"
    )]
    pub fn start(
        source: impl StatusSource + 'static,
        last_check: Arc<Mutex<Option<GoodCheck>>>,
        refresh: Arc<Notify>,
        visible: watch::Receiver<bool>,
        screen_locked: watch::Receiver<bool>,
        clock: impl Clock + 'static,
        sleeper: impl Sleeper + 'static,
        emit: impl Fn() + Send + Sync + 'static,
    ) -> Self {
        let stopped = Arc::new(AtomicBool::new(false));
        let task = tauri::async_runtime::spawn(run(
            source,
            Arc::clone(&stopped),
            last_check,
            Arc::clone(&refresh),
            visible,
            screen_locked,
            clock,
            sleeper,
            emit,
        ));
        Self {
            stopped,
            refresh,
            task,
        }
    }

    /// Starts a check now, unless the last one started less than a minute ago, or once the window
    /// shows when it is hidden. Does nothing during a check.
    pub fn refresh(&self) {
        self.refresh.notify_waiters();
    }

    /// The flag stops writes at once, even before the task reaches its next await.
    pub fn stop(self) {
        self.stopped.store(true, Ordering::SeqCst);
        self.task.abort();
    }
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;

    use reqwest::StatusCode;

    use super::*;
    use crate::diagnostics::test_log::lines_on_this_thread;
    use crate::github_status::fetch::SummaryFuture;
    use crate::sync::poller::SleepFuture;
    use jiff::SignedDuration;

    const NORMAL: &str = include_str!("fixtures/normal.json");

    fn start_time() -> Timestamp {
        "2026-12-15T12:00:00Z".parse::<Timestamp>().unwrap()
    }

    fn bad_gateway() -> Result<String, FetchError> {
        Err(FetchError::Status(StatusCode::BAD_GATEWAY))
    }

    /// Answers each request in order, then with a failure.
    struct FakeSource {
        answers: Mutex<VecDeque<Result<String, FetchError>>>,
        requests: Mutex<usize>,
    }

    impl FakeSource {
        fn new(answers: Vec<Result<String, FetchError>>) -> Arc<Self> {
            Arc::new(Self {
                answers: Mutex::new(answers.into()),
                requests: Mutex::new(0),
            })
        }

        fn requests(&self) -> usize {
            *self.requests.lock().unwrap()
        }
    }

    impl StatusSource for Arc<FakeSource> {
        fn summary(&self) -> SummaryFuture<'_> {
            *self.requests.lock().unwrap() += 1;
            let answer = self
                .answers
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or_else(bad_gateway);
            Box::pin(std::future::ready(answer))
        }
    }

    /// A clock the test sets, and a sleeper that advances it as if the time passed, or, when
    /// `hang` is set, waits for `release` and then advances it.
    struct FakeTime {
        now: Mutex<Timestamp>,
        sleeps: Mutex<Vec<Duration>>,
        /// Stops the loop after this many sleeps.
        stop_after: usize,
        stopped: Arc<AtomicBool>,
        hang: bool,
        release: Notify,
    }

    impl FakeTime {
        fn new(stopped: &Arc<AtomicBool>, stop_after: usize, hang: bool) -> Arc<Self> {
            Arc::new(Self {
                now: Mutex::new(start_time()),
                sleeps: Mutex::default(),
                stop_after,
                stopped: Arc::clone(stopped),
                hang,
                release: Notify::new(),
            })
        }

        fn advance(&self, seconds: i64) {
            *self.now.lock().unwrap() += SignedDuration::from_secs(seconds);
        }
    }

    impl Clock for Arc<FakeTime> {
        fn now(&self) -> Timestamp {
            *self.now.lock().unwrap()
        }
    }

    impl Sleeper for Arc<FakeTime> {
        fn sleep(&self, duration: Duration) -> SleepFuture {
            let mut sleeps = self.sleeps.lock().unwrap();
            sleeps.push(duration);
            if self.hang {
                let time = Arc::clone(self);
                return Box::pin(async move {
                    time.release.notified().await;
                    *time.now.lock().unwrap() += duration;
                });
            }
            *self.now.lock().unwrap() += duration;
            if sleeps.len() >= self.stop_after {
                self.stopped.store(true, Ordering::SeqCst);
            }
            Box::pin(std::future::ready(()))
        }
    }

    async fn run_to_end(
        source: &Arc<FakeSource>,
        time: &Arc<FakeTime>,
        stopped: Arc<AtomicBool>,
    ) -> Option<GoodCheck> {
        let slot = Arc::new(Mutex::new(None));
        let (_visible, visible_rx) = watch::channel(true);
        let (_screen, screen_rx) = watch::channel(false);
        run(
            Arc::clone(source),
            stopped,
            Arc::clone(&slot),
            Arc::new(Notify::new()),
            visible_rx,
            screen_rx,
            Arc::clone(time),
            Arc::clone(time),
            || {},
        )
        .await;
        slot.lock().unwrap().clone()
    }

    #[tokio::test]
    async fn should_check_again_five_minutes_after_the_start_of_each_check_even_after_a_failure() {
        let stopped = Arc::new(AtomicBool::new(false));
        let time = FakeTime::new(&stopped, 2, false);
        let source = FakeSource::new(vec![bad_gateway(), Ok(NORMAL.to_owned())]);

        let last = run_to_end(&source, &time, stopped).await.unwrap();

        assert_eq!(source.requests(), 2);
        assert_eq!(*time.sleeps.lock().unwrap(), [Duration::from_secs(300); 2]);
        assert_eq!(last.started, start_time() + SignedDuration::from_mins(5));
    }

    #[test]
    fn should_log_a_status_failure_only_when_its_kind_changes() {
        let status = |code: StatusCode| Err(FetchError::Status(code));
        let offline = || Err(FetchError::Network("connect"));
        // One thread runs the whole case, so the capture holds only its own lines.
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        let lines = lines_on_this_thread(|| {
            runtime.block_on(async {
                let stopped = Arc::new(AtomicBool::new(false));
                let time = FakeTime::new(&stopped, 5, false);
                let source = FakeSource::new(vec![
                    bad_gateway(),
                    status(StatusCode::SERVICE_UNAVAILABLE),
                    offline(),
                    Ok(NORMAL.to_owned()),
                    offline(),
                ]);
                run_to_end(&source, &time, stopped).await;
            });
        });
        assert_eq!(
            lines,
            [
                "INFO status.check_failed kind=server_error status=502",
                "INFO status.check_failed kind=offline",
                "INFO status.check_failed kind=offline",
            ]
        );
    }

    #[tokio::test]
    async fn should_keep_the_last_good_status_when_a_check_fails() {
        let stopped = Arc::new(AtomicBool::new(false));
        let time = FakeTime::new(&stopped, 2, false);
        let source = FakeSource::new(vec![Ok(NORMAL.to_owned()), Ok("not json".to_owned())]);

        let last = run_to_end(&source, &time, stopped).await.unwrap();

        assert_eq!(last.status, parse(NORMAL).unwrap());
        assert_eq!(last.started, start_time());
    }

    #[tokio::test]
    async fn should_tell_the_ui_after_every_check_whether_it_worked_or_not() {
        let stopped = Arc::new(AtomicBool::new(false));
        let time = FakeTime::new(&stopped, 2, false);
        let source = FakeSource::new(vec![bad_gateway(), Ok(NORMAL.to_owned())]);
        let emits = Arc::new(Mutex::new(0));
        let counter = Arc::clone(&emits);
        let (_visible, visible_rx) = watch::channel(true);
        let (_screen, screen_rx) = watch::channel(false);

        run(
            Arc::clone(&source),
            stopped,
            Arc::new(Mutex::new(None)),
            Arc::new(Notify::new()),
            visible_rx,
            screen_rx,
            Arc::clone(&time),
            Arc::clone(&time),
            move || *counter.lock().unwrap() += 1,
        )
        .await;

        assert_eq!(*emits.lock().unwrap(), 2);
    }

    #[tokio::test]
    async fn should_tell_the_ui_when_the_last_good_check_turns_stale_between_checks() {
        let stopped = Arc::new(AtomicBool::new(false));
        let time = FakeTime::new(&stopped, usize::MAX, true);
        let source = FakeSource::new(vec![Ok(NORMAL.to_owned())]);
        let refresh = Arc::new(Notify::new());
        let slot = Arc::new(Mutex::new(None));
        let emits = Arc::new(Mutex::new(0));
        let counter = Arc::clone(&emits);
        let (_screen, screen_rx) = watch::channel(false);
        let (_visible, visible_rx) = watch::channel(true);
        let task = tokio::spawn(run(
            Arc::clone(&source),
            Arc::clone(&stopped),
            Arc::clone(&slot),
            Arc::clone(&refresh),
            visible_rx,
            screen_rx,
            Arc::clone(&time),
            Arc::clone(&time),
            move || *counter.lock().unwrap() += 1,
        ));
        settle().await;

        // A refresh fails at 10:30, so the next check is due at 15:30, after the good check turns stale.
        time.advance(10 * 60 + 30);
        refresh.notify_waiters();
        settle().await;
        assert_eq!((source.requests(), *emits.lock().unwrap()), (2, 2));

        time.release.notify_waiters();
        settle().await;
        assert_eq!((source.requests(), *emits.lock().unwrap()), (2, 3));
        assert_eq!(time.now(), start_time() + SignedDuration::from_mins(15));
        let reading = slot
            .lock()
            .unwrap()
            .as_ref()
            .map(|good: &GoodCheck| good.reading(time.now()));
        assert!(reading.unwrap().stale);

        stopped.store(true, Ordering::SeqCst);
        task.abort();
    }

    #[test]
    fn should_mark_a_good_check_stale_once_it_is_15_minutes_old() {
        let check = GoodCheck {
            status: parse(NORMAL).unwrap(),
            started: start_time(),
        };
        for (age_seconds, stale) in [(14 * 60 + 59, false), (15 * 60, true)] {
            let reading = check.reading(start_time() + SignedDuration::from_secs(age_seconds));
            assert_eq!(reading.stale, stale, "{age_seconds}s");
            assert_eq!(reading.checked_at, "2026-12-15T12:00:00Z");
        }
    }

    /// Answers like GitHub, but the loop is stopped (a sign-out) while the request is in flight.
    struct StoppedDuringCheck(Arc<AtomicBool>);

    impl StatusSource for StoppedDuringCheck {
        fn summary(&self) -> SummaryFuture<'_> {
            self.0.store(true, Ordering::SeqCst);
            Box::pin(std::future::ready(Ok(NORMAL.to_owned())))
        }
    }

    #[tokio::test]
    async fn should_neither_store_nor_announce_a_check_that_finishes_after_a_stop() {
        let stopped = Arc::new(AtomicBool::new(false));
        let time = FakeTime::new(&stopped, usize::MAX, false);
        let slot = Arc::new(Mutex::new(None));
        let emits = Arc::new(Mutex::new(0));
        let counter = Arc::clone(&emits);
        let (_visible, visible_rx) = watch::channel(true);
        let (_screen, screen_rx) = watch::channel(false);

        run(
            StoppedDuringCheck(Arc::clone(&stopped)),
            stopped,
            Arc::clone(&slot),
            Arc::new(Notify::new()),
            visible_rx,
            screen_rx,
            Arc::clone(&time),
            Arc::clone(&time),
            move || *counter.lock().unwrap() += 1,
        )
        .await;

        assert_eq!(*slot.lock().unwrap(), None);
        assert_eq!(*emits.lock().unwrap(), 0);
    }

    async fn settle() {
        for _ in 0..20 {
            tokio::task::yield_now().await;
        }
    }

    /// Starts the loop on a sleeper that never wakes, so only a refresh or a show starts a check.
    fn spawn_waiting(
        source: &Arc<FakeSource>,
        stopped: &Arc<AtomicBool>,
        time: &Arc<FakeTime>,
        refresh: &Arc<Notify>,
        visible: watch::Receiver<bool>,
        screen_locked: watch::Receiver<bool>,
    ) -> tokio::task::JoinHandle<()> {
        tokio::spawn(run(
            Arc::clone(source),
            Arc::clone(stopped),
            Arc::new(Mutex::new(None)),
            Arc::clone(refresh),
            visible,
            screen_locked,
            Arc::clone(time),
            Arc::clone(time),
            || {},
        ))
    }

    #[tokio::test]
    async fn should_ignore_a_refresh_within_a_minute_of_the_last_check_and_honor_a_later_one() {
        let stopped = Arc::new(AtomicBool::new(false));
        let time = FakeTime::new(&stopped, usize::MAX, true);
        let source = FakeSource::new(vec![Ok(NORMAL.to_owned()), Ok(NORMAL.to_owned())]);
        let refresh = Arc::new(Notify::new());
        let (_visible, visible_rx) = watch::channel(true);
        let (_screen, screen_rx) = watch::channel(false);
        let task = spawn_waiting(&source, &stopped, &time, &refresh, visible_rx, screen_rx);
        settle().await;
        assert_eq!(source.requests(), 1);

        time.advance(59);
        refresh.notify_waiters();
        settle().await;
        assert_eq!(source.requests(), 1);

        time.advance(2);
        refresh.notify_waiters();
        settle().await;
        assert_eq!(source.requests(), 2);

        stopped.store(true, Ordering::SeqCst);
        task.abort();
    }

    #[tokio::test]
    async fn should_hold_a_due_check_while_the_window_is_hidden_and_send_it_when_the_window_shows()
    {
        let stopped = Arc::new(AtomicBool::new(false));
        let time = FakeTime::new(&stopped, usize::MAX, true);
        let source = FakeSource::new(vec![Ok(NORMAL.to_owned()), Ok(NORMAL.to_owned())]);
        let refresh = Arc::new(Notify::new());
        let (visible, visible_rx) = watch::channel(true);
        let (_screen, screen_rx) = watch::channel(false);
        let task = spawn_waiting(&source, &stopped, &time, &refresh, visible_rx, screen_rx);
        settle().await;
        assert_eq!(source.requests(), 1);

        visible.send_replace(false);
        time.advance(61);
        refresh.notify_waiters();
        settle().await;
        assert_eq!(source.requests(), 1);

        visible.send_replace(true);
        settle().await;
        assert_eq!(source.requests(), 2);

        stopped.store(true, Ordering::SeqCst);
        task.abort();
    }

    #[tokio::test]
    async fn should_hold_a_due_check_until_the_screen_is_unlocked_and_the_window_visible() {
        let stopped = Arc::new(AtomicBool::new(false));
        let time = FakeTime::new(&stopped, usize::MAX, true);
        let source = FakeSource::new(vec![Ok(NORMAL.to_owned()), Ok(NORMAL.to_owned())]);
        let refresh = Arc::new(Notify::new());
        let (visible, visible_rx) = watch::channel(true);
        let (screen, screen_rx) = watch::channel(false);
        let task = spawn_waiting(&source, &stopped, &time, &refresh, visible_rx, screen_rx);
        settle().await;

        screen.send_replace(true);
        time.advance(61);
        refresh.notify_waiters();
        settle().await;
        assert_eq!(source.requests(), 1);

        // The window hides while the check waits for the unlock.
        visible.send_replace(false);
        screen.send_replace(false);
        settle().await;
        assert_eq!(source.requests(), 1);

        visible.send_replace(true);
        settle().await;
        assert_eq!(source.requests(), 2);

        stopped.store(true, Ordering::SeqCst);
        task.abort();
    }

    #[tokio::test]
    async fn should_not_check_when_the_window_shows_with_no_check_due() {
        let stopped = Arc::new(AtomicBool::new(false));
        let time = FakeTime::new(&stopped, usize::MAX, true);
        let source = FakeSource::new(vec![Ok(NORMAL.to_owned()), Ok(NORMAL.to_owned())]);
        let refresh = Arc::new(Notify::new());
        let (visible, visible_rx) = watch::channel(true);
        let (_screen, screen_rx) = watch::channel(false);
        let task = spawn_waiting(&source, &stopped, &time, &refresh, visible_rx, screen_rx);
        settle().await;

        visible.send_replace(false);
        settle().await;
        visible.send_replace(true);
        settle().await;
        assert_eq!(source.requests(), 1);

        stopped.store(true, Ordering::SeqCst);
        task.abort();
    }
}
