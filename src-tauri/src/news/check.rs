//! Keeps the stored news posts current: a check of each feed at session start and every four
//! hours, older feed pages to fill a gap, and a 30-day window for done posts. Each feed is checked
//! on its own rows. A check that comes due while the window is hidden or the screen is locked
//! waits until the window is visible and the screen is unlocked.
//! `check` and `run` take their page sources, clock, and sleeper as arguments, so tests drive
//! them with fakes.

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use jiff::{SignedDuration, Timestamp};
use tauri::async_runtime::JoinHandle;
use tokio::sync::{Notify, watch};

use super::fetch::{Feeds, FetchError, PageSource};
use super::parse::{ParseError, parse_feed};
use super::{FeedPost, Source};
use crate::actions::Clock;
use crate::app_update::wait_until_next_check;
use crate::db::news as store;
use crate::diagnostics::event::{FailureKind, NewsSource};
use crate::diagnostics::{DiagEvent, LastFailure};
use crate::dto::{NewsChangeSource, NewsCheck};
use crate::state::{ClosableDb, lock_db};
use crate::sync::poller::Sleeper;
use crate::timestamp::rfc3339_secs;

pub const NEWS_CHANGED_EVENT: &str = "news-changed";

/// How far back a check stores posts. A done post's row is deleted only once it is older than
/// this, so the feed can't list it again and bring it back.
const WINDOW_DAYS: i64 = 30;
const MAX_PAGES: u32 = 10;
const CHECK_INTERVAL: Duration = Duration::from_secs(4 * 60 * 60);
const RETRY_INTERVAL: Duration = Duration::from_secs(30 * 60);

#[derive(Debug, PartialEq, Eq)]
pub enum CheckOutcome {
    Checked,
    /// The loop was stopped or the database closed, so nothing was written.
    Stopped,
}

