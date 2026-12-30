use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};

use jiff::Timestamp;
use rusqlite::{Connection, params};
use secrecy::SecretString;
use tokio::time::Instant;

use super::apply::SyncContext;
use super::auto_done::{self, AfterStateCheck};
use crate::classify::{self, ActivityFacts};
use crate::db::attention_events::{self, NewAttentionEvent};
use crate::db::threads::{self, ANCHOR_SQL, CheckWrite, CheckedActivity, CheckedState};
use crate::db::update_events::{self, NewUpdateEvent};
use crate::diagnostics::event::{CheckKind, CheckStop, FailureKind};
use crate::diagnostics::{DiagEvent, record};
use crate::dto::{AttentionCategory, SubjectType, UpdateKind};
use crate::github::GitHubClient;
use crate::github::graphql::{
    ActivityItem, ActivityKind, ActivityRead, StateFacts, find_discussion_number,
};
use crate::github::limits::RequestError;
use crate::state::{ClosableDb, lock_db};

/// Version of what an activity check writes. Bump it in any change that alters what a check
/// writes (classification, anchors, fragments, state fields): at the next launch the active
/// account's live threads are checked again. Stored update events, head commits, CI links, and
/// conversations stay. A change to how stored events are classified, or to the CI matching rules,
/// clears what it needs in its own migration.
pub const CHECK_VERSION: u32 = 14;
/// Threads one round of a run takes from the queue.
pub const ROUND_LIMIT: usize = 100;
pub const MIN_BUDGET: i64 = 200;
/// The most GraphQL points one run spends: a quarter of GitHub's secondary limit of 2,000 points a
/// minute, which leaves room for the other requests of the same minute.
pub const RUN_POINT_CEILING: i64 = 500;
/// Threads per `ActivityBatch` request.
pub const QUERY_CHUNK: usize = 10;
/// Threads per `StateBatch` request.
pub const STATE_CHUNK: usize = 100;

const CHECKABLE: [SubjectType; 3] = [
    SubjectType::Issue,
    SubjectType::PullRequest,
    SubjectType::Discussion,
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThreadRef {
    pub id: String,
    pub repo_owner: String,
    pub repo_name: String,
    pub subject_type: SubjectType,
    pub subject_title: String,
    pub subject_number: Option<i64>,
    pub updated_at: String,
    /// See `threads::attention_anchor`.
    pub anchor: Option<String>,
}

impl ThreadRef {
    /// Whether the thread can hold an attention event the store has not seen: it was never read, or
    /// GitHub updated it after its anchor. Any other thread has no event after its anchor, so a
    /// state check reads all there is to keep.
    fn needs_events(&self) -> bool {
        classify::attention::needs_events(&self.updated_at, self.anchor.as_deref())
    }
}

/// Live threads still waiting for the first check or lookup that lets them show: checkable ones
/// without an activity check, and CI threads without a pull request lookup.
pub fn held_count(conn: &Connection) -> rusqlite::Result<u32> {
    let unlinked: u32 = conn.query_row(
        "SELECT COUNT(*) FROM thread
         WHERE is_done = 0 AND subject_type = ?1 AND ci_pr_checked_for IS NULL",
        params![SubjectType::CheckSuite.as_str()],
        |row| row.get(0),
    )?;
    Ok(held_check_count(conn)? + unlinked)
}

/// Live checkable threads still waiting for their first activity check.
pub fn held_check_count(conn: &Connection) -> rusqlite::Result<u32> {
    conn.query_row(
        "SELECT COUNT(*) FROM thread
         WHERE is_done = 0 AND activity_at IS NULL AND subject_type IN (?1, ?2, ?3)",
        params![
            CHECKABLE[0].as_str(),
            CHECKABLE[1].as_str(),
            CHECKABLE[2].as_str(),
        ],
        |row| row.get(0),
    )
}

/// How many threads `next_batch` would return with no limit.
pub fn queued_count(conn: &Connection) -> rusqlite::Result<u32> {
    conn.query_row(
        "SELECT COUNT(*) FROM thread
         WHERE (is_done = 0 OR revive_pending = 1)
           AND subject_type IN (?1, ?2, ?3)
           AND checked_for IS NOT updated_at",
        params![
            CHECKABLE[0].as_str(),
            CHECKABLE[1].as_str(),
            CHECKABLE[2].as_str(),
        ],
        |row| row.get(0),
    )
}

/// Threads on a checkable type that were not checked at their current `updated_at`, newest first: the
/// live ones, and Done ones waiting for the check to decide whether they come back.
pub fn next_batch(conn: &Connection, limit: usize) -> rusqlite::Result<Vec<ThreadRef>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT id, repo_owner, repo_name, subject_type, subject_title, subject_number, updated_at,
                {ANCHOR_SQL}
         FROM thread t
         WHERE (is_done = 0 OR revive_pending = 1)
           AND subject_type IN (?1, ?2, ?3)
           AND checked_for IS NOT updated_at
         ORDER BY updated_at DESC, id
         LIMIT ?4"
    ))?;
    stmt.query_map(
        params![
            CHECKABLE[0].as_str(),
            CHECKABLE[1].as_str(),
            CHECKABLE[2].as_str(),
            i64::try_from(limit).unwrap_or(i64::MAX),
        ],
        |row| {
            let subject_type: String = row.get(3)?;
            Ok(ThreadRef {
                id: row.get(0)?,
                repo_owner: row.get(1)?,
                repo_name: row.get(2)?,
                subject_type: SubjectType::from_api(&subject_type),
                subject_title: row.get(4)?,
                subject_number: row.get(5)?,
                updated_at: row.get(6)?,
                anchor: row.get(7)?,
            })
        },
    )?
    .collect()
}

#[derive(Debug)]
pub enum CheckError {
    Request(RequestError),
    Store(rusqlite::Error),
    Stopped,
}

/// Records why a run ended, unless it ended because the app is stopping.
pub(super) fn record_run_failure(check: CheckKind, error: Option<&CheckError>) {
    let kind = match error {
        Some(CheckError::Request(error)) => error.kind(),
        Some(CheckError::Store(_)) => FailureKind::Database,
        Some(CheckError::Stopped) | None => return,
    };
    record(DiagEvent::CheckFailed { check, kind });
}

/// What a run did to threads whose outcome the log explains. The counts are per thread. A thread that
/// failed open also counts as revived when it was Done and waiting.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct CheckTally {
    /// Full checks that found only housekeeping, so the thread stayed quiet.
    pub quiet: u32,
    /// Done threads a check brought back.
    pub revived: u32,
    /// Done threads a check left Done.
    pub stayed_done: u32,
    /// Checks counted as a real update because the timeline window starts after the anchor.
    pub window_cut: u32,
    /// Checks counted as a real update because the thread could not be read: an error tied to the
    /// thread, the give-up after repeated failures, or a skipped thread.
    pub unreadable: u32,
}

impl CheckTally {
    fn is_empty(self) -> bool {
        self == Self::default()
    }

    fn add(&mut self, other: Self) {
        self.quiet += other.quiet;
        self.revived += other.revived;
        self.stayed_done += other.stayed_done;
        self.window_cut += other.window_cut;
        self.unreadable += other.unreadable;
    }

    fn waiting(&mut self, write: CheckWrite) {
        if write.revived {
            self.revived += 1;
        } else if write.waiting {
            self.stayed_done += 1;
        }
    }

    fn full(write: CheckWrite, real_update: bool, window_cut: bool) -> Self {
        let mut tally = Self::default();
        tally.waiting(write);
        if !real_update && !write.waiting {
            tally.quiet += 1;
        }
        if window_cut {
            tally.window_cut += 1;
        }
        tally
    }

    fn state(write: CheckWrite) -> Self {
        let mut tally = Self::default();
        tally.waiting(write);
        tally
    }

    fn unreadable(write: CheckWrite) -> Self {
        let mut tally = Self::state(write);
        tally.unreadable += 1;
        tally
    }
}

#[derive(Debug, Default)]
pub struct CheckRun {
    /// Whether any check stored a new attention event or changed a thread's authorship or state. Set
    /// even when the run ended in an error.
    pub changed: bool,
    pub error: Option<CheckError>,
    /// Why an activity run ended before the queue was empty. `None` when it emptied the queue or
    /// failed, and always for the other checks, which share this type.
    pub stop: Option<CheckStop>,
    /// What the run did to quiet, Done, and failed-open threads.
    pub tally: CheckTally,
}

/// Errors tied to one thread. The thread is marked checked so it is not retried every tick.
pub(super) fn is_thread_scoped(error: &RequestError) -> bool {
    match error {
        RequestError::NotFound | RequestError::Forbidden(_) | RequestError::GraphQl { .. } => true,
        RequestError::Http { status, .. } => *status == 200,
        _ => false,
    }
}

/// A request that failed as a whole on GitHub's side: a server error, or an untyped GraphQL error,
/// which is how GitHub reports a query that timed out. The failure says nothing about any one
/// thread, so the request is sent again in smaller pieces.
pub(super) fn splits_request(error: &RequestError) -> bool {
    match error {
        RequestError::Http { status, .. } => *status >= 500,
        RequestError::GraphQl { .. } => true,
        _ => false,
    }
}

/// The size of the pieces a failed request of `len` threads is sent in again: 100 goes to 10, 10 to
/// 5, and 5 to 1. A failing run sends at most four requests before a single thread fails and the
/// run ends.
pub(super) fn split_size(len: usize) -> usize {
    if len > QUERY_CHUNK {
        QUERY_CHUNK
    } else if len > 5 {
        len.div_ceil(2)
    } else {
        1
    }
}

/// Failures of a thread's request on its own after which the thread is marked checked, like a
/// failure tied to the thread.
pub(super) const MAX_SINGLE_FAILURES: u32 = 3;

/// Failures of requests about one thread alone, by thread and the `updated_at` it was asked about
/// at. The poller keeps one for the activity checks and one for the CI lookups, both per sync
/// session, so a restart or an account switch tries the thread again.
#[derive(Debug, Default)]
pub struct CheckFailures(BTreeMap<(String, String), u32>);

impl CheckFailures {
    /// Counts one more failure of the thread's own request and returns the total.
    pub(super) fn record(&mut self, id: &str, updated_at: &str) -> u32 {
        let key = (id.to_owned(), updated_at.to_owned());
        let total = self.0.get(&key).copied().unwrap_or(0) + 1;
        if total >= MAX_SINGLE_FAILURES {
            self.0.remove(&key);
        } else {
            self.0.insert(key, total);
        }
        total
    }

    pub(super) fn forget(&mut self, id: &str, updated_at: &str) {
        self.0.remove(&(id.to_owned(), updated_at.to_owned()));
    }
}

pub(super) fn with_db<T>(
    db: &ClosableDb,
    stopped: &AtomicBool,
    f: impl FnOnce(&mut Connection) -> rusqlite::Result<T>,
) -> Result<T, CheckError> {
    let mut guard = lock_db(db);
    if stopped.load(Ordering::SeqCst) {
        return Err(CheckError::Stopped);
    }
    let conn = guard.as_mut().ok_or(CheckError::Stopped)?;
    f(conn).map_err(CheckError::Store)
}

enum Resolved {
    Number(i64),
    Skip,
}

async fn resolve_number(
    client: &GitHubClient,
    token: &SecretString,
    db: &ClosableDb,
    stopped: &AtomicBool,
    thread: &ThreadRef,
) -> Result<Resolved, RequestError> {
    if let Some(number) = thread.subject_number {
        return Ok(Resolved::Number(number));
    }
    if thread.subject_type != SubjectType::Discussion {
        return Ok(Resolved::Skip);
    }
    let found = find_discussion_number(
        client,
        token,
        &thread.repo_owner,
        &thread.repo_name,
        &thread.subject_title,
        &thread.updated_at,
    )
    .await?;
    let Some(number) = found else {
        return Ok(Resolved::Skip);
    };
    // A store failure here only loses the cache; the check below still runs.
    let _ = with_db(db, stopped, |conn| {
        threads::set_subject_number(conn, &thread.id, number)
    });
    Ok(Resolved::Number(number))
}

/// The push a check found: the pull request's head commit changed since the last check, and the user
/// did not author the new one. An unknown previous head yields none. The commit date dates the push
/// unless it is not after `anchor`, because a commit made before the user read can be pushed after;
/// then the thread's `updated_at` dates it.
fn found_push(
    ctx: &SyncContext,
    thread: &ThreadRef,
    facts: &ActivityFacts,
    stored_head: Option<&str>,
    anchor: Option<&str>,
) -> Option<NewUpdateEvent> {
    let head = facts.head_oid.as_deref()?;
    let stored_head = stored_head?;
    if stored_head == head {
        return None;
    }
    let commit = facts.head_commit.as_ref();
    if commit.is_some_and(|commit| ctx.mentions.is_me(commit.author_login.as_deref())) {
        return None;
    }
    let created_at = commit
        .map(|commit| commit.committed_at.as_str())
        .filter(|at| anchor.is_none_or(|anchor| classify::attention::is_after(at, anchor)))
        .unwrap_or(&thread.updated_at);
    Some(NewUpdateEvent {
        event_id: format!("push:{head}"),
        kind: UpdateKind::Pushed,
        created_at: created_at.to_owned(),
        before_oid: Some(stored_head.to_owned()),
    })
}

/// Stores the attention and update events by others that the facts hold after the thread's attention anchor, and the
/// thread's fields. The caller runs it inside a transaction so a read or unread action cannot move the
/// anchor in between. A stored event keeps its `read` and `cleared`, and stays when it leaves the
/// check's window. A real update not stored before, or a window that may have cut one off, moves the
/// thread's `activity_at` and brings back a Done thread waiting for this check.
fn store_facts(
    conn: &Connection,
    ctx: &SyncContext,
    thread: &ThreadRef,
    facts: &ActivityFacts,
) -> rusqlite::Result<Stored> {
    let baseline = threads::check_baseline(conn, &thread.id)?;
    let anchor = baseline.anchor;
    let new_events = classify::keep_new(&facts.events, &ctx.mentions, anchor.as_deref());
    let mut updates: Vec<NewUpdateEvent> = new_events
        .iter()
        .filter_map(|event| {
            Some(NewUpdateEvent {
                event_id: event.id().to_owned(),
                kind: classify::update_kind(event, &ctx.mentions)?,
                created_at: event.created_at().to_owned(),
                before_oid: None,
            })
        })
        .collect();
    let push = found_push(
        ctx,
        thread,
        facts,
        baseline.head_oid.as_deref(),
        anchor.as_deref(),
    );
    let pushed = push.is_some();
    updates.extend(push);
    // A recheck finds the events since the anchor again; only one the store did not have is new.
    let inserted = update_events::insert_new(conn, &thread.id, &updates)?;
    // Checks of an older `CHECK_VERSION` may have stored the user's own events.
    let own: Vec<&str> = facts
        .events
        .iter()
        .filter(|event| classify::is_own(event, &ctx.mentions))
        .map(|event| event.id())
        .collect();
    let removed = update_events::remove(conn, &thread.id, &own)?;
    let window_cut = anchor.as_deref().is_some_and(|anchor| {
        facts
            .window_start
            .as_deref()
            .is_some_and(|start| classify::attention::is_after(start, anchor))
    });
    let real_update = inserted > 0 || pushed || window_cut;
    let events: Vec<NewAttentionEvent> = new_events
        .into_iter()
        .filter_map(|event| {
            let category = classify::categorize(event, &ctx.mentions)?;
            Some(NewAttentionEvent {
                event_id: event.id().to_owned(),
                category,
                created_at: event.created_at().to_owned(),
                fragment: event.url().and_then(crate::links::event_fragment),
                teams: classify::teams_named(event, category, &ctx.mentions),
            })
        })
        .collect();
    let inserted = attention_events::insert_new(conn, &thread.id, &events)?;
    let activity = CheckedActivity {
        state: CheckedState {
            is_author: facts.is_author,
            bot: facts.bot.clone(),
            author: facts.author.clone(),
            can_write_base: facts.can_write_base,
            subject_state: facts.state,
            is_draft: facts.is_draft,
            close_reason: facts.close_reason,
            head_branch_exists: facts.head_branch_exists,
            head_branch_deletable: facts.head_branch_deletable,
            head_oid: facts.head_oid.clone(),
            labels: facts.labels.clone(),
        },
        opened_at: facts.opened_at().to_owned(),
        has_person_reply: facts.has_person_reply(),
        latest_comment_body: facts.latest_comment_body.clone(),
        first_new_fragment: classify::first_new_fragment(
            &facts.events,
            &ctx.mentions,
            anchor.as_deref(),
            facts.window_start.as_deref(),
        ),
        first_new_anchor: anchor,
        real_update,
    };
    let write = threads::store_activity(conn, &thread.id, &activity, &thread.updated_at)?;
    Ok(Stored {
        changed: inserted > 0 || removed > 0 || write.changed,
        tally: CheckTally::full(write, real_update, window_cut),
    })
}

/// What `store_facts` did with a thread.
struct Stored {
    /// Whether anything the inbox shows changed.
    changed: bool,
    tally: CheckTally,
}

/// Stores the authorship and state a state check found, and leaves the thread's attention events and
/// latest comment as they are.
fn store_state(
    conn: &Connection,
    thread: &ThreadRef,
    facts: &StateFacts,
) -> rusqlite::Result<CheckWrite> {
    let state = CheckedState {
        is_author: facts.is_author,
        bot: facts.bot.clone(),
        author: facts.author.clone(),
        can_write_base: facts.can_write_base,
        subject_state: facts.state,
        is_draft: facts.is_draft,
        close_reason: facts.close_reason,
        head_branch_exists: facts.head_branch_exists,
        head_branch_deletable: facts.head_branch_deletable,
        head_oid: facts.head_oid.clone(),
        labels: facts.labels.clone(),
    };
    threads::store_state(conn, &thread.id, &state, &thread.updated_at)
}

