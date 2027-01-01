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

/// What the thread asks of the user and their teams, read or not. A personal request the user
/// cleared is left out.
fn asked_of_user(
    conn: &Connection,
    ctx: &SyncContext,
    thread: &ThreadRef,
    facts: &ActivityFacts,
) -> rusqlite::Result<auto_done::Asked> {
    let cleared = attention_events::cleared_ids(conn, &thread.id)?;
    let mut asked = auto_done::Asked::default();
    for event in &facts.events {
        let is_cleared = cleared.contains(event.id());
        match classify::categorize(event, &ctx.mentions) {
            Some(AttentionCategory::Mention) => asked.mention |= !is_cleared,
            Some(AttentionCategory::ReviewRequested | AttentionCategory::Assign) => {
                asked.personal_request |= !is_cleared;
            }
            // The user's own comment can name their team, which asks nothing of it.
            Some(category) if !classify::is_own(event, &ctx.mentions) => {
                asked.team_activity.add(category, is_cleared);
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
#[path = "activity_check_tests.rs"]
mod tests;