#[derive(Debug, thiserror::Error)]
pub enum CheckError {
    #[error(transparent)]
    Fetch(#[from] FetchError),
    #[error(transparent)]
    Parse(#[from] ParseError),
    #[error("could not read or write the posts: {0}")]
    Db(#[from] rusqlite::Error),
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
            CheckError::Db(_) => FailureKind::Database,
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

fn logged_source(source: Source) -> NewsSource {
    match source {
        Source::Changelog => NewsSource::Changelog,
        Source::Blog => NewsSource::Blog,
    }
}

/// What one page tells the paging rule.
struct PageFacts {
    all_unknown: bool,
    empty: bool,
    oldest: Option<Timestamp>,
}

/// Checks both feeds, each on its own. A failing feed doesn't keep the other from being stored.
/// Returns `Stopped` as soon as either check is stopped, and otherwise the first error, if any.
/// `failures` holds each feed's last failure, in the order of `Feeds::each`.
pub async fn check_feeds(
    feeds: &Feeds<impl PageSource>,
    db: &ClosableDb,
    stopped: &AtomicBool,
    now: Timestamp,
    failures: &mut [LastFailure; 2],
) -> Result<CheckOutcome, CheckError> {
    let mut first_error = None;
    for ((source, pages), last_failure) in feeds.each().into_iter().zip(failures) {
        match check(source, pages, db, stopped, now).await {
            Ok(CheckOutcome::Stopped) => return Ok(CheckOutcome::Stopped),
            Ok(CheckOutcome::Checked) => last_failure.succeeded(),
            Err(error) => {
                let kind = error.kind();
                last_failure.failed(
                    kind,
                    DiagEvent::NewsCheckFailed {
                        source: logged_source(source),
                        kind,
                        status: error.status(),
                    },
                );
                first_error.get_or_insert(error);
            }
        }
    }
    first_error.map_or(Ok(CheckOutcome::Checked), Err)
}

/// Fetches page 1 of one feed and, when the stored posts of that source have a gap, older pages.
/// Then stores the posts from the last 30 days and deletes the source's older done posts. A post
/// that isn't done stays at any age.
async fn check(
    feed: Source,
    source: &impl PageSource,
    db: &ClosableDb,
    stopped: &AtomicBool,
    now: Timestamp,
) -> Result<CheckOutcome, CheckError> {
    let cutoff = now - SignedDuration::from_hours(24 * WINDOW_DAYS);
    let mut posts = parse_feed(feed, &read_first_page(source).await?)?;
    let Some((was_empty, mut facts)) = ({
        let guard = lock_db(db);
        match guard.as_ref() {
            Some(conn) => Some((
                store::is_empty(conn, feed)?,
                page_facts(conn, feed, &posts)?,
            )),
            None => None,
        }
    }) else {
        return Ok(CheckOutcome::Stopped);
    };
    let mut last_page = 1;
    while !was_empty
        && facts.all_unknown
        && !facts.empty
        && facts.oldest.is_some_and(|oldest| oldest > cutoff)
        && last_page < MAX_PAGES
    {
        let Some(xml) = source.page(last_page + 1).await? else {
            break;
        };
        let page = parse_feed(feed, &xml)?;
        let Some(page_facts) = ({
            let guard = lock_db(db);
            guard.as_ref().map(|conn| page_facts(conn, feed, &page))
        }) else {
            return Ok(CheckOutcome::Stopped);
        };
        facts = page_facts?;
        last_page += 1;
        posts.extend(page);
    }
    posts.retain(|post| post.published_at >= cutoff);

    let mut guard = lock_db(db);
    let Some(conn) = guard.as_mut() else {
        return Ok(CheckOutcome::Stopped);
    };
    if stopped.load(Ordering::SeqCst) {
        return Ok(CheckOutcome::Stopped);
    }
    let tx = conn.transaction()?;
    store::upsert_posts(&tx, &posts)?;
    store::delete_done_older_than(&tx, feed, cutoff)?;
    tx.commit()?;
    Ok(CheckOutcome::Checked)
}

/// Unlike a later page, page 1 is never past the end of the feed.
async fn read_first_page(source: &impl PageSource) -> Result<String, FetchError> {
    Ok(source.page(1).await?.expect("page 1 always exists"))
}

fn page_facts(
    conn: &rusqlite::Connection,
    feed: Source,
    page: &[FeedPost],
) -> rusqlite::Result<PageFacts> {
    let guids: Vec<&str> = page.iter().map(|post| post.guid.as_str()).collect();
    let known: HashSet<String> = store::known_guids(conn, feed, &guids)?;
    Ok(PageFacts {
        all_unknown: known.is_empty(),
        empty: page.is_empty(),
        oldest: page.iter().map(|post| post.published_at).min(),
    })
}

/// Checks at once, then four hours after the start of each check, or 30 minutes after a check
/// where either feed failed. A wake-up from `refresh` ends the wait early, and the check it starts
/// emits `Refresh`. Ends when stopped.
#[allow(clippy::too_many_arguments)]
pub async fn run(
    feeds: Feeds<impl PageSource>,
    db: Arc<ClosableDb>,
    stopped: Arc<AtomicBool>,
    last_check: Arc<Mutex<Option<NewsCheck>>>,
    refresh: Arc<Notify>,
    mut visible: watch::Receiver<bool>,
    mut screen_locked: tokio::sync::watch::Receiver<bool>,
    clock: impl Clock,
    sleeper: impl Sleeper,
    emit: impl Fn(NewsChangeSource),
) {
    let mut source = NewsChangeSource::Schedule;
    let mut failures = <[LastFailure; 2]>::default();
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
        let result = check_feeds(&feeds, &db, &stopped, started, &mut failures).await;
        let interval = if result.is_ok() {
            CHECK_INTERVAL
        } else {
            RETRY_INTERVAL
        };
        if matches!(result, Ok(CheckOutcome::Stopped)) {
            return;
        }
        let next_at = started + interval;
        *last_check.lock().unwrap_or_else(PoisonError::into_inner) = Some(NewsCheck {
            at: rfc3339_secs(started),
            ok: result.is_ok(),
            next_at: rfc3339_secs(next_at),
        });
        // Every check changes the last check record, which the screen shows when it has no posts.
        emit(source);
        source = tokio::select! {
            () = wait_until_next_check(started, interval, &clock, &sleeper) => NewsChangeSource::Schedule,
            () = refresh.notified() => NewsChangeSource::Refresh,
        };
    }
}

pub struct NewsHandle {
    stopped: Arc<AtomicBool>,
    refresh: Arc<Notify>,
    task: JoinHandle<()>,
}

impl NewsHandle {
    #[expect(
        clippy::too_many_arguments,
        reason = "each argument is one shared piece the tests replace with a fake"
    )]
    pub fn start(
        feeds: Feeds<impl PageSource + 'static>,
        db: Arc<ClosableDb>,
        last_check: Arc<Mutex<Option<NewsCheck>>>,
        visible: watch::Receiver<bool>,
        screen_locked: tokio::sync::watch::Receiver<bool>,
        clock: impl Clock + 'static,
        sleeper: impl Sleeper + 'static,
        emit: impl Fn(NewsChangeSource) + Send + 'static,
    ) -> Self {
        let stopped = Arc::new(AtomicBool::new(false));
        let refresh = Arc::new(Notify::new());
        let task = tauri::async_runtime::spawn(run(
            feeds,
            db,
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

    /// Ends the wait for the next check, so one starts now. Does nothing during a check, so a
    /// double click fetches once.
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
    use std::sync::atomic::AtomicUsize;

    use jiff::fmt::rfc2822;
    use reqwest::StatusCode;

    use super::*;
    use crate::db::test_support::temp_db;
    use crate::diagnostics::test_log::lines_on_this_thread;
    use crate::dto::SanitizedHtml;
    use crate::news::fetch::PageFuture;
    use crate::sync::poller::SleepFuture;
    use tokio::sync::watch;

    fn now() -> Timestamp {
        "2026-12-15T12:00:00Z".parse::<Timestamp>().unwrap()
    }

    fn item(guid: &str, days_ago: i64) -> String {
        let date = rfc2822::DateTimePrinter::new()
            .timestamp_to_string(&(now() - SignedDuration::from_hours(24 * days_ago)))
            .unwrap();
        format!(
            "<item><title>{guid}</title><link>https://github.blog/changelog/{guid}</link>\
             <guid isPermaLink=\"false\">{guid}</guid><pubDate>{date}</pubDate>\
             <category>Security</category><description>&lt;p&gt;Body&lt;/p&gt;</description></item>"
        )
    }

    /// A feed page of `(guid, days ago)` posts.
    fn page(posts: &[(&str, i64)]) -> Result<Option<String>, FetchError> {
        let items: String = posts.iter().map(|(guid, days)| item(guid, *days)).collect();
        Ok(Some(format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?><rss version=\"2.0\"><channel>\
             <title>GitHub Changelog</title>{items}</channel></rss>"
        )))
    }

    /// Answers each page request from `answers` in order, then with "no such page".
    struct FakeSource {
        answers: Mutex<VecDeque<Result<Option<String>, FetchError>>>,
        requested: Mutex<Vec<u32>>,
        /// Set during the first request, as when the user signs out mid-check.
        stop_during_fetch: Option<Arc<AtomicBool>>,
    }

    impl FakeSource {
        fn new(answers: Vec<Result<Option<String>, FetchError>>) -> Self {
            Self {
                answers: Mutex::new(answers.into()),
                requested: Mutex::default(),
                stop_during_fetch: None,
            }
        }

        fn requested(&self) -> Vec<u32> {
            self.requested.lock().unwrap().clone()
        }
    }

    impl PageSource for FakeSource {
        fn page(&self, n: u32) -> PageFuture<'_> {
            self.requested.lock().unwrap().push(n);
            if let Some(flag) = &self.stop_during_fetch {
                flag.store(true, Ordering::SeqCst);
            }
            let answer = self.answers.lock().unwrap().pop_front().unwrap_or(Ok(None));
            Box::pin(std::future::ready(answer))
        }
    }

    impl PageSource for Arc<FakeSource> {
        fn page(&self, n: u32) -> PageFuture<'_> {
            self.as_ref().page(n)
        }
    }

    fn db_with(posts: &[(&str, i64)]) -> Arc<ClosableDb> {
        let posts: Vec<_> = posts
            .iter()
            .map(|(guid, days)| (Source::Changelog, *guid, *days))
            .collect();
        db_with_sources(&posts)
    }

    fn db_with_sources(posts: &[(Source, &str, i64)]) -> Arc<ClosableDb> {
        let (dir, mut conn) = temp_db();
        std::mem::forget(dir);
        let tx = conn.transaction().unwrap();
        let feed_posts: Vec<FeedPost> = posts
            .iter()
            .map(|(source, guid, days)| FeedPost {
                source: *source,
                guid: (*guid).to_owned(),
                title: (*guid).to_owned(),
                url: format!("https://github.blog/changelog/{guid}"),
                published_at: now() - SignedDuration::from_hours(24 * *days),
                kind: None,
                labels: Vec::new(),
                body_html: SanitizedHtml::default(),
            })
            .collect();
        store::upsert_posts(&tx, &feed_posts).unwrap();
        tx.commit().unwrap();
        Arc::new(Mutex::new(Some(conn)))
    }

    fn stored(db: &ClosableDb) -> Vec<String> {
        let guard = lock_db(db);
        let mut guids: Vec<String> = store::list(guard.as_ref().unwrap())
            .unwrap()
            .into_iter()
            .map(|post| post.guid)
            .collect();
        guids.sort();
        guids
    }

    async fn run_check(source: &FakeSource, db: &ClosableDb) -> CheckOutcome {
        check(
            Source::Changelog,
            source,
            db,
            &AtomicBool::new(false),
            now(),
        )
        .await
        .unwrap()
    }

    /// A blog feed with nothing new, for tests that only look at the changelog.
    fn quiet_blog(checks: usize) -> FakeSource {
        FakeSource::new((0..checks).map(|_| page(&[])).collect())
    }

    #[tokio::test]
    async fn should_read_one_page_when_the_table_is_empty() {
        let db = db_with(&[]);
        let source = FakeSource::new(vec![
            page(&[("a", 1), ("b", 2)]),
            page(&[("c", 3)]),
            page(&[("d", 4)]),
        ]);
        assert_eq!(run_check(&source, &db).await, CheckOutcome::Checked);
        assert_eq!(source.requested(), [1]);
        assert_eq!(stored(&db), ["a", "b"]);
    }

    #[tokio::test]
    async fn should_fill_a_gap_until_a_page_has_a_known_post() {
        let db = db_with(&[("known", 8)]);
        let source = FakeSource::new(vec![
            page(&[("a", 1)]),
            page(&[("b", 2)]),
            page(&[("c", 3)]),
            page(&[("d", 4), ("known", 8)]),
            page(&[("never", 9)]),
        ]);
        assert_eq!(run_check(&source, &db).await, CheckOutcome::Checked);
        assert_eq!(source.requested(), [1, 2, 3, 4]);
        assert_eq!(stored(&db), ["a", "b", "c", "d", "known"]);
    }

    #[tokio::test]
    async fn should_not_page_when_page_one_has_a_known_post() {
        let db = db_with(&[("known", 8)]);
        let source = FakeSource::new(vec![page(&[("a", 1), ("known", 8)]), page(&[("b", 9)])]);
        run_check(&source, &db).await;
        assert_eq!(source.requested(), [1]);
    }

    #[tokio::test]
    async fn should_stop_paging_at_the_page_older_than_thirty_days() {
        let db = db_with(&[("known", 8)]);
        let source = FakeSource::new(vec![
            page(&[("a", 1)]),
            page(&[("b", 20), ("old", 31)]),
            page(&[("never", 40)]),
        ]);
        run_check(&source, &db).await;
        assert_eq!(source.requested(), [1, 2]);
        assert_eq!(stored(&db), ["a", "b", "known"]);
    }

    #[tokio::test]
    async fn should_stop_paging_after_ten_pages() {
        let db = db_with(&[("known", 8)]);
        let answers = (1..=12)
            .map(|n| page(&[(format!("p{n}").as_str(), 1)]))
            .collect();
        let source = FakeSource::new(answers);
        run_check(&source, &db).await;
        assert_eq!(source.requested(), (1..=10).collect::<Vec<_>>());
        assert_eq!(stored(&db).len(), 11);
    }

    #[tokio::test]
    async fn should_keep_what_was_read_when_a_page_does_not_exist() {
        let db = db_with(&[("known", 8)]);
        let source = FakeSource::new(vec![page(&[("a", 1)]), page(&[("b", 2)])]);
        assert_eq!(run_check(&source, &db).await, CheckOutcome::Checked);
        assert_eq!(source.requested(), [1, 2, 3]);
        assert_eq!(stored(&db), ["a", "b", "known"]);
    }

    #[tokio::test]
    async fn should_not_store_old_posts_and_should_delete_only_done_ones_past_the_cutoff() {
        let db = db_with(&[("old-done", 29), ("old-unread", 29), ("stays", 5)]);
        store::mark_done(
            lock_db(&db).as_ref().unwrap(),
            &["old-done".to_owned(), "stays".to_owned()],
        )
        .unwrap();
        let in_two_days = now() + SignedDuration::from_hours(24 * 2);
        let source = FakeSource::new(vec![page(&[("fresh", 1), ("ancient", 40), ("stays", 5)])]);
        let outcome = check(
            Source::Changelog,
            &source,
            &db,
            &AtomicBool::new(false),
            in_two_days,
        )
        .await
        .unwrap();
        assert_eq!(outcome, CheckOutcome::Checked);
        assert_eq!(stored(&db), ["fresh", "old-unread"]);
        let known = store::known_guids(
            lock_db(&db).as_ref().unwrap(),
            Source::Changelog,
            &["old-done", "stays"],
        )
        .unwrap();
        assert_eq!(known, HashSet::from(["stays".to_owned()]));
    }

    #[tokio::test]
    async fn should_write_nothing_when_a_fetch_fails() {
        let db = db_with(&[("known", 8)]);
        let source = FakeSource::new(vec![
            page(&[("a", 1)]),
            Err(FetchError::Status(StatusCode::INTERNAL_SERVER_ERROR)),
        ]);
        let result = check(
            Source::Changelog,
            &source,
            &db,
            &AtomicBool::new(false),
            now(),
        )
        .await;
        assert!(matches!(result, Err(CheckError::Fetch(_))));
        assert_eq!(stored(&db), ["known"]);
    }

    #[tokio::test]
    async fn should_fail_when_the_page_is_not_a_feed() {
        let db = db_with(&[]);
        let source = FakeSource::new(vec![Ok(Some("<html>Bad gateway</html>".to_owned()))]);
        let result = check(
            Source::Changelog,
            &source,
            &db,
            &AtomicBool::new(false),
            now(),
        )
        .await;
        assert!(matches!(result, Err(CheckError::Parse(_))));
    }

    #[tokio::test]
    async fn should_write_nothing_when_stopped_during_the_fetch() {
        let db = db_with(&[]);
        let stopped = Arc::new(AtomicBool::new(false));
        let mut source = FakeSource::new(vec![page(&[("a", 1)])]);
        source.stop_during_fetch = Some(Arc::clone(&stopped));
        let outcome = check(Source::Changelog, &source, &db, &stopped, now())
            .await
            .unwrap();
        assert_eq!(outcome, CheckOutcome::Stopped);
        assert!(stored(&db).is_empty());
    }

    #[tokio::test]
    async fn should_write_nothing_when_the_database_is_closed() {
        let db: ClosableDb = Mutex::new(None);
        let source = FakeSource::new(vec![page(&[("a", 1)])]);
        assert_eq!(run_check(&source, &db).await, CheckOutcome::Stopped);
    }

    struct FakeTime {
        now: Mutex<Timestamp>,
        sleeps: Mutex<Vec<Duration>>,
        /// Stops the loop after this many sleeps, and records the slot at the first one.
        stop_after: usize,
        stopped: Arc<AtomicBool>,
        slot: Arc<Mutex<Option<NewsCheck>>>,
        first_slot: Mutex<Option<NewsCheck>>,
    }

    impl Clock for Arc<FakeTime> {
        fn now(&self) -> Timestamp {
            *self.now.lock().unwrap()
        }
    }

    impl Sleeper for Arc<FakeTime> {
        fn sleep(&self, duration: Duration) -> SleepFuture {
            let mut sleeps = self.sleeps.lock().unwrap();
            if sleeps.is_empty() {
                *self.first_slot.lock().unwrap() = self.slot.lock().unwrap().clone();
            }
            sleeps.push(duration);
            *self.now.lock().unwrap() += duration;
            if sleeps.len() >= self.stop_after {
                self.stopped.store(true, Ordering::SeqCst);
            }
            Box::pin(std::future::ready(()))
        }
    }

    #[tokio::test]
    async fn should_retry_in_thirty_minutes_after_a_failure_and_wait_four_hours_after_a_good_check()
    {
        let db = db_with(&[]);
        let stopped = Arc::new(AtomicBool::new(false));
        let slot = Arc::new(Mutex::new(None));
        let time = Arc::new(FakeTime {
            now: Mutex::new(now()),
            sleeps: Mutex::default(),
            // Two 15-minute steps, then sixteen.
            stop_after: 18,
            stopped: Arc::clone(&stopped),
            slot: Arc::clone(&slot),
            first_slot: Mutex::default(),
        });
        let source = Arc::new(FakeSource::new(vec![
            Err(FetchError::Status(StatusCode::BAD_GATEWAY)),
            page(&[("a", 1)]),
        ]));
        let changes = Arc::new(AtomicUsize::new(0));
        let counted = Arc::clone(&changes);
        run(
            Feeds {
                changelog: Arc::clone(&source),
                blog: Arc::new(quiet_blog(2)),
            },
            Arc::clone(&db),
            stopped,
            Arc::clone(&slot),
            Arc::new(Notify::new()),
            watch::Sender::new(true).subscribe(),
            watch::Sender::new(false).subscribe(),
            Arc::clone(&time),
            Arc::clone(&time),
            move |_| {
                counted.fetch_add(1, Ordering::SeqCst);
            },
        )
        .await;

        let first = time.first_slot.lock().unwrap().clone().unwrap();
        assert!(!first.ok);
        assert_eq!(first.at, "2026-12-15T12:00:00Z");
        assert_eq!(first.next_at, "2026-12-15T12:30:00Z");
        let last = slot.lock().unwrap().clone().unwrap();
        assert!(last.ok);
        assert_eq!(last.at, "2026-12-15T12:30:00Z");
        assert_eq!(last.next_at, "2026-12-15T16:30:00Z");
        assert_eq!(source.requested(), [1, 1]);
        assert_eq!(stored(&db), ["a"]);
        assert_eq!(changes.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn should_write_no_check_record_when_stopped() {
        let db = db_with(&[]);
        let stopped = Arc::new(AtomicBool::new(false));
        let slot = Arc::new(Mutex::new(None));
        let mut source = FakeSource::new(vec![page(&[("a", 1)])]);
        source.stop_during_fetch = Some(Arc::clone(&stopped));
        let time = Arc::new(FakeTime {
            now: Mutex::new(now()),
            sleeps: Mutex::default(),
            stop_after: 1,
            stopped: Arc::clone(&stopped),
            slot: Arc::clone(&slot),
            first_slot: Mutex::default(),
        });
        run(
            Feeds {
                changelog: Arc::new(source),
                blog: Arc::new(quiet_blog(1)),
            },
            Arc::clone(&db),
            stopped,
            Arc::clone(&slot),
            Arc::new(Notify::new()),
            watch::Sender::new(true).subscribe(),
            watch::Sender::new(false).subscribe(),
            Arc::clone(&time),
            Arc::clone(&time),
            |_| {},
        )
        .await;
        assert!(slot.lock().unwrap().is_none());
        assert!(stored(&db).is_empty());
    }

    /// Never wakes, and counts the waits it was asked for.
    struct NeverSleeper(Arc<AtomicUsize>);
    impl Sleeper for NeverSleeper {
        fn sleep(&self, _: Duration) -> SleepFuture {
            self.0.fetch_add(1, Ordering::SeqCst);
            Box::pin(std::future::pending())
        }
    }

    #[tokio::test]
    async fn should_hold_a_due_check_until_the_screen_unlocks() {
        let waits = Arc::new(AtomicUsize::new(0));
        let source = Arc::new(FakeSource::new(vec![page(&[("a", 1)])]));
        let screen = watch::Sender::new(true);
        let task = tokio::spawn(run(
            Feeds {
                changelog: Arc::clone(&source),
                blog: Arc::new(quiet_blog(1)),
            },
            db_with(&[]),
            Arc::new(AtomicBool::new(false)),
            Arc::new(Mutex::new(None)),
            Arc::new(Notify::new()),
            watch::Sender::new(true).subscribe(),
            screen.subscribe(),
            FakeClock,
            NeverSleeper(Arc::clone(&waits)),
            |_| {},
        ));
        for _ in 0..20 {
            tokio::task::yield_now().await;
        }
        assert!(source.requested().is_empty());

        screen.send_replace(false);
        while waits.load(Ordering::SeqCst) == 0 {
            tokio::task::yield_now().await;
        }
        assert_eq!(source.requested(), [1]);
        task.abort();
    }

    #[tokio::test]
    async fn should_hold_a_due_check_until_the_screen_is_unlocked_and_the_window_visible() {
        let waits = Arc::new(AtomicUsize::new(0));
        let source = Arc::new(FakeSource::new(vec![page(&[("a", 1)])]));
        let visible = watch::Sender::new(true);
        let screen = watch::Sender::new(true);
        let task = tokio::spawn(run(
            Feeds {
                changelog: Arc::clone(&source),
                blog: Arc::new(quiet_blog(1)),
            },
            db_with(&[]),
            Arc::new(AtomicBool::new(false)),
            Arc::new(Mutex::new(None)),
            Arc::new(Notify::new()),
            visible.subscribe(),
            screen.subscribe(),
            FakeClock,
            NeverSleeper(Arc::clone(&waits)),
            |_| {},
        ));
        for _ in 0..20 {
            tokio::task::yield_now().await;
        }
        assert!(source.requested().is_empty());

        // The window hides while the check waits for the unlock.
        visible.send_replace(false);
        screen.send_replace(false);
        for _ in 0..20 {
            tokio::task::yield_now().await;
        }
        assert!(source.requested().is_empty());

        visible.send_replace(true);
        while waits.load(Ordering::SeqCst) == 0 {
            tokio::task::yield_now().await;
        }
        assert_eq!(source.requested(), [1]);
        task.abort();
    }

    #[tokio::test]
    async fn should_check_again_at_once_and_tag_it_refresh_when_woken_during_the_wait() {
        let waits = Arc::new(AtomicUsize::new(0));
        let db = db_with(&[]);
        let stopped = Arc::new(AtomicBool::new(false));
        let source = Arc::new(FakeSource::new(vec![page(&[("a", 1)]), page(&[("b", 1)])]));
        let refresh = Arc::new(Notify::new());
        let emitted = Arc::new(Mutex::new(Vec::new()));
        let sources = Arc::clone(&emitted);
        let screen = watch::Sender::new(false);
        let task = tokio::spawn(run(
            Feeds {
                changelog: Arc::clone(&source),
                blog: Arc::new(quiet_blog(2)),
            },
            Arc::clone(&db),
            Arc::clone(&stopped),
            Arc::new(Mutex::new(None)),
            Arc::clone(&refresh),
            watch::Sender::new(true).subscribe(),
            screen.subscribe(),
            FakeClock,
            NeverSleeper(Arc::clone(&waits)),
            move |source| sources.lock().unwrap().push(source),
        ));
        while waits.load(Ordering::SeqCst) == 0 {
            tokio::task::yield_now().await;
        }
        refresh.notify_waiters();
        while emitted.lock().unwrap().len() < 2 {
            tokio::task::yield_now().await;
        }
        stopped.store(true, Ordering::SeqCst);
        task.abort();
        assert_eq!(stored(&db), ["a", "b"]);
        assert_eq!(
            *emitted.lock().unwrap(),
            [NewsChangeSource::Schedule, NewsChangeSource::Refresh]
        );
    }

    async fn check_blog(
        db: &ClosableDb,
        source: &FakeSource,
        at: Timestamp,
    ) -> Result<CheckOutcome, CheckError> {
        check(Source::Blog, source, db, &AtomicBool::new(false), at).await
    }

    fn known(db: &ClosableDb, source: Source, guid: &str) -> bool {
        !store::known_guids(lock_db(db).as_ref().unwrap(), source, &[guid])
            .unwrap()
            .is_empty()
    }

    #[tokio::test]
    async fn should_store_only_page_one_of_the_blog_when_only_changelog_posts_are_stored() {
        let db = db_with(&[("changelog-post", 8)]);
        let source = FakeSource::new(vec![page(&[("b1", 1)]), page(&[("b2", 2)])]);
        check_blog(&db, &source, now()).await.unwrap();
        assert_eq!(source.requested(), [1]);
        assert_eq!(stored(&db), ["b1", "changelog-post"]);
    }

    #[tokio::test]
    async fn should_not_let_a_changelog_post_stop_the_blog_from_paging() {
        let db = db_with_sources(&[(Source::Blog, "blog-known", 8), (Source::Changelog, "x", 3)]);
        let source = FakeSource::new(vec![
            page(&[("x", 1)]),
            page(&[("y", 2), ("blog-known", 8)]),
            page(&[("never", 9)]),
        ]);
        check_blog(&db, &source, now()).await.unwrap();
        assert_eq!(source.requested(), [1, 2]);
    }

    #[tokio::test]
    async fn should_delete_done_posts_only_from_the_source_being_checked() {
        let db = db_with_sources(&[
            (Source::Changelog, "changelog-done", 29),
            (Source::Blog, "blog-done", 29),
        ]);
        store::mark_done(
            lock_db(&db).as_ref().unwrap(),
            &["changelog-done".to_owned(), "blog-done".to_owned()],
        )
        .unwrap();
        let in_two_days = now() + SignedDuration::from_hours(24 * 2);
        let source = FakeSource::new(vec![page(&[])]);
        check_blog(&db, &source, in_two_days).await.unwrap();
        assert!(known(&db, Source::Changelog, "changelog-done"));
        assert!(!known(&db, Source::Blog, "blog-done"));
    }

    #[tokio::test]
    async fn should_store_the_blog_when_the_changelog_fails() {
        let db = db_with(&[]);
        let stopped = Arc::new(AtomicBool::new(false));
        let slot = Arc::new(Mutex::new(None));
        let time = Arc::new(FakeTime {
            now: Mutex::new(now()),
            sleeps: Mutex::default(),
            stop_after: 1,
            stopped: Arc::clone(&stopped),
            slot: Arc::clone(&slot),
            first_slot: Mutex::default(),
        });
        run(
            Feeds {
                changelog: Arc::new(FakeSource::new(vec![Err(FetchError::Status(
                    StatusCode::BAD_GATEWAY,
                ))])),
                blog: Arc::new(FakeSource::new(vec![page(&[("b", 1)])])),
            },
            Arc::clone(&db),
            stopped,
            Arc::clone(&slot),
            Arc::new(Notify::new()),
            watch::Sender::new(true).subscribe(),
            watch::Sender::new(false).subscribe(),
            Arc::clone(&time),
            Arc::clone(&time),
            |_| {},
        )
        .await;
        assert_eq!(stored(&db), ["b"]);
        let last = slot.lock().unwrap().clone().unwrap();
        assert!(!last.ok);
        assert_eq!(last.next_at, "2026-12-15T12:30:00Z");
    }

    #[tokio::test]
    async fn should_store_the_changelog_when_the_blog_fails() {
        let db = db_with(&[]);
        let feeds = Feeds {
            changelog: FakeSource::new(vec![page(&[("a", 1)])]),
            blog: FakeSource::new(vec![Err(FetchError::Status(StatusCode::BAD_GATEWAY))]),
        };
        let result = check_feeds(
            &feeds,
            &db,
            &AtomicBool::new(false),
            now(),
            &mut Default::default(),
        )
        .await;
        assert!(matches!(result, Err(CheckError::Fetch(_))));
        assert_eq!(stored(&db), ["a"]);
    }

    #[test]
    fn should_log_a_feed_failure_only_when_its_kind_changes() {
        let status = |code: StatusCode| Err(FetchError::Status(code));
        let bad_gateway = || status(StatusCode::BAD_GATEWAY);
        let offline = || Err(FetchError::Network("connect"));
        let changelog = vec![
            bad_gateway(),
            status(StatusCode::SERVICE_UNAVAILABLE),
            bad_gateway(),
            offline(),
            page(&[]),
            offline(),
        ];
        let blog = vec![
            bad_gateway(),
            page(&[]),
            bad_gateway(),
            bad_gateway(),
            bad_gateway(),
            bad_gateway(),
        ];
        // One thread runs the whole case, so the capture holds only its own lines.
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        // Opening the database logs a line of its own, so it happens before the capture.
        let db = db_with(&[]);
        let lines = lines_on_this_thread(|| {
            runtime.block_on(async {
                let stopped = Arc::new(AtomicBool::new(false));
                let slot = Arc::new(Mutex::new(None));
                let time = Arc::new(FakeTime {
                    now: Mutex::new(now()),
                    sleeps: Mutex::default(),
                    // Six failed checks, two 15-minute steps after each.
                    stop_after: 12,
                    stopped: Arc::clone(&stopped),
                    slot: Arc::clone(&slot),
                    first_slot: Mutex::default(),
                });
                run(
                    Feeds {
                        changelog: Arc::new(FakeSource::new(changelog)),
                        blog: Arc::new(FakeSource::new(blog)),
                    },
                    db,
                    stopped,
                    slot,
                    Arc::new(Notify::new()),
                    watch::Sender::new(true).subscribe(),
                    watch::Sender::new(false).subscribe(),
                    Arc::clone(&time),
                    time,
                    |_| {},
                )
                .await;
            });
        });
        assert_eq!(
            lines,
            [
                "INFO news.check_failed source=changelog kind=server_error status=502",
                "INFO news.check_failed source=blog kind=server_error status=502",
                "INFO news.check_failed source=blog kind=server_error status=502",
                "INFO news.check_failed source=changelog kind=offline",
                "INFO news.check_failed source=changelog kind=offline",
            ]
        );
    }

    struct FakeClock;

    impl Clock for FakeClock {
        fn now(&self) -> Timestamp {
            now()
        }
    }
}