/// What the thread asks of the user, read or not, leaving out what the user cleared.
fn asked_of_user(
    conn: &Connection,
    ctx: &SyncContext,
    thread: &ThreadRef,
    facts: &ActivityFacts,
) -> rusqlite::Result<auto_done::Asked> {
    let cleared = attention_events::cleared_ids(conn, &thread.id)?;
    let mut asked = auto_done::Asked::default();
    for event in &facts.events {
        if cleared.contains(event.id()) {
            continue;
        }
        match classify::categorize(event, &ctx.mentions) {
            Some(AttentionCategory::Mention) => asked.mention = true,
            Some(AttentionCategory::ReviewRequested | AttentionCategory::Assign) => {
                asked.personal_request = true;
            }
            _ => {}
        }
    }
    Ok(asked)
}

fn mark_checked(
    db: &ClosableDb,
    stopped: &AtomicBool,
    thread: &ThreadRef,
) -> Result<CheckWrite, CheckError> {
    with_db(db, stopped, |conn| {
        threads::mark_checked(conn, &thread.id, &thread.updated_at)
    })
}

fn activity_item(thread: &ThreadRef, number: i64) -> ActivityItem<'_> {
    ActivityItem {
        owner: &thread.repo_owner,
        name: &thread.repo_name,
        number,
        kind: if thread.subject_type == SubjectType::Discussion {
            ActivityKind::Discussion
        } else {
            ActivityKind::IssueOrPullRequest
        },
    }
}

/// The full-check reads of `piece`, whose items are `items` in the same order. A check for the
/// rules reads events from before the anchor too, because a mention the user read still counts.
fn activity_reads<'a>(
    check: Check,
    piece: &'a [(ThreadRef, i64)],
    items: &[ActivityItem<'a>],
) -> Vec<ActivityRead<'a>> {
    piece
        .iter()
        .zip(items)
        .map(|((thread, _), item)| ActivityRead {
            item: *item,
            anchor: match check {
                Check::Rules => None,
                Check::Full | Check::State => thread.anchor.as_deref(),
            },
        })
        .collect()
}

/// Which request reads a thread.
#[derive(Clone, Copy)]
enum Check {
    /// `ActivityBatch`: authorship, state, and the latest timeline events.
    Full,
    /// `StateBatch`: authorship and state.
    State,
    /// `ActivityBatch` for an open thread a state check just read and an Auto-done rule may cover.
    Rules,
}

impl Check {
    fn chunk_size(self) -> usize {
        match self {
            Self::Full | Self::Rules => QUERY_CHUNK,
            Self::State => STATE_CHUNK,
        }
    }
}

enum Found {
    Full(ActivityFacts),
    State(StateFacts),
}

/// The state of one run: what it has sent and spent, and what it changed.
struct Drain<'a> {
    client: &'a GitHubClient,
    token: &'a SecretString,
    db: &'a ClosableDb,
    stopped: &'a AtomicBool,
    ctx: &'a SyncContext,
    failures: &'a mut CheckFailures,
    deadline: Instant,
    sent_any: bool,
    /// Open threads the round's state checks found that an Auto-done rule may cover.
    for_rules: Vec<(ThreadRef, i64)>,
    /// `graphql_remaining()` after the run's first response.
    first_remaining: Option<i64>,
    changed: bool,
    tally: CheckTally,
    stop: Option<CheckStop>,
}

impl Drain<'_> {
    /// Called after every request, whatever its result.
    fn record_request(&mut self) {
        self.sent_any = true;
        if self.first_remaining.is_none() {
            self.first_remaining = self.client.graphql_remaining();
        }
    }

    /// Whether the run ends before its next request, and records why: the budget is low, the run
    /// has spent its points, or the deadline has passed. The deadline waits for the first request so
    /// every run makes progress. `Err` when the app is stopping.
    fn must_end(&mut self) -> Result<bool, CheckError> {
        if self.stopped.load(Ordering::SeqCst) {
            return Err(CheckError::Stopped);
        }
        let remaining = self.client.graphql_remaining();
        // An hourly reset raises `remaining`, which is no spending.
        let spent = self
            .first_remaining
            .zip(remaining)
            .map_or(0, |(first, now)| (first - now).max(0));
        self.stop = if remaining.is_some_and(|remaining| remaining < MIN_BUDGET) {
            Some(CheckStop::BudgetLow)
        } else if spent >= RUN_POINT_CEILING {
            Some(CheckStop::RunBudget)
        } else if self.sent_any && Instant::now() >= self.deadline {
            Some(CheckStop::Deadline)
        } else {
            None
        };
        Ok(self.stop.is_some())
    }

    /// Takes rounds from the queue until one of the run's stops. A round writes `checked_for` for
    /// every thread it took, so the next round never gets one of them again.
    async fn drain(&mut self) -> Result<(), CheckError> {
        loop {
            if self.must_end()? {
                return Ok(());
            }
            let batch = with_db(self.db, self.stopped, |conn| next_batch(conn, ROUND_LIMIT))?;
            if batch.is_empty() {
                return Ok(());
            }
            let taken = batch.len();
            let Some(checked) = self.round(batch).await? else {
                return Ok(());
            };
            assert_eq!(
                checked, taken,
                "a finished round checks every thread it took"
            );
        }
    }

    /// Checks one round of threads. `Ok(None)` when a stop ended the round early, else the number of
    /// threads checked.
    async fn round(&mut self, batch: Vec<ThreadRef>) -> Result<Option<usize>, CheckError> {
        let mut checked = 0;
        let mut resolved: Vec<(ThreadRef, i64)> = Vec::with_capacity(batch.len());
        for thread in batch {
            let looks_up =
                thread.subject_number.is_none() && thread.subject_type == SubjectType::Discussion;
            if looks_up && self.must_end()? {
                return Ok(None);
            }
            let found =
                resolve_number(self.client, self.token, self.db, self.stopped, &thread).await;
            if looks_up {
                self.record_request();
            }
            match found {
                Ok(Resolved::Number(number)) => resolved.push((thread, number)),
                Ok(Resolved::Skip) => {
                    self.give_up_on(&thread)?;
                    checked += 1;
                }
                Err(error) if is_thread_scoped(&error) => {
                    self.give_up_on(&thread)?;
                    checked += 1;
                }
                Err(error) => return Err(CheckError::Request(error)),
            }
        }

        let (full, state): (Vec<_>, Vec<_>) = resolved
            .into_iter()
            .partition(|(thread, _)| thread.needs_events());
        for (check, group) in [(Check::Full, &full), (Check::State, &state)] {
            for chunk in group.chunks(check.chunk_size()) {
                if self.must_end()? {
                    return Ok(None);
                }
                if !self.check_chunk(check, chunk).await? {
                    return Ok(None);
                }
                checked += chunk.len();
            }
        }
        // Counted with their state checks.
        for chunk in std::mem::take(&mut self.for_rules).chunks(Check::Rules.chunk_size()) {
            if self.must_end()? || !self.check_chunk(Check::Rules, chunk).await? {
                return Ok(None);
            }
        }
        Ok(Some(checked))
    }

    /// Marks a thread the check cannot read as checked, which counts as a real update.
    fn give_up_on(&mut self, thread: &ThreadRef) -> Result<(), CheckError> {
        let write = mark_checked(self.db, self.stopped, thread)?;
        self.changed |= write.changed;
        self.tally.add(CheckTally::unreadable(write));
        Ok(())
    }

    /// Sends one request for `chunk` and stores each thread's result. A request that fails as a
    /// whole on GitHub's side is sent again in smaller pieces. `Ok(false)` when the run ends here:
    /// one thread alone still fails, or a stop condition holds between pieces.
    async fn check_chunk(
        &mut self,
        check: Check,
        chunk: &[(ThreadRef, i64)],
    ) -> Result<bool, CheckError> {
        let mut pending = vec![chunk];
        let mut first = true;
        while let Some(piece) = pending.pop() {
            if !first && self.must_end()? {
                return Ok(false);
            }
            first = false;
            match self.send(check, piece).await {
                Ok(outcomes) => self.store_outcomes(check, piece, outcomes)?,
                Err(error) if splits_request(&error) => {
                    if piece.len() > 1 {
                        pending.extend(piece.chunks(split_size(piece.len())).rev());
                    } else if self.failures.record(&piece[0].0.id, &piece[0].0.updated_at)
                        >= MAX_SINGLE_FAILURES
                    {
                        self.give_up_on(&piece[0].0)?;
                    } else {
                        return Ok(false);
                    }
                }
                Err(error) if is_thread_scoped(&error) => {
                    let outcomes = piece.iter().map(|_| Err(error.clone())).collect();
                    self.store_outcomes(check, piece, outcomes)?;
                }
                Err(error) => return Err(CheckError::Request(error)),
            }
        }
        Ok(true)
    }

    async fn send(
        &mut self,
        check: Check,
        piece: &[(ThreadRef, i64)],
    ) -> Result<Vec<Result<Found, RequestError>>, RequestError> {
        let items: Vec<ActivityItem<'_>> = piece
            .iter()
            .map(|(thread, number)| activity_item(thread, *number))
            .collect();
        let sent = match check {
            Check::Full | Check::Rules => self
                .client
                .activity_batch(self.token, &activity_reads(check, piece, &items))
                .await
                .map(|outcomes| {
                    outcomes
                        .into_iter()
                        .map(|outcome| outcome.map(Found::Full))
                        .collect::<Vec<_>>()
                }),
            Check::State => self
                .client
                .state_batch(self.token, &items)
                .await
                .map(|outcomes| {
                    outcomes
                        .into_iter()
                        .map(|outcome| outcome.map(Found::State))
                        .collect::<Vec<_>>()
                }),
        };
        self.record_request();
        sent
    }

    fn store_outcomes(
        &mut self,
        check: Check,
        piece: &[(ThreadRef, i64)],
        outcomes: Vec<Result<Found, RequestError>>,
    ) -> Result<(), CheckError> {
        let (db, stopped, ctx) = (self.db, self.stopped, self.ctx);
        let failures = &mut self.failures;
        let (changed, tally, for_rules) = with_db(db, stopped, |conn| {
            let tx = conn.transaction()?;
            let rules = auto_done::AutoDoneRules::load(&tx)?;
            let mut changed = false;
            let mut tally = CheckTally::default();
            let mut for_rules = Vec::new();
            for ((thread, number), outcome) in piece.iter().zip(outcomes) {
                changed |= match outcome {
                    Ok(Found::Full(facts)) => {
                        failures.forget(&thread.id, &thread.updated_at);
                        let stored = store_facts(&tx, ctx, thread, &facts)?;
                        // A check for the rules has its state check's tally.
                        if !matches!(check, Check::Rules) {
                            tally.add(stored.tally);
                        }
                        // Runs after the events are stored, so a mention found by this
                        // check keeps the thread in the inbox.
                        let queued = !rules.is_empty()
                            && auto_done::apply_after_full_check(
                                &tx,
                                &thread.id,
                                &rules,
                                asked_of_user(&tx, ctx, thread, &facts)?,
                                Timestamp::now(),
                            )?;
                        stored.changed || queued
                    }
                    Ok(Found::State(facts)) => {
                        failures.forget(&thread.id, &thread.updated_at);
                        let write = store_state(&tx, thread, &facts)?;
                        tally.add(CheckTally::state(write));
                        let decided = if rules.is_empty() {
                            AfterStateCheck::Kept
                        } else {
                            auto_done::apply_after_state_check(
                                &tx,
                                &thread.id,
                                &rules,
                                Timestamp::now(),
                            )?
                        };
                        if decided == AfterStateCheck::NeedsFullCheck {
                            // Stays queued until its full check, so a run that ends first tries
                            // again on the next tick.
                            threads::requeue(&tx, &thread.id)?;
                            for_rules.push((thread.clone(), *number));
                        }
                        write.changed || decided == AfterStateCheck::Queued
                    }
                    Err(error) => {
                        debug_assert!(is_thread_scoped(&error), "{error:?}");
                        let write = threads::mark_checked(&tx, &thread.id, &thread.updated_at)?;
                        tally.add(CheckTally::unreadable(write));
                        write.changed
                    }
                };
            }
            tx.commit()?;
            Ok((changed, tally, for_rules))
        })?;
        self.changed |= changed;
        self.tally.add(tally);
        self.for_rules.extend(for_rules);
        Ok(())
    }
}

/// Drains the check queue in rounds of `ROUND_LIMIT` threads, one request at a time. A thread that
/// can hold a new attention event goes in `ActivityBatch` requests of up to `QUERY_CHUNK` threads;
/// any other goes in `StateBatch` requests of up to `STATE_CHUNK`, and then in an `ActivityBatch` too
/// when it is open and an Auto-done rule may cover it. The run ends when the queue is
/// empty, the app is stopping, the GraphQL budget falls below `MIN_BUDGET`, the run has spent
/// `RUN_POINT_CEILING` points, or `deadline` has passed. The deadline is not checked before the
/// run's first request. `Offline`, `RateLimited`, and `Unauthorized` end the run; a failure tied to
/// one thread marks it checked and moves on. A request that fails as a whole on GitHub's side (a
/// server error or an untyped GraphQL error) is sent again in smaller pieces; when a single thread
/// still fails, the run ends without marking it, and the thread is marked checked once its own
/// request has failed `MAX_SINGLE_FAILURES` times. Changes stored before an error still count.
pub async fn run_checks(
    client: &GitHubClient,
    token: &SecretString,
    db: &ClosableDb,
    stopped: &AtomicBool,
    ctx: &SyncContext,
    deadline: Instant,
    failures: &mut CheckFailures,
) -> CheckRun {
    let mut drain = Drain {
        client,
        token,
        db,
        stopped,
        ctx,
        failures,
        deadline,
        sent_any: false,
        for_rules: Vec::new(),
        first_remaining: None,
        changed: false,
        tally: CheckTally::default(),
        stop: None,
    };
    let result = drain.drain().await;
    record_run_failure(CheckKind::Activity, result.as_ref().err());
    let tally = drain.tally;
    if !tally.is_empty() {
        record(DiagEvent::ChecksRun {
            quiet: tally.quiet,
            revived: tally.revived,
            stayed_done: tally.stayed_done,
            window_cut: tally.window_cut,
            unreadable: tally.unreadable,
        });
    }
    CheckRun {
        tally,
        changed: drain.changed,
        stop: drain.stop.filter(|_| result.is_ok()),
        error: result.err(),
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;
    use std::sync::Mutex;

    use super::*;
    use crate::classify::{ActivityEvent, HeadCommit, ReviewState};
    use crate::db::action_queue::{self, Origin, Wanted};
    use crate::db::auto_done_filters;
    use crate::db::test_support::{
        OTHER_ISSUE_CLOSED, YOUR_ISSUE_CLOSED, YOUR_PR_MERGED, add_auto_done_rule, temp_db,
    };
    use crate::dto::{AuthorAssociation, CanonicalAutoDoneFilter, CloseReason, SubjectState};
    use crate::github::test_support::{
        AliasAnswer, BatchResponder, batch_numbers, head_ref_json, mock_client,
        protected_head_ref_json, set_head_branch,
    };
    use jiff::{SignedDuration, Timestamp};
    use serde_json::{Value, json};
    use wiremock::matchers::{body_partial_json, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    const TOKEN: &str = "ghp_mock";
    const OPENED_AT: &str = "2026-11-01T00:00:00Z";

    struct Row<'a> {
        id: &'a str,
        reason: &'a str,
        subject_type: &'a str,
        number: Option<i64>,
        updated_at: &'a str,
        checked_for: Option<&'a str>,
        last_read_at: Option<&'a str>,
        is_done: bool,
    }

    impl<'a> Row<'a> {
        fn issue(id: &'a str, updated_at: &'a str) -> Self {
            Self {
                id,
                reason: "subscribed",
                subject_type: "Issue",
                number: Some(7),
                updated_at,
                checked_for: None,
                last_read_at: None,
                is_done: false,
            }
        }
    }

    fn insert(conn: &Connection, row: &Row) {
        conn.execute(
            "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, subject_type, subject_title, subject_number, reason, unread_remote,
                updated_at, checked_for, last_read_at, is_done)
             VALUES (?1, 'o/r', 'o', 'r', 0, 'https://github.com/o/r', ?2, 'Title', ?3, ?4, 1,
                ?5, ?6, ?7, ?8)",
            params![
                row.id,
                row.subject_type,
                row.number,
                row.reason,
                row.updated_at,
                row.checked_for,
                row.last_read_at,
                row.is_done
            ],
        )
        .unwrap();
    }

    fn ctx(teams: &[String]) -> SyncContext {
        SyncContext::new("mockuser", teams, HashSet::new())
    }

    fn shared_db(conn: Connection) -> ClosableDb {
        Mutex::new(Some(conn))
    }

    fn column(db: &ClosableDb, id: &str, column: &str) -> Option<String> {
        lock_db(db)
            .as_ref()
            .unwrap()
            .query_row(
                &format!("SELECT {column} FROM thread WHERE id = ?1"),
                params![id],
                |r| r.get(0),
            )
            .unwrap()
    }

    /// `(event_id, category)` of a thread's stored attention events, oldest first.
    fn events(db: &ClosableDb, id: &str) -> Vec<(String, String)> {
        lock_db(db)
            .as_ref()
            .unwrap()
            .prepare(
                "SELECT event_id, category FROM attention_event WHERE thread_id = ?1
                 ORDER BY created_at, event_id",
            )
            .unwrap()
            .query_map(params![id], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    }

    /// The category of the thread's newest stored attention event.
    fn attention(db: &ClosableDb, id: &str) -> Option<String> {
        events(db, id).pop().map(|(_, category)| category)
    }

    fn pair(event_id: &str, category: &str) -> (String, String) {
        (event_id.to_owned(), category.to_owned())
    }

    fn subject(
        typename: &str,
        author: bool,
        state: &str,
        state_reason: Value,
        nodes: Value,
    ) -> Value {
        let mut subject = json!({
            "__typename": typename,
            "viewerDidAuthor": author,
            "state": state,
            "stateReason": state_reason,
            "body": "opening",
            "createdAt": OPENED_AT,
            "timelineItems": {"nodes": nodes}
        });
        if typename == "PullRequest" {
            set_head_branch(&mut subject, head_ref_json());
        }
        subject
    }

    fn issue_response(subject: Value, remaining: i64) -> ResponseTemplate {
        ResponseTemplate::new(200).set_body_json(json!({
            "data": {
                "rateLimit": {"cost": 1, "remaining": remaining},
                "t0": {"issueOrPullRequest": subject}
            }
        }))
    }

    fn open_issue_answer() -> AliasAnswer {
        AliasAnswer::Value(json!({"issueOrPullRequest": subject(
            "Issue",
            false,
            "OPEN",
            Value::Null,
            json!([comment("hey @mockuser", "2026-11-12T00:00:00Z")])
        )}))
    }

    fn batch_mock<F>(answer: F, remaining: i64) -> Mock
    where
        F: Fn(i64) -> AliasAnswer + Send + Sync + 'static,
    {
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(json!({"operationName": "ActivityBatch"})))
            .respond_with(BatchResponder { answer, remaining })
    }

    /// Inserts `count` queued issues numbered from 1, newest first by number.
    fn insert_issues(conn: &Connection, count: i64) {
        for number in 1..=count {
            let id = format!("t{number:02}");
            let updated_at = format!("2026-11-16T06:{number:02}:00Z");
            insert(
                conn,
                &Row {
                    number: Some(number),
                    ..Row::issue(&id, &updated_at)
                },
            );
        }
    }

    async fn activity_requests(server: &MockServer) -> Vec<Vec<i64>> {
        server
            .received_requests()
            .await
            .unwrap()
            .iter()
            .map(batch_numbers)
            .collect()
    }

    fn open_issue(nodes: Value) -> ResponseTemplate {
        issue_response(subject("Issue", false, "OPEN", Value::Null, nodes), 4000)
    }

    fn pull_request(author: bool, state: &str, nodes: Value) -> ResponseTemplate {
        issue_response(
            subject("PullRequest", author, state, Value::Null, nodes),
            4000,
        )
    }

    fn comment(body: &str, created_at: &str) -> Value {
        json!({"__typename": "IssueComment", "id": format!("IC_{created_at}"), "body": body, "createdAt": created_at})
    }

    fn review_request(id: &str, reviewer: Value, created_at: &str) -> Value {
        json!({"__typename": "ReviewRequestedEvent", "id": id, "createdAt": created_at, "requestedReviewer": reviewer})
    }

    fn discussion_response(nodes: Value) -> ResponseTemplate {
        ResponseTemplate::new(200).set_body_json(json!({
            "data": {
                "rateLimit": {"cost": 1, "remaining": 4000},
                "t0": {"discussion": {
                    "viewerDidAuthor": false, "body": "hello @mockuser", "createdAt": OPENED_AT,
                    "comments": {"nodes": nodes}
                }}
            }
        }))
    }

    async fn mount_operation(server: &MockServer, operation: &str, response: ResponseTemplate) {
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(json!({"operationName": operation})))
            .respond_with(response)
            .mount(server)
            .await;
    }

    fn thread_ref(subject_type: SubjectType, number: Option<i64>) -> ThreadRef {
        ThreadRef {
            id: "1".to_owned(),
            repo_owner: "o".to_owned(),
            repo_name: "r".to_owned(),
            subject_type,
            subject_title: "Title".to_owned(),
            subject_number: number,
            updated_at: "2026-11-16T06:00:00Z".to_owned(),
            anchor: None,
        }
    }

    async fn facts_of(server: &MockServer, subject_type: SubjectType) -> ActivityFacts {
        let thread = thread_ref(subject_type, Some(7));
        mock_client(&server.uri())
            .activity_batch(
                &SecretString::from(TOKEN),
                &[ActivityRead {
                    item: activity_item(&thread, 7),
                    anchor: None,
                }],
            )
            .await
            .unwrap()
            .pop()
            .unwrap()
            .unwrap()
    }

    /// Inserts one queued thread, answers its check with `response`, and runs one batch.
    async fn run_one(
        row: &Row<'_>,
        operation: &str,
        response: ResponseTemplate,
    ) -> (CheckRun, ClosableDb) {
        run_one_prepared(row, operation, response, |_| {}).await
    }

    /// Like `run_one`, after `prepare` changed the database that holds the inserted row.
    async fn run_one_prepared(
        row: &Row<'_>,
        operation: &str,
        response: ResponseTemplate,
        prepare: impl FnOnce(&Connection),
    ) -> (CheckRun, ClosableDb) {
        run_one_answering(row, vec![(operation, response)], prepare).await
    }

    /// Like `run_one_prepared`, answering each operation with its response.
    async fn run_one_answering(
        row: &Row<'_>,
        responses: Vec<(&str, ResponseTemplate)>,
        prepare: impl FnOnce(&Connection),
    ) -> (CheckRun, ClosableDb) {
        let server = MockServer::start().await;
        for (operation, response) in responses {
            mount_operation(&server, operation, response).await;
        }
        let (_dir, conn) = temp_db();
        insert(&conn, row);
        prepare(&conn);
        let db = shared_db(conn);
        let run = run_checks(
            &mock_client(&server.uri()),
            &SecretString::from(TOKEN),
            &db,
            &AtomicBool::new(false),
            &ctx(&["mock-org/frontend".to_owned()]),
            far_future(),
            &mut CheckFailures::default(),
        )
        .await;
        (run, db)
    }

    fn opening(body: &str) -> ActivityEvent {
        ActivityEvent::Comment {
            actor: None,
            id: "post".to_owned(),
            body: body.to_owned(),
            created_at: OPENED_AT.to_owned(),
            url: None,
            by_bot: false,
            in_review: false,
        }
    }

    #[test]
    fn should_queue_unchecked_threads_newest_first_up_to_the_limit() {
        let (_dir, conn) = temp_db();
        let stamps: Vec<String> = (0..30)
            .map(|n| format!("2026-11-16T06:{n:02}:00Z"))
            .collect();
        let ids: Vec<String> = (0..30).map(|n| format!("t{n:02}")).collect();
        for (id, stamp) in ids.iter().zip(&stamps) {
            insert(&conn, &Row::issue(id, stamp));
        }

        let batch = next_batch(&conn, 25).unwrap();

        assert_eq!(batch.len(), 25);
        assert_eq!(batch[0].id, "t29");
        assert_eq!(batch[24].id, "t05");
    }

    #[test]
    fn should_queue_every_reason_and_leave_out_checked_done_and_uncheckable_threads() {
        let (_dir, conn) = temp_db();
        insert(&conn, &Row::issue("queued", "2026-11-16T06:00:00Z"));
        insert(
            &conn,
            &Row {
                checked_for: Some("2026-11-16T06:00:00Z"),
                ..Row::issue("checked", "2026-11-16T06:00:00Z")
            },
        );
        insert(
            &conn,
            &Row {
                checked_for: Some("2026-11-16T05:00:00Z"),
                ..Row::issue("stale-check", "2026-11-16T06:00:00Z")
            },
        );
        insert(
            &conn,
            &Row {
                is_done: true,
                ..Row::issue("done", "2026-11-16T06:00:00Z")
            },
        );
        insert(
            &conn,
            &Row {
                subject_type: "Commit",
                ..Row::issue("commit", "2026-11-16T06:00:00Z")
            },
        );
        insert(
            &conn,
            &Row {
                reason: "author",
                subject_type: "PullRequest",
                ..Row::issue("authored", "2026-11-16T06:00:00Z")
            },
        );
        insert(
            &conn,
            &Row {
                reason: "team_mention",
                subject_type: "Discussion",
                number: None,
                ..Row::issue("team", "2026-11-16T06:00:00Z")
            },
        );

        let mut ids: Vec<String> = next_batch(&conn, 25)
            .unwrap()
            .into_iter()
            .map(|t| t.id)
            .collect();
        ids.sort();

        assert_eq!(ids, ["authored", "queued", "stale-check", "team"]);
    }

    #[tokio::test]
    async fn should_read_pull_request_events_reviews_and_reviewers() {
        let server = MockServer::start().await;
        mount_operation(
            &server,
            "ActivityBatch",
            pull_request(
                true,
                "MERGED",
                json!([
                    comment("first", "2026-11-02T00:00:00Z"),
                    null,
                    {
                        "__typename": "PullRequestReview", "id": "PRR_1", "body": "", "createdAt": "2026-11-03T00:00:00Z",
                        "comments": {"nodes": [{"id": "PRRC_1", "body": "inline @mockuser", "createdAt": "2026-11-03T00:00:01Z"}]}
                    },
                    review_request("RRE_1", json!({"__typename": "User", "login": "mockuser"}), "2026-11-04T00:00:00Z"),
                    review_request("RRE_2", json!({"__typename": "Team", "combinedSlug": "mock-org/frontend"}), "2026-11-04T00:00:00Z"),
                    review_request("RRE_3", json!({"__typename": "Bot"}), "2026-11-04T00:00:00Z"),
                    review_request("RRE_4", Value::Null, "2026-11-04T00:00:00Z"),
                    {"__typename": "AssignedEvent", "id": "AE_1", "createdAt": "2026-11-05T00:00:00Z", "assignee": {"__typename": "User", "login": "someone"}}
                ]),
            ),
        )
        .await;

        let facts = facts_of(&server, SubjectType::PullRequest).await;

        let at = |time: &str| time.to_owned();
        assert_eq!(
            facts,
            ActivityFacts {
                is_author: true,
                bot: None,
                author: None,
                can_write_base: false,
                state: Some(SubjectState::Merged),
                is_draft: false,
                close_reason: None,
                head_branch_exists: Some(true),
                head_branch_deletable: Some(true),
                head_oid: Some("abc".to_owned()),
                labels: None,
                head_commit: None,
                events: vec![
                    opening("opening"),
                    ActivityEvent::Comment {
                        actor: None,
                        id: "IC_2026-11-02T00:00:00Z".to_owned(),
                        body: "first".to_owned(),
                        created_at: at("2026-11-02T00:00:00Z"),
                        url: None,
                        by_bot: false,
                        in_review: false,
                    },
                    ActivityEvent::Review {
                        actor: None,
                        id: "PRR_1".to_owned(),
                        url: None,
                        created_at: at("2026-11-03T00:00:00Z"),
                        by_bot: false,
                        state: ReviewState::Commented,
                        body: String::new(),
                    },
                    ActivityEvent::Comment {
                        actor: None,
                        id: "PRRC_1".to_owned(),
                        body: "inline @mockuser".to_owned(),
                        created_at: at("2026-11-03T00:00:01Z"),
                        url: None,
                        by_bot: false,
                        in_review: true,
                    },
                    ActivityEvent::ReviewRequested {
                        actor: None,
                        id: "RRE_1".to_owned(),
                        user_login: Some("mockuser".to_owned()),
                        team: None,
                        created_at: at("2026-11-04T00:00:00Z")
                    },
                    ActivityEvent::ReviewRequested {
                        actor: None,
                        id: "RRE_2".to_owned(),
                        user_login: None,
                        team: Some("mock-org/frontend".to_owned()),
                        created_at: at("2026-11-04T00:00:00Z")
                    },
                    ActivityEvent::ReviewRequested {
                        actor: None,
                        id: "RRE_3".to_owned(),
                        user_login: None,
                        team: None,
                        created_at: at("2026-11-04T00:00:00Z")
                    },
                    ActivityEvent::ReviewRequested {
                        actor: None,
                        id: "RRE_4".to_owned(),
                        user_login: None,
                        team: None,
                        created_at: at("2026-11-04T00:00:00Z")
                    },
                    ActivityEvent::Assigned {
                        actor: None,
                        id: "AE_1".to_owned(),
                        user_login: Some("someone".to_owned()),
                        created_at: at("2026-11-05T00:00:00Z")
                    },
                ],
                window_start: None,
                latest_comment_body: Some("inline @mockuser".to_owned()),
            }
        );
    }

    #[tokio::test]
    async fn should_read_the_close_reason_of_a_closed_issue_only() {
        for (state, state_reason, expected_state, expected_reason) in [
            (
                "CLOSED",
                json!("NOT_PLANNED"),
                SubjectState::Closed,
                Some(CloseReason::NotPlanned),
            ),
            (
                "CLOSED",
                json!("COMPLETED"),
                SubjectState::Closed,
                Some(CloseReason::Completed),
            ),
            (
                "CLOSED",
                json!("DUPLICATE"),
                SubjectState::Closed,
                Some(CloseReason::Duplicate),
            ),
            ("CLOSED", Value::Null, SubjectState::Closed, None),
            ("OPEN", json!("REOPENED"), SubjectState::Open, None),
        ] {
            let server = MockServer::start().await;
            mount_operation(
                &server,
                "ActivityBatch",
                issue_response(
                    subject("Issue", false, state, state_reason.clone(), json!([])),
                    4000,
                ),
            )
            .await;

            let facts = facts_of(&server, SubjectType::Issue).await;

            assert_eq!(facts.state, Some(expected_state), "{state} {state_reason}");
            assert_eq!(
                facts.close_reason, expected_reason,
                "{state} {state_reason}"
            );
            assert_eq!(facts.events, vec![opening("opening")]);
            assert_eq!(facts.latest_comment_body.as_deref(), Some("opening"));
        }
    }

    #[tokio::test]
    async fn should_read_whether_a_pull_request_is_a_draft() {
        for (state, is_draft, expected) in [
            ("OPEN", true, true),
            ("OPEN", false, false),
            ("CLOSED", true, false),
        ] {
            let server = MockServer::start().await;
            let mut pull_request = subject("PullRequest", true, state, Value::Null, json!([]));
            pull_request["isDraft"] = json!(is_draft);
            mount_operation(&server, "ActivityBatch", issue_response(pull_request, 4000)).await;

            let facts = facts_of(&server, SubjectType::PullRequest).await;

            assert_eq!(facts.is_draft, expected);
        }
    }

    #[tokio::test]
    async fn should_read_whether_an_issue_is_a_draft() {
        for (status, expected) in [("Draft", true), ("Backlog", false)] {
            let server = MockServer::start().await;
            let mut issue = subject("Issue", true, "OPEN", Value::Null, json!([]));
            issue["status"] = json!({"name": status});
            mount_operation(&server, "ActivityBatch", issue_response(issue, 4000)).await;

            let facts = facts_of(&server, SubjectType::Issue).await;

            assert_eq!(facts.is_draft, expected, "{status}");
        }
    }

    #[tokio::test]
    async fn should_read_discussion_comments_and_replies() {
        let server = MockServer::start().await;
        mount_operation(
            &server,
            "ActivityBatch",
            discussion_response(json!([{
                "id": "DC_1", "body": "comment", "createdAt": "2026-11-16T06:00:00Z",
                "replies": {"nodes": [{"id": "DR_1", "body": "reply", "createdAt": "2026-11-16T07:00:00Z"}]}
            }])),
        )
        .await;

        let facts = facts_of(&server, SubjectType::Discussion).await;

        assert_eq!(facts.state, None);
        let ids: Vec<&str> = facts.events.iter().map(ActivityEvent::id).collect();
        assert_eq!(ids, ["post", "DC_1", "DR_1"]);
        assert_eq!(facts.events[0], opening("hello @mockuser"));
        assert_eq!(facts.latest_comment_body.as_deref(), Some("reply"));
    }

    #[tokio::test]
    async fn should_ignore_an_event_before_the_anchor() {
        let row = Row {
            last_read_at: Some("2026-11-10T00:00:00Z"),
            ..Row::issue("1", "2026-11-16T06:00:00Z")
        };
        let (run, db) = run_one(
            &row,
            "ActivityBatch",
            open_issue(json!([
                comment("hey @mockuser", "2026-11-09T00:00:00Z"),
                comment("thanks", "2026-11-12T00:00:00Z")
            ])),
        )
        .await;

        assert!(run.error.is_none());
        assert!(events(&db, "1").is_empty());
        assert_eq!(
            column(&db, "1", "latest_comment_body").as_deref(),
            Some("thanks")
        );
        assert_eq!(
            column(&db, "1", "checked_for").as_deref(),
            Some("2026-11-16T06:00:00Z")
        );
    }

    fn comment_with_url(created_at: &str, url: &str) -> Value {
        let mut node = comment("plain", created_at);
        node["url"] = json!(url);
        node
    }

    #[tokio::test]
    async fn should_store_the_first_new_fragment_and_its_anchor_then_clear_the_fragment() {
        let row = Row {
            last_read_at: Some("2026-11-10T00:00:00Z"),
            ..Row::issue("1", "2026-11-16T06:00:00Z")
        };
        let (_, db) = run_one(
            &row,
            "ActivityBatch",
            open_issue(json!([
                comment_with_url(
                    "2026-11-09T00:00:00Z",
                    "https://github.com/o/r/issues/1#issuecomment-1"
                ),
                comment_with_url(
                    "2026-11-12T00:00:00Z",
                    "https://github.com/o/r/issues/1#issuecomment-2"
                ),
                comment_with_url(
                    "2026-11-13T00:00:00Z",
                    "https://github.com/o/r/issues/1#issuecomment-3"
                )
            ])),
        )
        .await;

        assert_eq!(
            column(&db, "1", "first_new_fragment").as_deref(),
            Some("issuecomment-2")
        );
        assert_eq!(
            column(&db, "1", "first_new_anchor").as_deref(),
            Some("2026-11-10T00:00:00Z")
        );

        recheck(
            &db,
            open_issue(json!([comment_with_url(
                "2026-11-09T00:00:00Z",
                "https://github.com/o/r/issues/1#issuecomment-1"
            )])),
        )
        .await;

        assert_eq!(column(&db, "1", "first_new_fragment"), None);
        assert_eq!(
            column(&db, "1", "first_new_anchor").as_deref(),
            Some("2026-11-10T00:00:00Z")
        );
    }

    #[tokio::test]
    async fn should_store_the_fragment_of_a_mention_event() {
        let row = Row {
            last_read_at: Some("2026-11-10T00:00:00Z"),
            ..Row::issue("1", "2026-11-16T06:00:00Z")
        };
        let mut mention = comment("hey @mockuser", "2026-11-12T00:00:00Z");
        mention["url"] = json!("https://github.com/o/r/issues/1#issuecomment-7");
        let (_, db) = run_one(&row, "ActivityBatch", open_issue(json!([mention]))).await;

        let fragment: Option<String> = lock_db(&db)
            .as_ref()
            .unwrap()
            .query_row(
                "SELECT fragment FROM attention_event WHERE thread_id = '1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(fragment.as_deref(), Some("issuecomment-7"));
    }

    #[tokio::test]
    async fn should_bring_back_a_done_pull_request_for_a_reply_the_timeline_leaves_out() {
        let row = Row {
            subject_type: "PullRequest",
            last_read_at: Some("2026-11-10T00:00:00Z"),
            is_done: true,
            ..Row::issue("1", "2026-11-16T06:00:00Z")
        };
        let mut answer = subject("PullRequest", false, "OPEN", Value::Null, json!([]));
        answer["reviews"] = json!({"nodes": [{
            "id": "PRR_1", "state": "COMMENTED", "body": "",
            "comments": {"nodes": [{
                "id": "PRRC_1", "body": "hey @mockuser", "createdAt": "2026-11-16T05:59:00Z",
                "url": "https://github.com/o/r/pull/7#discussion_r9", "replyTo": {"id": "PRRC_0"}
            }]}
        }]});
        let (_, db) = run_one_prepared(
            &row,
            "ActivityBatch",
            issue_response(answer, 4000),
            |conn| {
                conn.execute(
                    "UPDATE thread SET revive_pending = 1, activity_at = '2026-11-09T00:00:00Z'",
                    [],
                )
                .unwrap();
            },
        )
        .await;

        assert_eq!(events(&db, "1"), [pair("PRRC_1", "mention")]);
        assert_eq!(
            column(&db, "1", "first_new_fragment").as_deref(),
            Some("discussion_r9")
        );
        let guard = lock_db(&db);
        let conn = guard.as_ref().unwrap();
        assert_eq!(
            update_rows(conn),
            [update_row("PRRC_1", "commented", "2026-11-16T05:59:00Z")]
        );
        let listed = &threads::list_for_ui(conn).unwrap()[0];
        assert!(!listed.is_done);
        assert!(listed.unread);
        assert_eq!(listed.activity_at, "2026-11-16T06:00:00Z");
    }

    #[tokio::test]
    async fn should_keep_every_event_when_the_thread_was_never_read() {
        let (run, db) = run_one(
            &Row::issue("1", "2026-11-16T06:00:00Z"),
            "ActivityBatch",
            open_issue(json!([
                comment("hey @mockuser", "2026-11-09T00:00:00Z"),
                comment("thanks", "2026-11-12T00:00:00Z")
            ])),
        )
        .await;

        assert!(run.changed);
        assert_eq!(
            events(&db, "1"),
            [pair("IC_2026-11-09T00:00:00Z", "mention")]
        );
    }

    #[tokio::test]
    async fn should_store_one_event_for_each_category_the_check_finds() {
        let row = Row {
            subject_type: "PullRequest",
            ..Row::issue("1", "2026-11-16T06:00:00Z")
        };
        let (run, db) = run_one(
            &row,
            "ActivityBatch",
            pull_request(
                false,
                "OPEN",
                json!([
                    comment("hey @mockuser", "2026-11-02T00:00:00Z"),
                    comment("cc @mock-org/frontend", "2026-11-03T00:00:00Z"),
                    review_request(
                        "RRE_1",
                        json!({"__typename": "User", "login": "mockuser"}),
                        "2026-11-04T00:00:00Z"
                    ),
                    {"__typename": "AssignedEvent", "id": "AE_1", "createdAt": "2026-11-05T00:00:00Z",
                        "assignee": {"__typename": "User", "login": "mockuser"}},
                    comment("thanks", "2026-11-06T00:00:00Z")
                ]),
            ),
        )
        .await;

        assert!(run.changed);
        assert_eq!(
            events(&db, "1"),
            [
                pair("IC_2026-11-02T00:00:00Z", "mention"),
                pair("IC_2026-11-03T00:00:00Z", "team-mention"),
                pair("RRE_1", "review-requested"),
                pair("AE_1", "assign"),
            ]
        );
    }

    #[tokio::test]
    async fn should_store_a_mention_when_one_comment_mentions_the_user_and_a_team() {
        let (_, db) = run_one(
            &Row::issue("1", "2026-11-16T06:00:00Z"),
            "ActivityBatch",
            open_issue(json!([comment(
                "@mockuser and @mock-org/frontend",
                "2026-11-02T00:00:00Z"
            )])),
        )
        .await;

        assert_eq!(
            events(&db, "1"),
            [pair("IC_2026-11-02T00:00:00Z", "mention")]
        );
    }

    #[tokio::test]
    async fn should_store_the_opening_post_under_the_post_id() {
        let (_, db) = run_one(
            &Row::issue("1", "2026-11-16T06:00:00Z"),
            "ActivityBatch",
            issue_response(
                json!({
                    "__typename": "Issue", "viewerDidAuthor": false, "state": "OPEN", "stateReason": null,
                    "body": "hello @mockuser", "createdAt": OPENED_AT, "timelineItems": {"nodes": []}
                }),
                4000,
            ),
        )
        .await;

        assert_eq!(events(&db, "1"), [pair("post", "mention")]);
    }

    /// Answers the next check of thread `1` with `response` and runs it, after `prepare` changed the
    /// stored row.
    async fn recheck(db: &ClosableDb, response: ResponseTemplate) -> CheckRun {
        let server = MockServer::start().await;
        mount_operation(&server, "ActivityBatch", response).await;
        lock_db(db)
            .as_ref()
            .unwrap()
            .execute("UPDATE thread SET checked_for = NULL", [])
            .unwrap();
        run_checks(
            &mock_client(&server.uri()),
            &SecretString::from(TOKEN),
            db,
            &AtomicBool::new(false),
            &ctx(&["mock-org/frontend".to_owned()]),
            far_future(),
            &mut CheckFailures::default(),
        )
        .await
    }

    /// Whether the thread has an action queue entry that wants it Done.
    fn queued_done(db: &ClosableDb, id: &str) -> bool {
        lock_db(db)
            .as_ref()
            .unwrap()
            .query_row(
                "SELECT COALESCE(MAX(want_done), 0) FROM action_queue WHERE thread_id = ?1",
                params![id],
                |r| r.get(0),
            )
            .unwrap()
    }

    #[tokio::test]
    async fn should_queue_a_closed_or_merged_thread_as_done_only_when_every_condition_holds() {
        const ENABLED_AT: &str = "2026-11-10T00:00:00Z";
        const UPDATED_AT: &str = "2026-11-16T06:00:00Z";
        let enabled_at = ENABLED_AT.parse::<Timestamp>().unwrap();
        let closed_issue = |nodes: Value| {
            issue_response(subject("Issue", true, "CLOSED", Value::Null, nodes), 4000)
        };
        let merged_pr = |head_ref: Value| {
            let mut pr = subject("PullRequest", true, "MERGED", Value::Null, json!([]));
            set_head_branch(&mut pr, head_ref);
            issue_response(pr, 4000)
        };
        let close_only = json!([{"__typename": "ClosedEvent", "id": "CE_1", "createdAt": "2026-11-15T00:00:00Z"}]);
        let issue_row = Row::issue("1", UPDATED_AT);
        let pr_row = Row {
            subject_type: "PullRequest",
            ..Row::issue("1", UPDATED_AT)
        };
        let before_enabled = Row::issue("1", "2026-11-09T00:00:00Z");
        let revived = Row {
            last_read_at: Some("2026-11-12T00:00:00Z"),
            ..Row::issue("1", UPDATED_AT)
        };

        // (name, row, rule that is on, response, queued, stored head_branch_exists)
        let cases = vec![
            (
                "closed issue with only a close event",
                &issue_row,
                YOUR_ISSUE_CLOSED,
                closed_issue(close_only.clone()),
                true,
                None,
            ),
            (
                "closed issue with a comment that mentions the user",
                &issue_row,
                YOUR_ISSUE_CLOSED,
                closed_issue(json!([comment("ping @mockuser", "2026-11-15T00:00:00Z")])),
                false,
                None,
            ),
            (
                "closed issue with a comment that mentions the team",
                &issue_row,
                YOUR_ISSUE_CLOSED,
                closed_issue(json!([comment(
                    "cc @mock-org/frontend",
                    "2026-11-15T00:00:00Z"
                )])),
                true,
                None,
            ),
            (
                "rule turned on after the last activity",
                &before_enabled,
                YOUR_ISSUE_CLOSED,
                closed_issue(close_only.clone()),
                false,
                None,
            ),
            (
                "revived by a later comment and still closed",
                &revived,
                YOUR_ISSUE_CLOSED,
                closed_issue(json!([comment("thanks", "2026-11-15T00:00:00Z")])),
                true,
                None,
            ),
            (
                "a mention from before the last read, then a new comment",
                &revived,
                YOUR_ISSUE_CLOSED,
                closed_issue(json!([
                    comment("ping @mockuser", "2026-11-11T00:00:00Z"),
                    comment("thanks", "2026-11-15T00:00:00Z")
                ])),
                true,
                None,
            ),
            (
                "reopened issue",
                &issue_row,
                YOUR_ISSUE_CLOSED,
                issue_response(subject("Issue", true, "OPEN", Value::Null, json!([])), 4000),
                false,
                None,
            ),
            (
                "closed issue with only a rule for others' issues",
                &issue_row,
                OTHER_ISSUE_CLOSED,
                closed_issue(close_only),
                false,
                None,
            ),
            (
                "merged pull request with its branch still there",
                &pr_row,
                YOUR_PR_MERGED,
                merged_pr(head_ref_json()),
                false,
                Some("1"),
            ),
            (
                "merged pull request with its branch gone",
                &pr_row,
                YOUR_PR_MERGED,
                merged_pr(Value::Null),
                true,
                Some("0"),
            ),
        ];

        for (name, row, rule, response, queued, head_branch_exists) in cases {
            let (run, db) = run_one_prepared(row, "ActivityBatch", response, |conn| {
                add_auto_done_rule(conn, rule, enabled_at);
            })
            .await;

            assert_eq!(queued_done(&db, "1"), queued, "{name}");
            if queued {
                assert!(run.changed, "{name}");
            }
            assert_eq!(
                column(&db, "1", "CAST(head_branch_exists AS TEXT)").as_deref(),
                head_branch_exists,
                "{name}"
            );
        }
    }

    #[tokio::test]
    async fn should_find_a_mention_older_than_the_latest_25_items_and_not_mark_the_thread_done() {
        let row = Row {
            last_read_at: Some("2026-11-10T00:00:00Z"),
            ..Row::issue("1", "2026-11-16T06:00:00Z")
        };
        let latest: Vec<Value> = (0..25)
            .map(|minute| comment("thanks", &format!("2026-11-15T00:{minute:02}:00Z")))
            .collect();
        let mut closed = subject("Issue", true, "CLOSED", Value::Null, json!(latest));
        closed["timelineItems"]["pageInfo"] = json!({"hasPreviousPage": true, "startCursor": "c1"});
        let earlier = ResponseTemplate::new(200).set_body_json(json!({"data": {
            "rateLimit": {"cost": 1, "remaining": 4000},
            "t0": {"issueOrPullRequest": {"__typename": "Issue", "timelineItems": {
                "pageInfo": {"hasPreviousPage": true, "startCursor": "c0"},
                "nodes": [
                    comment("before the last read", "2026-11-09T00:00:00Z"),
                    comment("hey @mockuser", "2026-11-12T00:00:00Z")
                ]
            }}}
        }}));
        let enabled_at = OPENED_AT.parse::<Timestamp>().unwrap();

        let (run, db) = run_one_answering(
            &row,
            vec![
                ("ActivityBatch", issue_response(closed, 4000)),
                ("ActivityPages", earlier),
            ],
            |conn| {
                add_auto_done_rule(conn, YOUR_ISSUE_CLOSED, enabled_at);
            },
        )
        .await;

        assert!(run.error.is_none());
        assert_eq!(attention(&db, "1").as_deref(), Some("mention"));
        assert!(!queued_done(&db, "1"));
    }

    #[tokio::test]
    async fn should_store_whether_a_merged_pull_requests_branch_may_be_deleted() {
        let pr_row = Row {
            subject_type: "PullRequest",
            ..Row::issue("1", "2026-11-16T06:00:00Z")
        };
        // (name, head ref, stored head_branch_exists, stored head_branch_deletable)
        let cases = [
            ("deletable branch", head_ref_json(), "1", "1"),
            ("protected branch", protected_head_ref_json(), "1", "0"),
            ("gone branch", Value::Null, "0", "0"),
        ];
        for (name, head_ref, exists, deletable) in cases {
            let mut merged = subject("PullRequest", true, "MERGED", Value::Null, json!([]));
            set_head_branch(&mut merged, head_ref.clone());
            let (_run, db) = run_one(&pr_row, "ActivityBatch", issue_response(merged, 4000)).await;
            assert_eq!(
                column(&db, "1", "CAST(head_branch_exists AS TEXT)").as_deref(),
                Some(exists),
                "activity check: {name}"
            );
            assert_eq!(
                column(&db, "1", "CAST(head_branch_deletable AS TEXT)").as_deref(),
                Some(deletable),
                "activity check: {name}"
            );

            let server = MockServer::start().await;
            let mut merged = state_subject("PullRequest", true, "MERGED", Value::Null, false);
            set_head_branch(&mut merged, head_ref);
            state_mock(move |_| state_answer(merged.clone()))
                .mount(&server)
                .await;
            let (_dir, conn) = temp_db();
            insert_read_issues(&conn, 1);
            conn.execute(
                "UPDATE thread SET subject_state = 'open', is_author = 1",
                [],
            )
            .unwrap();
            let db = shared_db(conn);
            run_with(&server, &db).await;
            assert_eq!(
                column(&db, "t01", "CAST(head_branch_deletable AS TEXT)").as_deref(),
                Some(deletable),
                "state check: {name}"
            );
        }
    }

    #[tokio::test]
    async fn should_store_the_author_and_the_users_access_to_the_base_repository() {
        let pr_row = Row {
            subject_type: "PullRequest",
            ..Row::issue("1", "2026-11-16T06:00:00Z")
        };
        let author = json!({
            "__typename": "User", "login": "Octocat",
            "avatarUrl": "https://avatars.githubusercontent.com/u/583231",
        });
        let shown = (
            Some("Octocat".to_owned()),
            Some("https://avatars.githubusercontent.com/u/583231".to_owned()),
            Some(AuthorAssociation::Member),
        );
        // (name, author, base permission, head permission, shown author, can write the base)
        let cases = [
            ("base only", author.clone(), "WRITE", "READ", shown, true),
            (
                "deleted author, head only",
                Value::Null,
                "READ",
                "WRITE",
                (None, None, None),
                false,
            ),
        ];
        // What an earlier check left, the opposite of each expected value.
        let seed = |conn: &Connection, can_write_base: bool| {
            conn.execute(
                "UPDATE thread SET author_login = 'old', author_avatar_url = 'https://a/old',
                    author_association = 'owner', can_write_base = ?1",
                [!can_write_base],
            )
            .unwrap();
        };
        let assert_stored =
            |db: &ClosableDb, id: &str, expected: &(_, _, _), can_write_base: bool, name: &str| {
                let guard = lock_db(db);
                let conn = guard.as_ref().unwrap();
                let thread = threads::list_for_ui_ids(conn, &[id.to_owned()])
                    .unwrap()
                    .remove(0);
                let stored = (
                    thread.author_login,
                    thread.author_avatar_url,
                    thread.author_association,
                );
                assert_eq!(&stored, expected, "{name}");
                let access: bool = conn
                    .query_row(
                        "SELECT can_write_base FROM thread WHERE id = ?1",
                        [id],
                        |row| row.get(0),
                    )
                    .unwrap();
                assert_eq!(access, can_write_base, "{name}");
            };
        for (name, author, base, head, expected, can_write_base) in cases {
            let with_author = |mut subject: Value| {
                subject["author"] = author.clone();
                subject["authorAssociation"] = json!("MEMBER");
                set_head_branch(&mut subject, head_ref_json());
                subject["baseRepository"] = json!({"viewerPermission": base});
                subject["headRepository"]["viewerPermission"] = json!(head);
                subject
            };

            let full = with_author(subject(
                "PullRequest",
                false,
                "OPEN",
                Value::Null,
                json!([]),
            ));
            let (_run, db) = run_one_prepared(
                &pr_row,
                "ActivityBatch",
                issue_response(full, 4000),
                |conn| seed(conn, can_write_base),
            )
            .await;
            assert_stored(&db, "1", &expected, can_write_base, name);

            let server = MockServer::start().await;
            let state = with_author(state_subject(
                "PullRequest",
                false,
                "OPEN",
                Value::Null,
                false,
            ));
            state_mock(move |_| state_answer(state.clone()))
                .mount(&server)
                .await;
            let (_dir, conn) = temp_db();
            insert_read_issues(&conn, 1);
            conn.execute(
                "UPDATE thread SET subject_state = 'open', is_author = 1",
                [],
            )
            .unwrap();
            seed(&conn, can_write_base);
            let db = shared_db(conn);
            run_with(&server, &db).await;
            assert_stored(&db, "t01", &expected, can_write_base, name);
        }
    }

    #[tokio::test]
    async fn should_store_the_labels_of_an_issue_or_pull_request_from_both_checks() {
        // What an earlier check left.
        let seed = |conn: &Connection| {
            conn.execute(r#"UPDATE thread SET labels = '["old"]'"#, [])
                .unwrap();
        };
        let cases = [
            (
                "Issue",
                json!([{"name": "UX"}, {"name": "bug"}]),
                r#"["UX","bug"]"#,
            ),
            ("PullRequest", json!([]), "[]"),
        ];
        for (typename, nodes, expected) in cases {
            let row = Row {
                subject_type: typename,
                ..Row::issue("1", "2026-11-16T06:00:00Z")
            };
            let mut full = subject(typename, false, "OPEN", Value::Null, json!([]));
            full["labels"] = json!({"nodes": nodes});
            let (_run, db) =
                run_one_prepared(&row, "ActivityBatch", issue_response(full, 4000), seed).await;
            assert_eq!(
                column(&db, "1", "labels").as_deref(),
                Some(expected),
                "full check: {typename}"
            );

            let server = MockServer::start().await;
            let mut state = state_subject(typename, false, "OPEN", Value::Null, false);
            state["labels"] = json!({"nodes": nodes});
            state_mock(move |_| state_answer(state.clone()))
                .mount(&server)
                .await;
            let (_dir, conn) = temp_db();
            insert_read_issues(&conn, 1);
            seed(&conn);
            let db = shared_db(conn);
            run_with(&server, &db).await;
            assert_eq!(
                column(&db, "t01", "labels").as_deref(),
                Some(expected),
                "state check: {typename}"
            );
        }
    }

    #[tokio::test]
    async fn should_decide_a_label_rule_by_the_labels_the_same_check_read() {
        let row = Row::issue("1", "2026-11-16T06:00:00Z");
        for (stored, read, queued) in [("bug", "stale", true), ("stale", "bug", false)] {
            let mut issue = subject("Issue", false, "OPEN", Value::Null, json!([]));
            issue["labels"] = json!({"nodes": [{"name": read}]});
            let (_run, db) =
                run_one_prepared(&row, "ActivityBatch", issue_response(issue, 4000), |conn| {
                    conn.execute("UPDATE thread SET labels = json_array(?1)", params![stored])
                        .unwrap();
                    let document = serde_json::from_value(json!({"match": "all", "conditions": [
                        {"field": "author", "op": "any", "values": [{"group": "people"}]},
                        {"field": "type", "op": "any", "values": ["issue"]},
                        {"field": "label", "op": "any", "values": ["stale"]},
                    ]}))
                    .unwrap();
                    let filter = CanonicalAutoDoneFilter::new(document).unwrap();
                    let enabled_at = "2026-11-10T00:00:00Z".parse().unwrap();
                    auto_done_filters::add(conn, &filter, enabled_at).unwrap();
                })
                .await;
            assert_eq!(queued_done(&db, "1"), queued, "{stored} became {read}");
        }
    }

    #[tokio::test]
    async fn should_not_queue_a_thread_that_is_already_queued_as_done() {
        let row = Row::issue("1", "2026-11-16T06:00:00Z");
        let enabled_at = Timestamp::now() - SignedDuration::from_hours(24 * 365);
        let (_run, db) = run_one_prepared(
            &row,
            "ActivityBatch",
            issue_response(
                subject("Issue", true, "CLOSED", Value::Null, json!([])),
                4000,
            ),
            |conn| {
                add_auto_done_rule(conn, YOUR_ISSUE_CLOSED, enabled_at);
                let queued_at = Timestamp::now() - SignedDuration::from_hours(1);
                action_queue::set_wanted(conn, "1", Wanted::Done, Origin::User, queued_at).unwrap();
            },
        )
        .await;

        let due_at: String = lock_db(&db)
            .as_ref()
            .unwrap()
            .query_row("SELECT due_at FROM action_queue", [], |r| r.get(0))
            .unwrap();
        assert!(
            due_at.parse::<Timestamp>().unwrap() < Timestamp::now(),
            "the entry was queued again: {due_at}"
        );
    }

    #[tokio::test]
    async fn should_keep_read_and_cleared_when_a_recheck_finds_the_same_events() {
        let nodes = json!([
            comment("hey @mockuser", "2026-11-02T00:00:00Z"),
            comment("cc @mock-org/frontend", "2026-11-03T00:00:00Z")
        ]);
        let (_, db) = run_one(
            &Row::issue("1", "2026-11-16T06:00:00Z"),
            "ActivityBatch",
            open_issue(nodes.clone()),
        )
        .await;
        lock_db(&db)
            .as_ref()
            .unwrap()
            .execute_batch(
                "UPDATE attention_event SET read = 1 WHERE category = 'mention';
                 UPDATE attention_event SET cleared = 1 WHERE category = 'team-mention';",
            )
            .unwrap();

        let run = recheck(&db, open_issue(nodes)).await;

        assert!(run.error.is_none());
        assert!(!run.changed);
        let flags: Vec<(String, bool, bool)> = lock_db(&db)
            .as_ref()
            .unwrap()
            .prepare("SELECT category, read, cleared FROM attention_event ORDER BY category")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(
            flags,
            [
                ("mention".to_owned(), true, false),
                ("team-mention".to_owned(), false, true)
            ]
        );
    }

    #[tokio::test]
    async fn should_keep_an_event_that_left_the_check_window() {
        let (_, db) = run_one(
            &Row::issue("1", "2026-11-16T06:00:00Z"),
            "ActivityBatch",
            open_issue(json!([comment("hey @mockuser", "2026-11-02T00:00:00Z")])),
        )
        .await;

        let run = recheck(
            &db,
            open_issue(json!([comment("later", "2026-11-12T00:00:00Z")])),
        )
        .await;

        assert!(!run.changed);
        assert_eq!(
            events(&db, "1"),
            [pair("IC_2026-11-02T00:00:00Z", "mention")]
        );
    }

    #[tokio::test]
    async fn should_report_a_change_when_a_recheck_stores_a_new_event() {
        let (_, db) = run_one(
            &Row::issue("1", "2026-11-16T06:00:00Z"),
            "ActivityBatch",
            open_issue(json!([comment("hey @mockuser", "2026-11-02T00:00:00Z")])),
        )
        .await;

        let run = recheck(
            &db,
            open_issue(json!([
                comment("hey @mockuser", "2026-11-02T00:00:00Z"),
                comment("again @mockuser", "2026-11-12T00:00:00Z")
            ])),
        )
        .await;

        assert!(run.changed);
        assert_eq!(events(&db, "1").len(), 2);
    }

    #[tokio::test]
    async fn should_store_a_review_request_by_whether_it_names_the_user_or_their_team() {
        let me = json!({"__typename": "User", "login": "MockUser"});
        let team = json!({"__typename": "Team", "combinedSlug": "mock-org/frontend"});
        let other_team = json!({"__typename": "Team", "combinedSlug": "mock-org/backend"});
        for (reviewers, expected) in [
            (vec![other_team], vec![]),
            (
                vec![team.clone()],
                vec![pair("RRE_0", "team-review-requested")],
            ),
            (vec![me.clone()], vec![pair("RRE_0", "review-requested")]),
            (
                vec![team, me],
                vec![
                    pair("RRE_0", "team-review-requested"),
                    pair("RRE_1", "review-requested"),
                ],
            ),
        ] {
            let nodes: Vec<Value> = reviewers
                .into_iter()
                .enumerate()
                .map(|(n, reviewer)| {
                    review_request(&format!("RRE_{n}"), reviewer, "2026-11-12T00:00:00Z")
                })
                .collect();
            let row = Row {
                reason: "review_requested",
                subject_type: "PullRequest",
                ..Row::issue("1", "2026-11-16T06:00:00Z")
            };
            let (_, db) = run_one(
                &row,
                "ActivityBatch",
                pull_request(false, "OPEN", json!(nodes)),
            )
            .await;

            assert_eq!(events(&db, "1"), expected);
        }
    }

    #[tokio::test]
    async fn should_store_state_and_authorship_without_an_event_for_a_plain_comment() {
        let row = Row {
            reason: "author",
            subject_type: "PullRequest",
            ..Row::issue("1", "2026-11-16T06:00:00Z")
        };
        let (run, db) = run_one(
            &row,
            "ActivityBatch",
            pull_request(
                true,
                "MERGED",
                json!([comment("merged it", "2026-11-12T00:00:00Z")]),
            ),
        )
        .await;

        assert!(run.changed);
        assert!(events(&db, "1").is_empty());
        assert_eq!(column(&db, "1", "subject_state").as_deref(), Some("merged"));
        assert_eq!(column(&db, "1", "close_reason"), None);
        let is_author: bool = lock_db(&db)
            .as_ref()
            .unwrap()
            .query_row("SELECT is_author FROM thread WHERE id = '1'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert!(is_author);
    }

    #[tokio::test]
    async fn should_give_team_mention_for_a_team_handle_in_a_discussion_reply() {
        let row = Row {
            subject_type: "Discussion",
            last_read_at: Some("2026-11-02T00:00:00Z"),
            ..Row::issue("1", "2026-11-16T06:00:00Z")
        };
        let (_, db) = run_one(
            &row,
            "ActivityBatch",
            discussion_response(json!([{
                "id": "DC_1", "body": "comment", "createdAt": "2026-11-16T06:00:00Z",
                "replies": {"nodes": [{"id": "DR_1", "body": "cc @mock-org/frontend", "createdAt": "2026-11-16T07:00:00Z"}]}
            }])),
        )
        .await;

        assert_eq!(events(&db, "1"), [pair("DR_1", "team-mention")]);
    }

    #[tokio::test]
    async fn should_pick_the_exact_title_match_closest_to_updated_at() {
        let server = MockServer::start().await;
        mount_operation(
            &server,
            "FindDiscussion",
            ResponseTemplate::new(200).set_body_json(json!({"data": {
                "rateLimit": {"cost": 1, "remaining": 4000},
                "search": {"nodes": [
                    {"number": 1, "title": "Roadmap 2026", "updatedAt": "2026-11-16T06:00:00Z"},
                    {"number": 2, "title": "Roadmap", "updatedAt": "2026-01-01T00:00:00Z"},
                    {"number": 3, "title": "Roadmap", "updatedAt": "2026-11-16T05:59:00Z"},
                    {"number": 4, "title": "Roadmap", "updatedAt": "2026-06-01T00:00:00Z"},
                    {}
                ]}
            }})),
        )
        .await;

        let found = find_discussion_number(
            &mock_client(&server.uri()),
            &SecretString::from(TOKEN),
            "o",
            "r",
            "Roadmap",
            "2026-11-16T06:00:00Z",
        )
        .await
        .unwrap();

        assert_eq!(found, Some(3));
    }

    #[tokio::test]
    async fn should_send_the_escaped_repo_title_search() {
        let server = MockServer::start().await;
        mount_operation(
            &server,
            "FindDiscussion",
            ResponseTemplate::new(200).set_body_json(json!({"data": {"search": {"nodes": []}}})),
        )
        .await;

        let found = find_discussion_number(
            &mock_client(&server.uri()),
            &SecretString::from(TOKEN),
            "o",
            "r",
            "Say \"hi\"",
            "2026-11-16T06:00:00Z",
        )
        .await
        .unwrap();

        assert_eq!(found, None);
        let request = &server.received_requests().await.unwrap()[0];
        let body: Value = serde_json::from_slice(&request.body).unwrap();
        assert_eq!(
            body["variables"]["query"],
            "repo:o/r in:title \"Say \\\"hi\\\"\""
        );
    }

    #[tokio::test]
    async fn should_find_and_cache_the_number_of_a_discussion_without_one() {
        for (name, last_read_at, follow_up) in [
            ("a thread that needs its events", None, "ActivityBatch"),
            ("a read thread", Some(READ_AT), "StateBatch"),
        ] {
            let server = MockServer::start().await;
            mount_operation(
                &server,
                "FindDiscussion",
                ResponseTemplate::new(200).set_body_json(json!({"data": {
                    "rateLimit": {"cost": 1, "remaining": 4000},
                    "search": {"nodes": [{"number": 9, "title": "Title", "updatedAt": "2026-11-16T06:00:00Z"}]}
                }})),
            )
            .await;
            if follow_up == "ActivityBatch" {
                mount_operation(&server, "ActivityBatch", discussion_response(json!([]))).await;
            } else {
                state_mock(|_| {
                    AliasAnswer::Value(json!({"discussion": {"viewerDidAuthor": true}}))
                })
                .mount(&server)
                .await;
            }
            let (_dir, conn) = temp_db();
            insert(
                &conn,
                &Row {
                    subject_type: "Discussion",
                    number: None,
                    last_read_at,
                    ..Row::issue("1", "2026-11-16T06:00:00Z")
                },
            );
            let db = shared_db(conn);

            let run = run_with(&server, &db).await;

            assert!(run.error.is_none(), "case {name}");
            assert_eq!(
                operations(&server).await,
                ["FindDiscussion", follow_up],
                "case {name}"
            );
            assert_eq!(
                column(&db, "1", "CAST(subject_number AS TEXT)").as_deref(),
                Some("9"),
                "case {name}"
            );
            let requests = server.received_requests().await.unwrap();
            let follow_up_request: Value = serde_json::from_slice(&requests[1].body).unwrap();
            assert_eq!(follow_up_request["variables"]["k0"], 9, "case {name}");
            if follow_up == "ActivityBatch" {
                assert_eq!(
                    attention(&db, "1").as_deref(),
                    Some("mention"),
                    "case {name}"
                );
            } else {
                assert_eq!(
                    column(&db, "1", "CAST(is_author AS TEXT)").as_deref(),
                    Some("1"),
                    "case {name}"
                );
            }
        }
    }

    #[tokio::test]
    async fn should_mark_a_discussion_checked_when_find_discussion_finds_nothing() {
        let server = MockServer::start().await;
        mount_operation(
            &server,
            "FindDiscussion",
            ResponseTemplate::new(200).set_body_json(json!({"data": {"search": {"nodes": []}}})),
        )
        .await;
        let (_dir, conn) = temp_db();
        insert(
            &conn,
            &Row {
                subject_type: "Discussion",
                number: None,
                ..Row::issue("1", "2026-11-16T06:00:00Z")
            },
        );
        let db = shared_db(conn);
        let client = mock_client(&server.uri());

        run_checks(
            &client,
            &SecretString::from(TOKEN),
            &db,
            &AtomicBool::new(false),
            &ctx(&[]),
            far_future(),
            &mut CheckFailures::default(),
        )
        .await;
        run_checks(
            &client,
            &SecretString::from(TOKEN),
            &db,
            &AtomicBool::new(false),
            &ctx(&[]),
            far_future(),
            &mut CheckFailures::default(),
        )
        .await;

        assert_eq!(
            column(&db, "1", "checked_for").as_deref(),
            Some("2026-11-16T06:00:00Z")
        );
        assert_eq!(server.received_requests().await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn should_skip_the_batch_when_the_last_seen_budget_is_below_the_minimum() {
        let server = MockServer::start().await;
        batch_mock(|_| open_issue_answer(), 150)
            .mount(&server)
            .await;
        let (_dir, conn) = temp_db();
        insert_issues(&conn, QUERY_CHUNK as i64 + 1);
        let db = shared_db(conn);
        let client = mock_client(&server.uri());

        run_checks(
            &client,
            &SecretString::from(TOKEN),
            &db,
            &AtomicBool::new(false),
            &ctx(&[]),
            far_future(),
            &mut CheckFailures::default(),
        )
        .await;
        assert_eq!(client.graphql_remaining(), Some(150));
        run_checks(
            &client,
            &SecretString::from(TOKEN),
            &db,
            &AtomicBool::new(false),
            &ctx(&[]),
            far_future(),
            &mut CheckFailures::default(),
        )
        .await;

        assert_eq!(
            activity_requests(&server).await,
            vec![(2..=11).rev().collect::<Vec<i64>>()]
        );
        assert_eq!(
            column(&db, "t02", "checked_for").as_deref(),
            Some("2026-11-16T06:02:00Z")
        );
        assert_eq!(column(&db, "t01", "checked_for"), None);
    }

    #[tokio::test]
    async fn should_mark_a_thread_checked_and_keep_its_fields_on_a_thread_scoped_error() {
        for response in [
            ResponseTemplate::new(200).set_body_json(json!({
                "data": {"t0": null},
                "errors": [{"type": "NOT_FOUND", "message": "Could not resolve", "path": ["t0"]}]
            })),
            ResponseTemplate::new(200).set_body_json(json!({"data": {"t0": null}})),
            ResponseTemplate::new(200).set_body_json(json!({
                "data": {"t0": {"issueOrPullRequest": {"__typename": "Issue"}}}
            })),
        ] {
            let server = MockServer::start().await;
            mount_operation(&server, "ActivityBatch", response).await;
            let (_dir, conn) = temp_db();
            insert(&conn, &Row::issue("1", "2026-11-16T06:00:00Z"));
            conn.execute(
                "UPDATE thread SET latest_comment_body = 'kept @mockuser', subject_state = 'open'",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO attention_event (thread_id, event_id, category, created_at)
                 VALUES ('1', 'IC_kept', 'mention', '2026-11-02T00:00:00Z')",
                [],
            )
            .unwrap();
            let db = shared_db(conn);

            let run = run_checks(
                &mock_client(&server.uri()),
                &SecretString::from(TOKEN),
                &db,
                &AtomicBool::new(false),
                &ctx(&[]),
                far_future(),
                &mut CheckFailures::default(),
            )
            .await;

            assert!(run.error.is_none());
            // What happened is unknown, so the give-up counts as a real update.
            assert!(run.changed);
            assert_eq!(
                column(&db, "1", "activity_at").as_deref(),
                Some("2026-11-16T06:00:00Z")
            );
            assert_eq!(
                column(&db, "1", "latest_comment_body").as_deref(),
                Some("kept @mockuser")
            );
            assert_eq!(attention(&db, "1").as_deref(), Some("mention"));
            assert_eq!(column(&db, "1", "subject_state").as_deref(), Some("open"));
            assert_eq!(
                column(&db, "1", "checked_for").as_deref(),
                Some("2026-11-16T06:00:00Z")
            );
        }
    }

    #[tokio::test]
    async fn should_stop_the_batch_and_keep_the_queue_on_a_rate_limit() {
        let server = MockServer::start().await;
        mount_operation(
            &server,
            "ActivityBatch",
            ResponseTemplate::new(403)
                .set_body_json(json!({"message": "API rate limit exceeded"}))
                .insert_header("retry-after", "120"),
        )
        .await;
        let (_dir, conn) = temp_db();
        insert(&conn, &Row::issue("1", "2026-11-16T07:00:00Z"));
        insert(&conn, &Row::issue("2", "2026-11-16T06:00:00Z"));
        let db = shared_db(conn);

        let run = run_checks(
            &mock_client(&server.uri()),
            &SecretString::from(TOKEN),
            &db,
            &AtomicBool::new(false),
            &ctx(&[]),
            far_future(),
            &mut CheckFailures::default(),
        )
        .await;

        assert!(matches!(
            run.error,
            Some(CheckError::Request(RequestError::RateLimited { .. }))
        ));
        assert_eq!(server.received_requests().await.unwrap().len(), 1);
        assert_eq!(column(&db, "1", "checked_for"), None);
    }

    #[tokio::test]
    async fn should_send_25_queued_threads_in_requests_of_10_10_and_5() {
        let server = MockServer::start().await;
        batch_mock(|_| open_issue_answer(), 4000)
            .expect(3)
            .mount(&server)
            .await;
        let (_dir, conn) = temp_db();
        insert_issues(&conn, 25);
        let db = shared_db(conn);

        let run = run_checks(
            &mock_client(&server.uri()),
            &SecretString::from(TOKEN),
            &db,
            &AtomicBool::new(false),
            &ctx(&[]),
            far_future(),
            &mut CheckFailures::default(),
        )
        .await;

        assert!(run.error.is_none());
        assert!(run.changed);
        let sizes: Vec<usize> = activity_requests(&server)
            .await
            .iter()
            .map(Vec::len)
            .collect();
        assert_eq!(sizes, [10, 10, 5]);
        assert_eq!(attention(&db, "t01").as_deref(), Some("mention"));
        assert_eq!(attention(&db, "t25").as_deref(), Some("mention"));
    }

    #[tokio::test]
    async fn should_mark_only_the_thread_with_a_per_alias_error_checked() {
        for kind in ["FORBIDDEN", "NOT_FOUND"] {
            let server = MockServer::start().await;
            batch_mock(
                move |number| {
                    if number == 1 {
                        AliasAnswer::Error(kind)
                    } else {
                        open_issue_answer()
                    }
                },
                4000,
            )
            .mount(&server)
            .await;
            let (_dir, conn) = temp_db();
            insert_issues(&conn, 2);
            conn.execute(
                "UPDATE thread SET latest_comment_body = 'kept', subject_state = 'closed'",
                [],
            )
            .unwrap();
            let db = shared_db(conn);

            let run = run_checks(
                &mock_client(&server.uri()),
                &SecretString::from(TOKEN),
                &db,
                &AtomicBool::new(false),
                &ctx(&[]),
                far_future(),
                &mut CheckFailures::default(),
            )
            .await;

            assert!(run.error.is_none(), "{kind}");
            assert_eq!(
                column(&db, "t01", "checked_for").as_deref(),
                Some("2026-11-16T06:01:00Z"),
                "{kind}"
            );
            assert_eq!(
                column(&db, "t01", "latest_comment_body").as_deref(),
                Some("kept")
            );
            assert_eq!(
                column(&db, "t01", "subject_state").as_deref(),
                Some("closed")
            );
            assert_eq!(attention(&db, "t01"), None);
            assert_eq!(attention(&db, "t02").as_deref(), Some("mention"), "{kind}");
            assert_eq!(column(&db, "t02", "subject_state").as_deref(), Some("open"));
        }
    }

    #[tokio::test]
    async fn should_split_a_failed_batch_and_store_the_facts_of_all_its_threads() {
        let untyped = || {
            ResponseTemplate::new(200).set_body_json(json!({
                "data": null,
                "errors": [{"message": "Something went wrong"}]
            }))
        };
        for failure in [
            ResponseTemplate::new(502),
            ResponseTemplate::new(504),
            untyped(),
        ] {
            let server = MockServer::start().await;
            Mock::given(method("POST"))
                .and(path("/graphql"))
                .respond_with(failure)
                .up_to_n_times(1)
                .with_priority(1)
                .mount(&server)
                .await;
            batch_mock(|_| open_issue_answer(), 4000)
                .mount(&server)
                .await;
            let (_dir, conn) = temp_db();
            insert_issues(&conn, QUERY_CHUNK as i64);
            let db = shared_db(conn);

            let run = run_checks(
                &mock_client(&server.uri()),
                &SecretString::from(TOKEN),
                &db,
                &AtomicBool::new(false),
                &ctx(&[]),
                far_future(),
                &mut CheckFailures::default(),
            )
            .await;

            assert!(run.error.is_none());
            assert!(run.changed);
            let sizes: Vec<usize> = activity_requests(&server)
                .await
                .iter()
                .map(Vec::len)
                .collect();
            assert_eq!(sizes, [10, 5, 5]);
            for number in 1..=10 {
                let id = format!("t{number:02}");
                assert_eq!(attention(&db, &id).as_deref(), Some("mention"), "{id}");
                assert_eq!(
                    column(&db, &id, "checked_for"),
                    Some(format!("2026-11-16T06:{number:02}:00Z")),
                    "{id}"
                );
            }
        }
    }

    #[tokio::test]
    async fn should_end_the_run_after_three_requests_when_every_request_fails() {
        for failure in [
            ResponseTemplate::new(502),
            ResponseTemplate::new(200).set_body_json(json!({
                "data": null,
                "errors": [{"message": "Something went wrong"}]
            })),
        ] {
            let server = MockServer::start().await;
            mount_operation(&server, "ActivityBatch", failure).await;
            let (_dir, conn) = temp_db();
            insert_issues(&conn, 25);
            let db = shared_db(conn);

            let run = run_checks(
                &mock_client(&server.uri()),
                &SecretString::from(TOKEN),
                &db,
                &AtomicBool::new(false),
                &ctx(&[]),
                far_future(),
                &mut CheckFailures::default(),
            )
            .await;

            assert!(run.error.is_none());
            let sizes: Vec<usize> = activity_requests(&server)
                .await
                .iter()
                .map(Vec::len)
                .collect();
            assert_eq!(sizes, [10, 5, 1]);
            for number in 1..=25 {
                let id = format!("t{number:02}");
                assert_eq!(column(&db, &id, "checked_for"), None, "{id}");
            }
        }
    }

    #[tokio::test]
    async fn should_mark_a_thread_checked_after_its_own_request_fails_three_times() {
        let server = MockServer::start().await;
        mount_operation(&server, "ActivityBatch", ResponseTemplate::new(502)).await;
        let (_dir, conn) = temp_db();
        insert(&conn, &Row::issue("1", "2026-11-16T06:00:00Z"));
        let db = shared_db(conn);
        let client = mock_client(&server.uri());
        let mut failures = CheckFailures::default();

        for attempt in 1..=3 {
            assert_eq!(
                column(&db, "1", "checked_for"),
                None,
                "before run {attempt}"
            );
            let run = run_checks(
                &client,
                &SecretString::from(TOKEN),
                &db,
                &AtomicBool::new(false),
                &ctx(&[]),
                far_future(),
                &mut failures,
            )
            .await;
            assert!(run.error.is_none(), "run {attempt}");
        }

        assert_eq!(
            column(&db, "1", "checked_for").as_deref(),
            Some("2026-11-16T06:00:00Z")
        );
        assert_eq!(server.received_requests().await.unwrap().len(), 3);
    }

    #[tokio::test]
    async fn should_end_the_run_on_a_rate_limited_chunk_and_keep_later_chunks_queued() {
        let server = MockServer::start().await;
        batch_mock(|_| open_issue_answer(), 4000)
            .up_to_n_times(1)
            .with_priority(1)
            .mount(&server)
            .await;
        mount_operation(
            &server,
            "ActivityBatch",
            ResponseTemplate::new(200).set_body_json(json!({
                "data": {"rateLimit": {"cost": 1, "remaining": 0}},
                "errors": [{"type": "RATE_LIMITED", "message": "API rate limit exceeded"}]
            })),
        )
        .await;
        let (_dir, conn) = temp_db();
        insert_issues(&conn, 25);
        let db = shared_db(conn);

        let run = run_checks(
            &mock_client(&server.uri()),
            &SecretString::from(TOKEN),
            &db,
            &AtomicBool::new(false),
            &ctx(&[]),
            far_future(),
            &mut CheckFailures::default(),
        )
        .await;

        assert!(matches!(
            run.error,
            Some(CheckError::Request(RequestError::RateLimited { .. }))
        ));
        assert!(run.changed);
        assert_eq!(activity_requests(&server).await.len(), 2);
        assert_eq!(attention(&db, "t25").as_deref(), Some("mention"));
        assert_eq!(
            column(&db, "t16", "checked_for").as_deref(),
            Some("2026-11-16T06:16:00Z")
        );
        for id in ["t15", "t06", "t01"] {
            assert_eq!(column(&db, id, "checked_for"), None, "{id}");
        }
    }

    fn far_future() -> Instant {
        Instant::now() + std::time::Duration::from_secs(3600)
    }

    const READ_AT: &str = "2026-11-20T00:00:00Z";

    fn ref_with(updated_at: &str, anchor: Option<&str>) -> ThreadRef {
        ThreadRef {
            updated_at: updated_at.to_owned(),
            anchor: anchor.map(str::to_owned),
            ..thread_ref(SubjectType::Issue, Some(7))
        }
    }

    #[test]
    fn should_take_the_full_check_only_for_a_thread_updated_after_its_anchor() {
        let cases = [
            ("null anchor", "2026-11-16T06:00:00Z", None, true),
            (
                "updated after the anchor",
                "2026-11-21T00:00:00Z",
                Some(READ_AT),
                true,
            ),
            (
                "updated a second after the anchor in another notation",
                "2026-11-20T00:00:01+00:00",
                Some(READ_AT),
                true,
            ),
            ("read thread", "2026-11-16T06:00:00Z", Some(READ_AT), false),
            ("updated at the anchor", READ_AT, Some(READ_AT), false),
        ];
        for (name, updated_at, anchor, expected) in cases {
            assert_eq!(
                ref_with(updated_at, anchor).needs_events(),
                expected,
                "case {name}"
            );
        }
    }

    #[test]
    fn should_select_the_unread_since_anchor_before_the_last_read_time() {
        let (_dir, conn) = temp_db();
        insert(
            &conn,
            &Row {
                last_read_at: Some(READ_AT),
                ..Row::issue("both", "2026-11-16T06:00:00Z")
            },
        );
        insert(&conn, &Row::issue("never", "2026-11-16T05:00:00Z"));
        conn.execute(
            "UPDATE thread SET unread_since = '2026-11-10T00:00:00Z' WHERE id = 'both'",
            [],
        )
        .unwrap();

        let batch = next_batch(&conn, 25).unwrap();

        assert_eq!(batch[0].anchor.as_deref(), Some("2026-11-10T00:00:00Z"));
        assert_eq!(batch[1].anchor, None);
    }

    fn state_subject(
        typename: &str,
        author: bool,
        state: &str,
        reason: Value,
        draft: bool,
    ) -> Value {
        let mut subject = json!({
            "__typename": typename, "viewerDidAuthor": author, "state": state,
        });
        if typename == "PullRequest" {
            subject["isDraft"] = json!(draft);
        } else {
            subject["stateReason"] = reason;
        }
        subject
    }

    fn state_answer(subject: Value) -> AliasAnswer {
        AliasAnswer::Value(json!({"issueOrPullRequest": subject}))
    }

    fn state_mock<F>(answer: F) -> Mock
    where
        F: Fn(i64) -> AliasAnswer + Send + Sync + 'static,
    {
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(json!({"operationName": "StateBatch"})))
            .respond_with(BatchResponder {
                answer,
                remaining: 4000,
            })
    }

    /// Inserts `count` issues numbered from 1 that were read after their last update.
    fn insert_read_issues(conn: &Connection, count: i64) {
        insert_issues(conn, count);
        conn.execute("UPDATE thread SET last_read_at = ?1", params![READ_AT])
            .unwrap();
    }

    async fn run_with(server: &MockServer, db: &ClosableDb) -> CheckRun {
        run_checks(
            &mock_client(&server.uri()),
            &SecretString::from(TOKEN),
            db,
            &AtomicBool::new(false),
            &ctx(&[]),
            far_future(),
            &mut CheckFailures::default(),
        )
        .await
    }

    async fn operations(server: &MockServer) -> Vec<String> {
        server
            .received_requests()
            .await
            .unwrap()
            .iter()
            .map(|request| {
                let body: Value = serde_json::from_slice(&request.body).unwrap();
                body["operationName"].as_str().unwrap().to_owned()
            })
            .collect()
    }

    #[tokio::test]
    async fn should_send_a_read_thread_in_a_state_request_and_an_unread_thread_in_an_activity_request()
     {
        let server = MockServer::start().await;
        state_mock(|_| state_answer(state_subject("Issue", false, "OPEN", Value::Null, false)))
            .mount(&server)
            .await;
        batch_mock(|_| open_issue_answer(), 4000)
            .mount(&server)
            .await;
        let (_dir, conn) = temp_db();
        insert_issues(&conn, 3);
        conn.execute(
            "UPDATE thread SET last_read_at = ?1 WHERE id IN ('t01', 't02')",
            params![READ_AT],
        )
        .unwrap();
        let db = shared_db(conn);

        let run = run_with(&server, &db).await;

        assert!(run.error.is_none());
        let requests = server.received_requests().await.unwrap();
        let by_operation = |name: &str| -> Vec<Vec<i64>> {
            requests
                .iter()
                .filter(|request| {
                    let body: Value = serde_json::from_slice(&request.body).unwrap();
                    body["operationName"] == name
                })
                .map(batch_numbers)
                .collect()
        };
        assert_eq!(by_operation("ActivityBatch"), [[3]]);
        assert_eq!(by_operation("StateBatch"), [[2, 1]]);
    }

    #[tokio::test]
    async fn should_send_a_read_thread_with_activity_after_its_unread_since_in_an_activity_request_after_a_requeue()
     {
        let server = MockServer::start().await;
        mount_operation(
            &server,
            "ActivityBatch",
            open_issue(json!([comment("hey @mockuser", "2026-11-11T00:00:00Z")])),
        )
        .await;
        let (_dir, conn) = temp_db();
        // Read in the app at READ_AT, then marked unread: the old read time moved to `unread_since`.
        // GitHub's own `updated_at` falls between the two.
        insert(
            &conn,
            &Row {
                checked_for: Some("2026-11-11T12:00:00Z"),
                last_read_at: Some(READ_AT),
                ..Row::issue("1", "2026-11-11T12:00:00Z")
            },
        );
        conn.execute(
            "UPDATE thread SET unread_since = '2026-11-10T00:00:00Z'",
            [],
        )
        .unwrap();
        threads::requeue_all(&conn).unwrap();
        let db = shared_db(conn);

        let run = run_with(&server, &db).await;

        assert!(run.error.is_none());
        assert_eq!(operations(&server).await, ["ActivityBatch"]);
        assert_eq!(attention(&db, "1").as_deref(), Some("mention"));
    }

    #[tokio::test]
    async fn should_apply_rules_to_a_read_thread_with_a_full_check_only_for_an_open_match() {
        use crate::dto::AutoDoneFilterGroup::People;
        use crate::dto::AutoDoneFilterStatus::{New, Open};
        use crate::dto::AutoDoneFilterType::Issue;

        const BEFORE_UPDATE: &str = "2026-10-01T00:00:00Z";
        const AFTER_UPDATE: &str = "2026-11-17T00:00:00Z";
        // Both older than READ_AT, so the user has read them.
        let mention = || json!([comment("hey @mockuser", "2026-11-12T00:00:00Z")]);
        let assigned = json!([{"__typename": "AssignedEvent", "id": "AE_1",
            "createdAt": "2026-11-12T00:00:00Z",
            "assignee": {"__typename": "User", "login": "mockuser"}}]);
        let reply = json!([comment("thanks", "2026-11-12T00:00:00Z")]);
        /// A mention the store holds, and whether the user cleared it.
        struct Cleared(bool);
        // (name, rule, turned on at, events on GitHub, stored mention, gets a full check, Done)
        let cases = [
            (
                "closed",
                YOUR_ISSUE_CLOSED,
                BEFORE_UPDATE,
                json!([]),
                None,
                false,
                true,
            ),
            (
                "no activity since the rule",
                YOUR_ISSUE_CLOSED,
                AFTER_UPDATE,
                json!([]),
                None,
                false,
                false,
            ),
            (
                "no rule matches",
                OTHER_ISSUE_CLOSED,
                BEFORE_UPDATE,
                json!([]),
                None,
                false,
                false,
            ),
            (
                "closed with a mention read on GitHub first",
                YOUR_ISSUE_CLOSED,
                BEFORE_UPDATE,
                mention(),
                None,
                false,
                true,
            ),
            (
                "closed with a mention in Need attention",
                YOUR_ISSUE_CLOSED,
                BEFORE_UPDATE,
                mention(),
                Some(Cleared(false)),
                false,
                false,
            ),
            (
                "closed with a mention the user cleared",
                YOUR_ISSUE_CLOSED,
                BEFORE_UPDATE,
                mention(),
                Some(Cleared(true)),
                false,
                true,
            ),
            (
                "opened with a reply",
                (People, Issue, Open),
                BEFORE_UPDATE,
                reply.clone(),
                None,
                true,
                true,
            ),
            (
                "open with a mention read on GitHub first",
                (People, Issue, Open),
                BEFORE_UPDATE,
                mention(),
                None,
                true,
                false,
            ),
            (
                "open with a mention the user cleared",
                (People, Issue, Open),
                BEFORE_UPDATE,
                mention(),
                Some(Cleared(true)),
                true,
                true,
            ),
            (
                "open and assigned to the user",
                (People, Issue, Open),
                BEFORE_UPDATE,
                assigned,
                None,
                true,
                false,
            ),
            (
                "open with no reply, for the status that needs one",
                (People, Issue, Open),
                BEFORE_UPDATE,
                json!([]),
                None,
                true,
                false,
            ),
            (
                "newly opened",
                (People, Issue, New),
                BEFORE_UPDATE,
                json!([]),
                None,
                true,
                true,
            ),
            (
                "newly opened with a reply",
                (People, Issue, New),
                BEFORE_UPDATE,
                reply,
                None,
                true,
                false,
            ),
        ];
        for (name, rule, enabled_at, events, stored, full, done) in cases {
            let state = if rule.2 == Open || rule.2 == New {
                "OPEN"
            } else {
                "CLOSED"
            };
            // Someone else opened the open one, so the rule for others' closed issues never matches.
            let own = state == "CLOSED";
            let server = MockServer::start().await;
            state_mock(move |_| {
                state_answer(state_subject("Issue", own, state, Value::Null, false))
            })
            .mount(&server)
            .await;
            let issue = subject("Issue", own, state, Value::Null, events);
            mount_operation(&server, "ActivityBatch", issue_response(issue, 4000)).await;
            let (_dir, conn) = temp_db();
            insert_read_issues(&conn, 1);
            // The state check finds nothing new, so only a queued Done can change the inbox.
            conn.execute(
                "UPDATE thread SET subject_state = ?1, is_author = ?2, activity_at = updated_at",
                params![state.to_lowercase(), own],
            )
            .unwrap();
            add_auto_done_rule(&conn, rule, enabled_at.parse().unwrap());
            if let Some(Cleared(cleared)) = stored {
                let event = NewAttentionEvent {
                    event_id: "IC_2026-11-12T00:00:00Z".to_owned(),
                    category: AttentionCategory::Mention,
                    created_at: "2026-11-12T00:00:00Z".to_owned(),
                    fragment: None,
                    teams: Vec::new(),
                };
                attention_events::insert_new(&conn, "t01", &[event]).unwrap();
                if cleared {
                    attention_events::clear(&conn, "t01", None).unwrap();
                }
            }
            let db = shared_db(conn);

            let run = run_with(&server, &db).await;

            assert!(run.error.is_none(), "{name}");
            let sent: &[&str] = if full {
                &["StateBatch", "ActivityBatch"]
            } else {
                &["StateBatch"]
            };
            assert_eq!(operations(&server).await, sent, "{name}");
            assert_eq!(queued_done(&db, "t01"), done, "{name}");
            if done {
                assert!(run.changed, "{name}");
            }
            assert_eq!(
                queued_count(lock_db(&db).as_ref().unwrap()).unwrap(),
                0,
                "{name}"
            );
        }
    }

    #[tokio::test]
    async fn should_keep_a_read_thread_queued_when_the_full_check_for_a_rule_fails() {
        let server = MockServer::start().await;
        state_mock(|_| state_answer(state_subject("Issue", false, "OPEN", Value::Null, false)))
            .mount(&server)
            .await;
        mount_operation(&server, "ActivityBatch", ResponseTemplate::new(502)).await;
        let (_dir, conn) = temp_db();
        insert_read_issues(&conn, 1);
        add_auto_done_rule(
            &conn,
            (
                crate::dto::AutoDoneFilterGroup::People,
                crate::dto::AutoDoneFilterType::Issue,
                crate::dto::AutoDoneFilterStatus::Open,
            ),
            OPENED_AT.parse().unwrap(),
        );
        let db = shared_db(conn);

        run_with(&server, &db).await;

        assert!(!queued_done(&db, "t01"));
        assert_eq!(queued_count(lock_db(&db).as_ref().unwrap()).unwrap(), 1);
    }

    #[tokio::test]
    async fn should_store_the_state_fields_and_keep_events_and_the_latest_comment_after_a_state_check()
     {
        let server = MockServer::start().await;
        state_mock(|_| {
            state_answer(state_subject(
                "Issue",
                true,
                "CLOSED",
                json!("NOT_PLANNED"),
                false,
            ))
        })
        .mount(&server)
        .await;
        let (_dir, conn) = temp_db();
        insert_read_issues(&conn, 1);
        conn.execute(
            "UPDATE thread SET latest_comment_body = 'kept', is_draft = 1, is_author = 0,
                subject_state = 'open', first_new_fragment = 'issuecomment-1',
                first_new_anchor = '2026-11-01T00:00:00Z'",
            [],
        )
        .unwrap();
        attention_events::insert_new(
            &conn,
            "t01",
            &[NewAttentionEvent {
                event_id: "IC_1".to_owned(),
                category: crate::dto::AttentionCategory::Mention,
                created_at: "2026-11-01T00:00:00Z".to_owned(),
                fragment: None,
                teams: Vec::new(),
            }],
        )
        .unwrap();
        let db = shared_db(conn);

        let run = run_with(&server, &db).await;

        assert!(run.error.is_none());
        assert!(run.changed);
        assert_eq!(
            column(&db, "t01", "CAST(is_author AS TEXT)").as_deref(),
            Some("1")
        );
        assert_eq!(
            column(&db, "t01", "subject_state").as_deref(),
            Some("closed")
        );
        assert_eq!(
            column(&db, "t01", "close_reason").as_deref(),
            Some("not-planned")
        );
        assert_eq!(
            column(&db, "t01", "CAST(is_draft AS TEXT)").as_deref(),
            Some("0")
        );
        assert_eq!(
            column(&db, "t01", "checked_for").as_deref(),
            Some("2026-11-16T06:01:00Z")
        );
        assert_eq!(
            column(&db, "t01", "latest_comment_body").as_deref(),
            Some("kept")
        );
        assert_eq!(
            column(&db, "t01", "first_new_fragment").as_deref(),
            Some("issuecomment-1")
        );
        assert_eq!(
            column(&db, "t01", "first_new_anchor").as_deref(),
            Some("2026-11-01T00:00:00Z")
        );
        assert_eq!(events(&db, "t01"), [pair("IC_1", "mention")]);
    }

    #[tokio::test]
    async fn should_store_is_draft_false_for_a_closed_draft_after_a_state_check() {
        let server = MockServer::start().await;
        state_mock(|_| {
            state_answer(state_subject(
                "PullRequest",
                true,
                "CLOSED",
                Value::Null,
                true,
            ))
        })
        .mount(&server)
        .await;
        let (_dir, conn) = temp_db();
        insert_read_issues(&conn, 1);
        conn.execute("UPDATE thread SET is_draft = 1", []).unwrap();
        let db = shared_db(conn);

        run_with(&server, &db).await;

        assert_eq!(
            column(&db, "t01", "CAST(is_draft AS TEXT)").as_deref(),
            Some("0")
        );
        assert_eq!(
            column(&db, "t01", "subject_state").as_deref(),
            Some("closed")
        );
    }

    #[tokio::test]
    async fn should_report_a_change_when_a_state_checked_pull_request_turns_merged() {
        let server = MockServer::start().await;
        state_mock(|_| {
            state_answer(state_subject(
                "PullRequest",
                true,
                "MERGED",
                Value::Null,
                false,
            ))
        })
        .mount(&server)
        .await;
        let (_dir, conn) = temp_db();
        insert_read_issues(&conn, 1);
        conn.execute(
            "UPDATE thread SET subject_state = 'open', is_author = 1",
            [],
        )
        .unwrap();
        let db = shared_db(conn);

        let run = run_with(&server, &db).await;

        assert!(run.changed);
        assert_eq!(
            column(&db, "t01", "subject_state").as_deref(),
            Some("merged")
        );

        let rerun = run_with(&server, &db).await;
        assert!(!rerun.changed);
    }

    #[tokio::test]
    async fn should_mark_only_the_thread_with_a_per_alias_error_checked_in_a_state_check() {
        let server = MockServer::start().await;
        state_mock(|number| {
            if number == 1 {
                AliasAnswer::Error("NOT_FOUND")
            } else {
                state_answer(state_subject(
                    "Issue",
                    false,
                    "CLOSED",
                    json!("COMPLETED"),
                    false,
                ))
            }
        })
        .mount(&server)
        .await;
        let (_dir, conn) = temp_db();
        insert_read_issues(&conn, 2);
        conn.execute("UPDATE thread SET subject_state = 'open'", [])
            .unwrap();
        let db = shared_db(conn);

        let run = run_with(&server, &db).await;

        assert!(run.error.is_none());
        assert_eq!(
            column(&db, "t01", "checked_for").as_deref(),
            Some("2026-11-16T06:01:00Z")
        );
        assert_eq!(column(&db, "t01", "subject_state").as_deref(), Some("open"));
        assert_eq!(
            column(&db, "t02", "subject_state").as_deref(),
            Some("closed")
        );
    }

    /// Answers the Nth `StateBatch` request with what `remaining_after(N)` gives as the budget left,
    /// or a `401` for `None`.
    struct Sequenced<F> {
        calls: std::sync::atomic::AtomicUsize,
        remaining_after: F,
    }

    impl<F: Fn(usize) -> Option<i64> + Send + Sync> wiremock::Respond for Sequenced<F> {
        fn respond(&self, request: &wiremock::Request) -> ResponseTemplate {
            let call = self.calls.fetch_add(1, Ordering::SeqCst);
            match (self.remaining_after)(call) {
                Some(remaining) => BatchResponder {
                    answer: |_| {
                        state_answer(state_subject("Issue", false, "OPEN", Value::Null, false))
                    },
                    remaining,
                }
                .respond(request),
                None => {
                    ResponseTemplate::new(401).set_body_json(json!({"message": "Bad credentials"}))
                }
            }
        }
    }

    async fn mount_sequenced(
        server: &MockServer,
        remaining_after: impl Fn(usize) -> Option<i64> + Send + Sync + 'static,
    ) {
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(json!({"operationName": "StateBatch"})))
            .respond_with(Sequenced {
                calls: std::sync::atomic::AtomicUsize::new(0),
                remaining_after,
            })
            .mount(server)
            .await;
    }

    /// Inserts `count` read issues numbered from 1, newest first by number.
    fn insert_many_read(conn: &Connection, count: i64) {
        for number in 1..=count {
            let id = format!("t{number:04}");
            let updated_at = format!("2026-11-16T{:02}:{:02}:00Z", number / 60, number % 60);
            insert(
                conn,
                &Row {
                    number: Some(number),
                    last_read_at: Some(READ_AT),
                    ..Row::issue(&id, &updated_at)
                },
            );
        }
    }

    fn unchecked(db: &ClosableDb) -> i64 {
        lock_db(db)
            .as_ref()
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM thread WHERE checked_for IS NOT updated_at",
                [],
                |r| r.get(0),
            )
            .unwrap()
    }

    #[tokio::test]
    async fn should_drain_a_queue_larger_than_one_round_in_one_run() {
        let server = MockServer::start().await;
        mount_sequenced(&server, |_| Some(4000)).await;
        let (_dir, conn) = temp_db();
        insert_many_read(&conn, 250);
        let db = shared_db(conn);

        let run = run_with(&server, &db).await;

        assert!(run.error.is_none());
        let sizes: Vec<usize> = activity_requests(&server)
            .await
            .iter()
            .map(Vec::len)
            .collect();
        assert_eq!(sizes, [100, 100, 50]);
        assert_eq!(unchecked(&db), 0);
    }

    #[tokio::test]
    async fn should_stop_the_run_below_the_minimum_budget() {
        let server = MockServer::start().await;
        mount_sequenced(&server, |_| Some(MIN_BUDGET - 1)).await;
        let (_dir, conn) = temp_db();
        insert_many_read(&conn, 250);
        let db = shared_db(conn);

        let run = run_with(&server, &db).await;

        assert!(run.error.is_none());
        assert_eq!(run.stop, Some(CheckStop::BudgetLow));
        assert_eq!(activity_requests(&server).await.len(), 1);
        assert_eq!(unchecked(&db), 150);
    }

    #[tokio::test]
    async fn should_stop_at_the_point_ceiling_and_continue_from_the_newest_unchecked_thread() {
        let server = MockServer::start().await;
        mount_sequenced(&server, |call| {
            Some(4000 - 300 * i64::try_from(call + 1).unwrap())
        })
        .await;
        let (_dir, conn) = temp_db();
        insert_many_read(&conn, 350);
        let db = shared_db(conn);

        let run = run_with(&server, &db).await;

        // 300 points spent after the first response's 3700: the third response reads 3100, a drop of 600.
        assert!(run.error.is_none());
        assert_eq!(run.stop, Some(CheckStop::RunBudget));
        assert_eq!(activity_requests(&server).await.len(), 3);
        assert_eq!(unchecked(&db), 50);

        let next = run_with(&server, &db).await;
        assert_eq!(next.stop, None);

        let requests = activity_requests(&server).await;
        assert_eq!(requests.len(), 4);
        assert_eq!(requests[3], (1..=50).rev().collect::<Vec<i64>>());
        assert_eq!(unchecked(&db), 0);
    }

    #[tokio::test]
    async fn should_send_exactly_one_request_when_the_deadline_has_passed() {
        let server = MockServer::start().await;
        mount_sequenced(&server, |_| Some(4000)).await;
        let (_dir, conn) = temp_db();
        insert_many_read(&conn, 250);
        let db = shared_db(conn);

        let run = run_checks(
            &mock_client(&server.uri()),
            &SecretString::from(TOKEN),
            &db,
            &AtomicBool::new(false),
            &ctx(&[]),
            Instant::now(),
            &mut CheckFailures::default(),
        )
        .await;

        assert!(run.error.is_none());
        assert_eq!(run.stop, Some(CheckStop::Deadline));
        assert_eq!(activity_requests(&server).await.len(), 1);
        assert_eq!(unchecked(&db), 150);
    }

    #[tokio::test]
    async fn should_end_the_run_with_stopped_before_the_next_request() {
        let server = MockServer::start().await;
        let stopped = std::sync::Arc::new(AtomicBool::new(false));
        let flag = std::sync::Arc::clone(&stopped);
        state_mock(move |_| {
            flag.store(true, Ordering::SeqCst);
            state_answer(state_subject("Issue", false, "OPEN", Value::Null, false))
        })
        .mount(&server)
        .await;
        let (_dir, conn) = temp_db();
        insert_many_read(&conn, 250);
        let db = shared_db(conn);

        let run = run_checks(
            &mock_client(&server.uri()),
            &SecretString::from(TOKEN),
            &db,
            &stopped,
            &ctx(&[]),
            far_future(),
            &mut CheckFailures::default(),
        )
        .await;

        assert!(matches!(run.error, Some(CheckError::Stopped)));
        assert_eq!(activity_requests(&server).await.len(), 1);
    }

    #[tokio::test]
    async fn should_end_the_run_on_an_outer_request_error_and_keep_earlier_stores() {
        let server = MockServer::start().await;
        mount_sequenced(&server, |call| (call == 0).then_some(4000)).await;
        let (_dir, conn) = temp_db();
        insert_many_read(&conn, 150);
        conn.execute("UPDATE thread SET subject_state = 'closed'", [])
            .unwrap();
        let db = shared_db(conn);

        let run = run_with(&server, &db).await;

        assert!(matches!(
            run.error,
            Some(CheckError::Request(RequestError::Unauthorized))
        ));
        assert!(run.changed);
        assert_eq!(activity_requests(&server).await.len(), 2);
        assert_eq!(unchecked(&db), 50);
    }

    #[tokio::test]
    async fn should_send_nothing_when_the_queue_is_empty() {
        let server = MockServer::start().await;
        let (_dir, conn) = temp_db();
        let db = shared_db(conn);

        let run = run_with(&server, &db).await;

        assert!(run.error.is_none());
        assert!(!run.changed);
        assert!(server.received_requests().await.unwrap().is_empty());
    }

    const LAST_READ_AT: &str = "2026-11-10T00:00:00Z";
    const EARLIER_ACTIVITY: &str = "2026-11-09T00:00:00Z";
    const CHECKED_AT: &str = "2026-11-16T06:00:00Z";

    /// A live issue read at `LAST_READ_AT` whose last real update was at `EARLIER_ACTIVITY`, queued at
    /// `CHECKED_AT`.
    fn read_issue_db() -> (tempfile::TempDir, Connection) {
        let (dir, conn) = temp_db();
        insert(
            &conn,
            &Row {
                last_read_at: Some(LAST_READ_AT),
                ..Row::issue("1", CHECKED_AT)
            },
        );
        conn.execute(
            "UPDATE thread SET activity_at = ?1",
            params![EARLIER_ACTIVITY],
        )
        .unwrap();
        (dir, conn)
    }

    fn checked_facts(events: Vec<ActivityEvent>, window_start: Option<&str>) -> ActivityFacts {
        ActivityFacts {
            is_author: false,
            bot: None,
            author: None,
            can_write_base: false,
            state: Some(SubjectState::Open),
            is_draft: false,
            close_reason: None,
            head_branch_exists: None,
            head_branch_deletable: None,
            head_oid: None,
            labels: None,
            head_commit: None,
            events: [vec![opening("opening")], events].concat(),
            window_start: window_start.map(str::to_owned),
            latest_comment_body: None,
        }
    }

    fn plain_comment(id: &str, created_at: &str) -> ActivityEvent {
        ActivityEvent::Comment {
            actor: None,
            id: id.to_owned(),
            body: "hi".to_owned(),
            created_at: created_at.to_owned(),
            url: None,
            by_bot: false,
            in_review: false,
        }
    }

    /// Checks the only queued thread with `facts` and returns whether the check reported a change.
    fn check_with(conn: &Connection, facts: &ActivityFacts) -> bool {
        let thread = next_batch(conn, 1).unwrap().pop().unwrap();
        store_facts(conn, &ctx(&[]), &thread, facts)
            .unwrap()
            .changed
    }

    fn thread_text(conn: &Connection, column: &str) -> Option<String> {
        conn.query_row(
            &format!("SELECT {column} FROM thread WHERE id = '1'"),
            [],
            |row| row.get(0),
        )
        .unwrap()
    }

    /// `(event_id, kind, created_at)` of the thread's update events.
    fn update_rows(conn: &Connection) -> Vec<(String, String, String)> {
        conn.prepare("SELECT event_id, kind, created_at FROM update_event ORDER BY event_id")
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    }

    fn update_row(event_id: &str, kind: &str, created_at: &str) -> (String, String, String) {
        (event_id.to_owned(), kind.to_owned(), created_at.to_owned())
    }

    #[test]
    fn should_move_activity_at_only_for_a_real_update_or_a_window_that_may_hide_one() {
        // (case, events after the opening post, window start, activity_at afterward)
        let cases = [
            ("label change only", vec![], None, EARLIER_ACTIVITY),
            (
                "new comment",
                vec![plain_comment("IC_new", "2026-11-12T00:00:00Z")],
                None,
                CHECKED_AT,
            ),
            (
                "comment before the read",
                vec![plain_comment("IC_old", "2026-11-05T00:00:00Z")],
                None,
                EARLIER_ACTIVITY,
            ),
            (
                "window starts after the read",
                vec![],
                Some("2026-11-12T00:00:00Z"),
                CHECKED_AT,
            ),
            (
                "long thread whose window reaches back past the read",
                vec![],
                Some("2026-11-05T00:00:00Z"),
                EARLIER_ACTIVITY,
            ),
        ];
        for (name, events, window_start, activity_at) in cases {
            let (_dir, conn) = read_issue_db();
            check_with(&conn, &checked_facts(events, window_start));
            assert_eq!(
                thread_text(&conn, "activity_at").as_deref(),
                Some(activity_at),
                "{name}"
            );
        }
    }

    #[test]
    fn should_leave_activity_at_when_a_recheck_finds_only_an_update_it_already_stored() {
        let (_dir, conn) = read_issue_db();
        let facts = checked_facts(vec![plain_comment("IC_new", "2026-11-12T00:00:00Z")], None);
        check_with(&conn, &facts);
        assert_eq!(
            thread_text(&conn, "activity_at").as_deref(),
            Some(CHECKED_AT)
        );

        conn.execute("UPDATE thread SET updated_at = '2026-11-17T00:00:00Z'", [])
            .unwrap();
        check_with(&conn, &facts);

        assert_eq!(
            thread_text(&conn, "activity_at").as_deref(),
            Some(CHECKED_AT)
        );
    }

    #[test]
    fn should_record_the_kind_of_each_new_update_event() {
        let (_dir, conn) = read_issue_db();
        let facts = checked_facts(
            vec![
                plain_comment("IC_old", "2026-11-05T00:00:00Z"),
                plain_comment("IC_new", "2026-11-12T00:00:00Z"),
                ActivityEvent::Review {
                    actor: None,
                    id: "PRR_1".to_owned(),
                    url: None,
                    created_at: "2026-11-13T00:00:00Z".to_owned(),
                    by_bot: false,
                    state: ReviewState::Approved,
                    body: String::new(),
                },
                ActivityEvent::Assigned {
                    actor: None,
                    id: "AE_1".to_owned(),
                    user_login: Some("someone".to_owned()),
                    created_at: "2026-11-14T00:00:00Z".to_owned(),
                },
            ],
            None,
        );

        check_with(&conn, &facts);

        assert_eq!(
            update_rows(&conn),
            [
                update_row("IC_new", "commented", "2026-11-12T00:00:00Z"),
                update_row("PRR_1", "approved", "2026-11-13T00:00:00Z"),
            ]
        );
    }

    #[test]
    fn should_leave_a_read_thread_as_it_is_when_the_user_did_everything_new() {
        const AFTER_READ: &str = "2026-11-12T00:00:00Z";
        for (actor, is_new) in [("MockUser", false), ("someone", true)] {
            let by = || Some(actor.to_owned());
            let cases = [
                (
                    "comment",
                    ActivityEvent::Comment {
                        id: "E_1".to_owned(),
                        actor: by(),
                        body: "hi @mock-org/frontend".to_owned(),
                        created_at: AFTER_READ.to_owned(),
                        url: Some("https://github.com/o/r/issues/7#issuecomment-1".to_owned()),
                        by_bot: false,
                        in_review: false,
                    },
                ),
                (
                    "review",
                    ActivityEvent::Review {
                        id: "E_1".to_owned(),
                        actor: by(),
                        url: None,
                        created_at: AFTER_READ.to_owned(),
                        by_bot: false,
                        state: ReviewState::Approved,
                        body: String::new(),
                    },
                ),
                (
                    "close",
                    ActivityEvent::StateChanged {
                        id: "E_1".to_owned(),
                        actor: by(),
                        created_at: AFTER_READ.to_owned(),
                        to: crate::classify::StateChange::Closed,
                    },
                ),
                (
                    "assignment to the user",
                    ActivityEvent::Assigned {
                        id: "E_1".to_owned(),
                        actor: by(),
                        user_login: Some("mockuser".to_owned()),
                        created_at: AFTER_READ.to_owned(),
                    },
                ),
            ];
            for (name, event) in cases {
                let (_dir, conn) = read_issue_db();
                let thread = next_batch(&conn, 1).unwrap().pop().unwrap();
                let teams = ["mock-org/frontend".to_owned()];

                store_facts(
                    &conn,
                    &ctx(&teams),
                    &thread,
                    &checked_facts(vec![event], None),
                )
                .unwrap();

                let listed = &threads::list_for_ui(&conn).unwrap()[0];
                assert_eq!(listed.unread, is_new, "{name} by {actor}: unread");
                assert_eq!(
                    update_rows(&conn).len(),
                    usize::from(is_new),
                    "{name} by {actor}: updates"
                );
                let expected = if is_new { CHECKED_AT } else { EARLIER_ACTIVITY };
                assert_eq!(listed.activity_at, expected, "{name} by {actor}: activity");
                let asks = is_new && matches!(name, "comment" | "assignment to the user");
                assert_eq!(
                    listed.attention.len(),
                    usize::from(asks),
                    "{name} by {actor}: attention"
                );
                let links = is_new && name == "comment";
                assert_eq!(
                    thread_text(&conn, "first_new_fragment").is_some(),
                    links,
                    "{name} by {actor}: link"
                );
            }
        }
    }

    #[test]
    fn should_remove_a_stored_update_the_user_caused_and_keep_the_thread_marked_unread() {
        let (_dir, conn) = read_issue_db();
        let stored = |id: &str, created_at: &str| NewUpdateEvent {
            event_id: id.to_owned(),
            kind: UpdateKind::Commented,
            created_at: created_at.to_owned(),
            before_oid: None,
        };
        let (own_at, other_at) = ("2026-11-12T00:00:00Z", "2026-11-13T00:00:00Z");
        update_events::insert_new(
            &conn,
            "1",
            &[stored("own", own_at), stored("other", other_at)],
        )
        .unwrap();
        threads::set_local_unread(&conn, &["1".to_owned()], true).unwrap();
        let mut own = plain_comment("own", own_at);
        if let ActivityEvent::Comment { actor, .. } = &mut own {
            *actor = Some("MockUser".to_owned());
        }

        let changed = check_with(
            &conn,
            &checked_facts(vec![own, plain_comment("other", other_at)], None),
        );

        assert!(changed);
        assert!(is_unread(&conn));
        assert_eq!(
            update_rows(&conn),
            [update_row("other", "commented", other_at)]
        );
    }

    #[test]
    fn should_record_a_push_by_someone_else_when_the_known_head_commit_changed() {
        // (case, stored head, author of the new head, its commit date, push created_at)
        let cases = [
            (
                "someone else pushed",
                Some("aaa"),
                Some("someone"),
                "2026-11-12T00:00:00Z",
                Some("2026-11-12T00:00:00Z"),
            ),
            (
                "commit made before the read, pushed after",
                Some("aaa"),
                Some("someone"),
                "2026-11-05T00:00:00Z",
                Some(CHECKED_AT),
            ),
            (
                "author without a GitHub account",
                Some("aaa"),
                None,
                "2026-11-12T00:00:00Z",
                Some("2026-11-12T00:00:00Z"),
            ),
            (
                "previous head unknown",
                None,
                Some("someone"),
                "2026-11-12T00:00:00Z",
                None,
            ),
            (
                "the user pushed",
                Some("aaa"),
                Some("MockUser"),
                "2026-11-12T00:00:00Z",
                None,
            ),
            (
                "head unchanged",
                Some("bbb"),
                Some("someone"),
                "2026-11-12T00:00:00Z",
                None,
            ),
        ];
        for (name, stored_head, author, committed_at, pushed_at) in cases {
            let (_dir, conn) = read_issue_db();
            conn.execute(
                "UPDATE thread SET subject_type = 'PullRequest', head_oid = ?1",
                params![stored_head],
            )
            .unwrap();
            let facts = ActivityFacts {
                head_oid: Some("bbb".to_owned()),
                head_commit: Some(HeadCommit {
                    committed_at: committed_at.to_owned(),
                    author_login: author.map(str::to_owned),
                }),
                ..checked_facts(vec![], None)
            };

            check_with(&conn, &facts);

            let expected: Vec<_> = pushed_at
                .map(|at| update_row("push:bbb", "pushed", at))
                .into_iter()
                .collect();
            assert_eq!(update_rows(&conn), expected, "{name}");
            let before = conn
                .prepare("SELECT before_oid FROM update_event")
                .unwrap()
                .query_map([], |row| row.get::<_, Option<String>>(0))
                .unwrap()
                .collect::<rusqlite::Result<Vec<_>>>()
                .unwrap();
            let expected: Vec<_> = pushed_at
                .map(|_| stored_head.map(str::to_owned))
                .into_iter()
                .collect();
            assert_eq!(before, expected, "{name}");
            let activity_at = if pushed_at.is_some() {
                CHECKED_AT
            } else {
                EARLIER_ACTIVITY
            };
            assert_eq!(
                thread_text(&conn, "activity_at").as_deref(),
                Some(activity_at),
                "{name}"
            );
            assert_eq!(
                thread_text(&conn, "head_oid").as_deref(),
                Some("bbb"),
                "{name}"
            );
        }
    }

    #[test]
    fn should_fill_an_empty_activity_at_on_a_state_check_or_a_check_with_only_housekeeping() {
        let (_dir, conn) = read_issue_db();
        conn.execute("UPDATE thread SET activity_at = NULL", [])
            .unwrap();
        assert!(check_with(&conn, &checked_facts(vec![], None)));
        assert_eq!(
            thread_text(&conn, "activity_at").as_deref(),
            Some(CHECKED_AT)
        );

        let (_dir, conn) = read_issue_db();
        conn.execute(
            "UPDATE thread SET activity_at = NULL, subject_type = 'PullRequest'",
            [],
        )
        .unwrap();
        let thread = next_batch(&conn, 1).unwrap().pop().unwrap();
        let facts = StateFacts {
            is_author: false,
            bot: None,
            author: None,
            can_write_base: false,
            state: Some(SubjectState::Open),
            close_reason: None,
            is_draft: false,
            head_branch_exists: None,
            head_branch_deletable: None,
            head_oid: Some("abc".to_owned()),
            labels: None,
        };
        store_state(&conn, &thread, &facts).unwrap();
        assert_eq!(
            thread_text(&conn, "activity_at").as_deref(),
            Some(CHECKED_AT)
        );
        assert_eq!(thread_text(&conn, "head_oid").as_deref(), Some("abc"));
    }

    fn pr_notification(updated_at: &str) -> crate::github::notification::Notification {
        serde_json::from_value(json!({
            "id": "1", "unread": true, "reason": "subscribed", "updated_at": updated_at,
            "last_read_at": LAST_READ_AT,
            "subject": {
                "title": "Title", "url": "https://api.github.com/repos/o/r/pulls/7",
                "latest_comment_url": null, "type": "PullRequest"
            },
            "repository": {
                "name": "r", "full_name": "o/r", "private": false,
                "html_url": "https://github.com/o/r",
                "owner": {"login": "o", "avatar_url": "https://avatars.githubusercontent.com/u/1?v=4", "type": "Organization"}
            }
        }))
        .unwrap()
    }

    /// Applies one `all=true` page holding the pull request at `updated_at`, and returns `new_ids`.
    fn poll(conn: &mut Connection, updated_at: &str) -> Vec<String> {
        let tx = conn.transaction().unwrap();
        let outcome =
            super::super::apply::apply_page(&tx, &ctx(&[]), &[pr_notification(updated_at)], None)
                .unwrap();
        tx.commit().unwrap();
        outcome.new_ids
    }

    #[test]
    fn should_bring_back_a_done_pull_request_only_when_its_check_finds_a_real_update() {
        let stored = plain_comment("IC_stored", "2026-11-11T00:00:00Z");
        // (case, events after the opening post, back in the inbox)
        let cases = [
            ("housekeeping", vec![], false),
            (
                "a comment the live check stored",
                vec![stored.clone()],
                false,
            ),
            (
                "new comment",
                vec![plain_comment("IC_new", "2026-11-12T00:00:00Z")],
                true,
            ),
        ];
        for (name, events, back) in cases {
            let (_dir, mut conn) = temp_db();
            poll(&mut conn, "2026-11-08T00:00:00Z");
            threads::store_activity(
                &conn,
                "1",
                &CheckedActivity {
                    state: CheckedState {
                        is_author: false,
                        bot: None,
                        author: None,
                        can_write_base: false,
                        subject_state: Some(SubjectState::Open),
                        is_draft: false,
                        close_reason: None,
                        head_branch_exists: None,
                        head_branch_deletable: None,
                        head_oid: None,
                        labels: None,
                    },
                    opened_at: OPENED_AT.to_owned(),
                    has_person_reply: false,
                    latest_comment_body: None,
                    first_new_fragment: None,
                    first_new_anchor: None,
                    real_update: true,
                },
                "2026-11-08T00:00:00Z",
            )
            .unwrap();
            update_events::insert_new(
                &conn,
                "1",
                &[NewUpdateEvent {
                    event_id: stored.id().to_owned(),
                    kind: UpdateKind::Commented,
                    created_at: stored.created_at().to_owned(),
                    before_oid: None,
                }],
            )
            .unwrap();
            threads::set_unsubscribed(&conn, &["1".to_owned()], true).unwrap();
            threads::mark_done_local(&conn, &["1".to_owned()]).unwrap();

            assert!(poll(&mut conn, CHECKED_AT).is_empty(), "{name}");
            check_with(&conn, &checked_facts(events, None));

            let flag = |conn: &Connection, column: &str| -> bool {
                conn.query_row(
                    &format!("SELECT {column} FROM thread WHERE id = '1'"),
                    [],
                    |row| row.get(0),
                )
                .unwrap()
            };
            assert_eq!(flag(&conn, "is_done"), !back, "{name}");
            assert_eq!(flag(&conn, "unsubscribed"), !back, "{name}");
            assert!(!flag(&conn, "revive_pending"), "{name}");
            assert!(next_batch(&conn, 1).unwrap().is_empty(), "{name}");
            // A relist at the same time leaves a thread that stayed Done hidden.
            poll(&mut conn, CHECKED_AT);
            assert_eq!(flag(&conn, "is_done"), !back, "{name} (relisted)");
        }
    }

    /// A pull request read at `LAST_READ_AT`, checked with head commit `aaa`.
    fn checked_pull_request_db() -> (tempfile::TempDir, Connection) {
        let (dir, mut conn) = temp_db();
        poll(&mut conn, "2026-11-08T00:00:00Z");
        check_with(&conn, &pushed_facts("aaa"));
        (dir, conn)
    }

    /// Facts whose only news can be a head commit by someone else.
    fn pushed_facts(head: &str) -> ActivityFacts {
        ActivityFacts {
            head_oid: Some(head.to_owned()),
            head_commit: Some(HeadCommit {
                committed_at: "2026-11-12T00:00:00Z".to_owned(),
                author_login: Some("someone".to_owned()),
            }),
            ..checked_facts(vec![], None)
        }
    }

    fn is_unread(conn: &Connection) -> bool {
        threads::list_for_ui(conn).unwrap()[0].unread
    }

    #[test]
    fn should_bring_back_a_done_pull_request_pushed_to_after_a_requeue() {
        let (_dir, mut conn) = checked_pull_request_db();
        threads::mark_done_local(&conn, &["1".to_owned()]).unwrap();

        threads::requeue_all(&conn).unwrap();
        poll(&mut conn, CHECKED_AT);
        check_with(&conn, &pushed_facts("bbb"));

        assert_eq!(thread_text(&conn, "is_done || ''").as_deref(), Some("0"));
    }

    #[test]
    fn should_turn_a_read_pull_request_unread_when_pushed_to_after_a_requeue() {
        let (_dir, mut conn) = checked_pull_request_db();
        assert!(!is_unread(&conn));

        threads::requeue_all(&conn).unwrap();
        poll(&mut conn, CHECKED_AT);
        check_with(&conn, &pushed_facts("bbb"));

        assert!(is_unread(&conn));
    }

    #[test]
    fn should_keep_the_activity_time_of_an_unread_thread_through_a_requeue() {
        let (_dir, conn) = read_issue_db();
        let facts = checked_facts(vec![plain_comment("IC_new", "2026-11-12T00:00:00Z")], None);
        check_with(&conn, &facts);
        // A label change moves only GitHub's time.
        conn.execute("UPDATE thread SET updated_at = '2026-11-17T00:00:00Z'", [])
            .unwrap();
        check_with(&conn, &facts);

        threads::requeue_all(&conn).unwrap();
        check_with(&conn, &facts);

        assert_eq!(
            thread_text(&conn, "activity_at").as_deref(),
            Some(CHECKED_AT)
        );
    }

    #[tokio::test]
    async fn should_count_quiet_revived_stayed_done_and_unreadable_threads_in_a_run() {
        let server = MockServer::start().await;
        batch_mock(
            |number| match number {
                // Quiet: housekeeping only.
                1 | 3 => AliasAnswer::Value(json!({"issueOrPullRequest": subject(
                    "Issue", false, "OPEN", Value::Null, json!([])
                )})),
                // Revives: a comment after the read.
                2 => AliasAnswer::Value(json!({"issueOrPullRequest": subject(
                    "Issue", false, "OPEN", Value::Null,
                    json!([comment("hi", "2026-11-12T00:00:00Z")])
                )})),
                _ => AliasAnswer::Error("NOT_FOUND"),
            },
            4000,
        )
        .mount(&server)
        .await;
        let (_dir, conn) = temp_db();
        for (number, is_done) in [(1, false), (2, true), (3, true), (4, false)] {
            let id = format!("t{number}");
            insert(
                &conn,
                &Row {
                    number: Some(number),
                    last_read_at: Some(LAST_READ_AT),
                    is_done,
                    ..Row::issue(&id, CHECKED_AT)
                },
            );
        }
        conn.execute(
            "UPDATE thread SET activity_at = ?1, revive_pending = is_done",
            params![EARLIER_ACTIVITY],
        )
        .unwrap();
        let db = shared_db(conn);

        let run = run_with(&server, &db).await;

        assert!(run.error.is_none());
        assert_eq!(
            run.tally,
            CheckTally {
                quiet: 1,
                revived: 1,
                stayed_done: 1,
                window_cut: 0,
                unreadable: 1,
            }
        );
    }

    #[test]
    fn should_count_a_window_that_starts_after_the_read_as_a_fail_open() {
        let (_dir, conn) = read_issue_db();
        let thread = next_batch(&conn, 1).unwrap().pop().unwrap();
        let facts = checked_facts(vec![], Some("2026-11-12T00:00:00Z"));

        let tally = store_facts(&conn, &ctx(&[]), &thread, &facts)
            .unwrap()
            .tally;

        assert_eq!(
            tally,
            CheckTally {
                window_cut: 1,
                ..CheckTally::default()
            }
        );
    }
}
