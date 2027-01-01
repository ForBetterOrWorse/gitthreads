use std::collections::{HashMap, HashSet};

use jiff::{SignedDuration, Timestamp};
use rusqlite::{
    Connection, OptionalExtension, Row, Transaction, params, params_from_iter, types::Type,
};

use crate::classify::attention::{is_checkable, needs_events};
use crate::conversation::ci_run::{CiMatch, CiTitle, parse_title};
use crate::db::rows::{self, Listing, Member, Part, ROW_KEY_SQL, Standing};
use crate::db::{action_queue, attention_events, update_events};
use crate::dto::{
    AuthorAssociation, CiRunOutcome, CloseReason, NewSince, OwnerType, ParseEnumError,
    SubjectState, SubjectType, Thread, ThreadCheckStatus, ThreadReminder, UpdateKind,
};
use crate::github::graphql::{
    BotAuthor, LinkedPullRequest, PullRequestStatus, ThreadAuthor, WorkflowWait,
};
use crate::github::notification::Notification;
use crate::timestamp::rfc3339_secs;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UpsertOutcome {
    pub is_new: bool,
    pub updated_at_changed: bool,
    pub was_done: bool,
}

struct Existing {
    updated_at: String,
    is_done: bool,
    subject_number: Option<i64>,
}

/// How long a reminder stays after the user has seen it.
/// The Reminders info message (`REMINDERS_INFO` in `thread-list.tsx`) states this number of days.
pub(crate) const SEEN_REMINDER_LIFETIME: SignedDuration = SignedDuration::from_hours(7 * 24);

pub(crate) fn is_newer(incoming: &str, stored: &str) -> bool {
    match (incoming.parse::<Timestamp>(), stored.parse::<Timestamp>()) {
        (Ok(incoming), Ok(stored)) => incoming > stored,
        _ => incoming != stored,
    }
}

fn parse_subject_type(row: &Row, index: usize) -> rusqlite::Result<SubjectType> {
    let text: String = row.get(index)?;
    Ok(SubjectType::from_api(&text))
}

fn parse_text<T>(
    index: usize,
    text: &str,
    parse: impl Fn(&str) -> Result<T, ParseEnumError>,
) -> rusqlite::Result<T> {
    parse(text).map_err(|_| {
        rusqlite::Error::FromSqlConversionFailure(index, Type::Text, "unknown enum value".into())
    })
}

fn parse_optional<T>(
    row: &Row,
    index: usize,
    parse: impl Fn(&str) -> Result<T, ParseEnumError>,
) -> rusqlite::Result<Option<T>> {
    row.get::<_, Option<String>>(index)?
        .map(|text| parse_text(index, &text, &parse))
        .transpose()
}

/// Inserts the row for a thread the app has no row for. `is_done` makes it a hidden row. The activity
/// check fills `activity_at` of a live issue, pull request, or discussion; every other row gets its
/// `updated_at`, because no check reads a commit or release, nor a Done row.
pub fn insert_from_notification(
    tx: &Transaction,
    n: &Notification,
    subject_type: SubjectType,
    subject_number: Option<i64>,
    is_done: bool,
) -> rusqlite::Result<()> {
    tx.execute(
        "INSERT INTO thread (
            id, repo_full_name, repo_owner, repo_name, repo_private, repo_html_url,
            subject_type, subject_title, subject_url, subject_number, reason,
            unread_remote, local_unread, updated_at,
            last_read_at, repo_owner_avatar_url, owner_type, is_author, is_done, activity_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 0, ?13, ?14, ?15, ?16, ?17, ?18, ?19)",
        params![
            n.id,
            n.repository.full_name,
            n.repository.owner.login,
            n.repository.name,
            n.repository.private,
            n.repository.html_url,
            subject_type.as_str(),
            n.subject.title,
            n.subject.url,
            subject_number,
            n.reason,
            n.unread,
            n.updated_at,
            n.last_read_at,
            n.repository.owner.avatar_url,
            OwnerType::from_api(&n.repository.owner.kind).as_str(),
            n.reason == "author",
            is_done,
            (is_done || !is_checkable(subject_type)).then_some(&n.updated_at),
        ],
    )?;
    Ok(())
}

pub fn upsert_from_notification(
    tx: &Transaction,
    n: &Notification,
    subject_type: SubjectType,
    subject_number: Option<i64>,
) -> rusqlite::Result<UpsertOutcome> {
    let existing = tx
        .query_row(
            "SELECT updated_at, is_done, subject_number FROM thread WHERE id = ?1",
            params![n.id],
            |row| {
                Ok(Existing {
                    updated_at: row.get(0)?,
                    is_done: row.get(1)?,
                    subject_number: row.get(2)?,
                })
            },
        )
        .optional()?;

    let owner_type = OwnerType::from_api(&n.repository.owner.kind).as_str();
    let is_author = n.reason == "author";

    let Some(existing) = existing else {
        insert_from_notification(tx, n, subject_type, subject_number, false)?;
        return Ok(UpsertOutcome {
            is_new: true,
            updated_at_changed: false,
            was_done: false,
        });
    };

    // Every SET expression reads the row as it was before this statement. Newer activity that GitHub
    // reports as read clears both unread flags and the saved divider anchor. Newer unread activity
    // keeps a thread marked unread in the app, and its anchor, so the events since that anchor stay.
    // Newer activity brings a Done thread back, except a Done issue, pull request, or discussion: it
    // waits for the activity check (`revive_pending`), which brings it back only for a real update.
    // A commit or release has no check, so its `activity_at` follows `updated_at`.
    // The WHERE guard skips the write when nothing would change, so the hourly relist of unchanged
    // threads does not churn the database. Newer activity always changes `updated_at`; otherwise the
    // columns the CASE expressions guard keep their values, so only the plain columns are compared.
    let newer = is_newer(&n.updated_at, &existing.updated_at);
    let checkable = is_checkable(subject_type);
    let defer_revive = newer && existing.is_done && checkable;
    let revive = newer && !defer_revive;
    let number = subject_number.or(existing.subject_number);
    tx.execute(
        "UPDATE thread SET
            repo_full_name = ?2, repo_owner = ?3, repo_name = ?4, repo_private = ?5, repo_html_url = ?6,
            subject_type = ?7, subject_title = ?8, subject_url = ?9, subject_number = ?10, reason = ?11,
            unread_remote = ?12,
            local_unread = CASE WHEN ?15 AND NOT ?12 THEN 0 ELSE local_unread END,
            unread_since = CASE WHEN ?15 AND (NOT ?12 OR NOT local_unread) THEN NULL ELSE unread_since END,
            never_read_before = CASE WHEN ?15 AND (NOT ?12 OR NOT local_unread) THEN 0 ELSE never_read_before END,
            updated_at = ?13, last_read_at = ?14, is_done = CASE WHEN ?19 THEN 0 ELSE is_done END,
            repo_owner_avatar_url = ?16,
            owner_type = ?17, is_author = is_author OR ?18,
            unsubscribed = CASE WHEN ?19 THEN 0 ELSE unsubscribed END,
            revive_pending = CASE WHEN ?20 THEN 1 ELSE revive_pending END,
            activity_at = CASE WHEN ?21 THEN activity_at ELSE ?13 END
         WHERE id = ?1 AND (
            ?15
            OR (NOT ?21 AND activity_at IS NOT ?13)
            OR repo_full_name IS NOT ?2 OR repo_owner IS NOT ?3 OR repo_name IS NOT ?4
            OR repo_private IS NOT ?5 OR repo_html_url IS NOT ?6 OR subject_type IS NOT ?7
            OR subject_title IS NOT ?8 OR subject_url IS NOT ?9 OR subject_number IS NOT ?10
            OR reason IS NOT ?11 OR unread_remote IS NOT ?12 OR updated_at IS NOT ?13
            OR last_read_at IS NOT ?14 OR repo_owner_avatar_url IS NOT ?16 OR owner_type IS NOT ?17
            OR (NOT is_author AND ?18)
         )",
        params![
            n.id,
            n.repository.full_name,
            n.repository.owner.login,
            n.repository.name,
            n.repository.private,
            n.repository.html_url,
            subject_type.as_str(),
            n.subject.title,
            n.subject.url,
            number,
            n.reason,
            n.unread,
            n.updated_at,
            n.last_read_at,
            newer,
            n.repository.owner.avatar_url,
            owner_type,
            is_author,
            revive,
            defer_revive,
            checkable,
        ],
    )?;
    Ok(UpsertOutcome {
        is_new: false,
        updated_at_changed: n.updated_at != existing.updated_at,
        was_done: existing.is_done && revive,
    })
}

/// Whether the run of the CI thread row aliased `t` is loud, as SQL: any outcome but success,
/// cancelled, and skipped, which are quiet. An unknown outcome is loud.
macro_rules! loud_run_sql {
    () => {
        "COALESCE(t.ci_outcome NOT IN ('success', 'cancelled', 'skipped'), 1)"
    };
}

pub(crate) const LOUD_RUN_SQL: &str = loud_run_sql!();

/// Whether the thread row aliased `t` is a CI notification whose run is not loud, as SQL.
pub(crate) const QUIET_RUN_SQL: &str = concat!(
    "(t.subject_type = 'CheckSuite' AND NOT ",
    loud_run_sql!(),
    ")"
);

/// Whether the thread row aliased `t`, with its `action_queue` row aliased `q`, is Done or hidden
/// by a queued Done, as SQL.
pub(crate) fn done_sql() -> String {
    format!("(t.is_done OR {})", action_queue::hides_as_done())
}

/// Reads the `Standing` of a query row with the columns `done`, `checked`, `bookmarked`,
/// `has_reminder`, and `quiet_run`.
pub(crate) fn standing(row: &Row) -> rusqlite::Result<Standing> {
    Ok(Standing {
        done: row.get("done")?,
        checked: row.get("checked")?,
        bookmarked: row.get("bookmarked")?,
        has_reminder: row.get("has_reminder")?,
        quiet_run: row.get("quiet_run")?,
    })
}

/// Reads the reminder of a query row with the columns `reminder_at`, `reminder_is_due`, and
/// `reminder_seen_at`.
fn reminder(row: &Row) -> rusqlite::Result<Option<ThreadReminder>> {
    let Some(due_at) = row.get("reminder_at")? else {
        return Ok(None);
    };
    let seen_at: Option<String> = row.get("reminder_seen_at")?;
    let leaves_at = seen_at
        .as_deref()
        .map(|seen_at| {
            let seen_at: Timestamp = seen_at.parse().map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(0, Type::Text, Box::new(error))
            })?;
            Ok::<_, rusqlite::Error>(rfc3339_secs(seen_at + SEEN_REMINDER_LIFETIME))
        })
        .transpose()?;
    Ok(Some(ThreadReminder {
        due_at,
        is_due: seen_at.is_none() && row.get("reminder_is_due")?,
        leaves_at,
    }))
}

/// Whether the run of the CI thread row aliased `t` is settled, as SQL: the checks of its pull
/// request passed since, or the pull request is merged or closed.
macro_rules! settled_run_sql {
    () => {
        "(t.ci_passed_since = 1 OR (t.ci_pr_number IS NOT NULL
            AND COALESCE(t.subject_state IN ('merged', 'closed'), 0)))"
    };
}

/// The attention anchor of the thread row aliased `t`, as SQL (`attention_anchor`).
macro_rules! anchor_sql {
    () => {
        "(CASE WHEN t.never_read_before THEN NULL
            ELSE COALESCE(t.unread_since, t.last_read_at) END)"
    };
}
pub(crate) const ANCHOR_SQL: &str = anchor_sql!();

/// Whether the thread row aliased `t` is unread, as SQL: marked unread in the app, or unread on
/// GitHub with a real update after the attention anchor (or never read). A notification GitHub raised
/// for housekeeping alone, such as a label change, leaves a read thread read. A CI thread is unread
/// on GitHub's word only while its run is loud and not settled. Callers that apply the action queue
/// add its queued read themselves.
pub(crate) const THREAD_UNREAD_SQL: &str = concat!(
    "(t.local_unread = 1 OR (t.unread_remote = 1 AND (
        ",
    anchor_sql!(),
    " IS NULL
        OR julianday(t.activity_at) > julianday(",
    anchor_sql!(),
    "))
      AND (t.subject_type <> 'CheckSuite' OR (",
    loud_run_sql!(),
    "
        AND NOT ",
    settled_run_sql!(),
    "))))"
);

/// Whether the thread row aliased `t` can show, as SQL. A row the activity check has not read yet
/// has no `activity_at`, and waits until the check tells whether it holds a real update. A live CI
/// thread also waits for its first pull request lookup, which decides what it shows as. A later
/// update keeps it showing. No lookup reads a Done row, so a Done one doesn't wait.
pub(crate) const THREAD_CHECKED_SQL: &str =
    "(t.activity_at IS NOT NULL AND (t.subject_type <> 'CheckSuite'
    OR t.is_done = 1 OR t.ci_pr_checked_for IS NOT NULL))";

/// The end of the title GitHub gives a deployment review request. It never names the environment.
macro_rules! deployment_title_suffix {
    () => {
        " to deploy to an environment"
    };
}
pub const DEPLOYMENT_TITLE_SUFFIX: &str = deployment_title_suffix!();

/// Whether the environment of the deployment review request aliased `t` is known for its current
/// update, as SQL. One found for an earlier update could be the wrong one to approve.
macro_rules! deployment_known_sql {
    () => {
        "(t.deployment_environment IS NOT NULL AND t.deployment_checked_for = t.updated_at)"
    };
}

/// The type, title, and number the row aliased `t` shows, as SQL. A CI thread tied to a pull request
/// shows as that pull request. A deployment review request leads with its environment, because a
/// narrow list cuts the end of a title.
pub(crate) const SHOWN_TYPE_SQL: &str =
    "CASE WHEN t.ci_pr_number IS NULL THEN t.subject_type ELSE 'PullRequest' END";
pub(crate) const SHOWN_TITLE_SQL: &str = concat!(
    "CASE WHEN ",
    deployment_known_sql!(),
    " THEN 'Deploy to ' || t.deployment_environment || ': '
        || replace(t.subject_title, '",
    deployment_title_suffix!(),
    "', '')
      ELSE COALESCE(t.ci_pr_title, t.subject_title) END"
);
pub(crate) const SHOWN_NUMBER_SQL: &str = "COALESCE(t.ci_pr_number, t.subject_number)";

/// Whether the user opened the pull request of the thread aliased `t` or can write to its repository,
/// as SQL.
macro_rules! actionable_sql {
    () => {
        "(t.is_author = 1 OR t.can_write_base = 1)"
    };
}

/// The threads whose stored check status is listed, over `thread t`: open pull requests, and CI
/// threads tied to one, that are not Done and are the user's or in a repository they can write to.
/// Checks matter only to someone who can act on them.
const LISTS_CHECK_STATUS_SQL: &str = concat!(
    "(((t.subject_type = 'PullRequest'
        AND t.subject_number IS NOT NULL) OR t.ci_pr_number IS NOT NULL)
      AND t.subject_state = 'open' AND t.is_done = 0 AND ",
    actionable_sql!(),
    ")"
);

/// The "New since you last read" anchor: the read time saved before the app marked the thread read,
/// else GitHub's last read time. `None` when the thread was never read, or was not before the app
/// marked it read. `Err(QueryReturnedNoRows)` when the thread is gone.
pub fn attention_anchor(conn: &Connection, id: &str) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        &format!("SELECT {ANCHOR_SQL} FROM thread t WHERE t.id = ?1"),
        params![id],
        |row| row.get(0),
    )
}

/// What an activity check needs from the stored row besides the thread it was queued with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CheckBaseline {
    /// See `attention_anchor`.
    pub anchor: Option<String>,
    /// The pull request's head commit id at the last check. `None` when unknown.
    pub head_oid: Option<String>,
}

/// `Err(QueryReturnedNoRows)` when the thread is gone.
pub fn check_baseline(conn: &Connection, id: &str) -> rusqlite::Result<CheckBaseline> {
    conn.query_row(
        &format!("SELECT {ANCHOR_SQL}, t.head_oid FROM thread t WHERE t.id = ?1"),
        params![id],
        |row| {
            Ok(CheckBaseline {
                anchor: row.get(0)?,
                head_oid: row.get(1)?,
            })
        },
    )
}

/// The authorship and state a check found, already classified.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CheckedState {
    pub is_author: bool,
    /// The bot that opened the thread.
    pub bot: Option<BotAuthor>,
    /// The account that opened the thread, `None` for a deleted account.
    pub author: Option<ThreadAuthor>,
    /// Whether the user can write to a pull request's base repository.
    pub can_write_base: bool,
    pub subject_state: Option<SubjectState>,
    pub is_draft: bool,
    pub close_reason: Option<CloseReason>,
    /// Whether a merged pull request's head branch still exists. `None` for everything else.
    pub head_branch_exists: Option<bool>,
    /// Whether a merged pull request's head branch may be deleted. `None` for everything else.
    pub head_branch_deletable: Option<bool>,
    /// The pull request's head commit id. `None` for an issue or a discussion.
    pub head_oid: Option<String>,
    /// The label names, `None` when unknown.
    pub labels: Option<Vec<String>>,
}

/// What a full activity check found, already classified.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CheckedActivity {
    pub state: CheckedState,
    /// When the opening post was created.
    pub opened_at: String,
    /// Whether a person commented or reviewed after the opening post, or may have in items the
    /// check did not read.
    pub has_person_reply: bool,
    pub latest_comment_body: Option<String>,
    /// The URL fragment of the earliest new comment, and the attention anchor it was found for.
    pub first_new_fragment: Option<String>,
    pub first_new_anchor: Option<String>,
    /// Whether a real update arrived after the attention anchor, or may have.
    pub real_update: bool,
}

/// What a check's write did to a thread.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CheckWrite {
    /// Whether any field the inbox shows changed.
    pub changed: bool,
    /// Whether the thread was Done and waiting in `revive_pending` for this check.
    pub waiting: bool,
    /// Whether the thread was waiting and the check brought it back.
    pub revived: bool,
}

/// Whether any field the inbox shows differs from the stored row, or a check is about to fill an empty
/// `activity_at`, and whether the thread is waiting in `revive_pending`.
/// `Err(QueryReturnedNoRows)` when the thread is gone.
fn shown_fields_differ(
    conn: &Connection,
    id: &str,
    state: &CheckedState,
) -> rusqlite::Result<(bool, bool)> {
    conn.query_row(
        "SELECT is_author IS NOT ?2 OR subject_state IS NOT ?3 OR close_reason IS NOT ?4 OR is_draft IS NOT ?5
                OR opened_by_bot IS NOT ?6 OR author_login IS NOT ?7 OR author_avatar_url IS NOT ?8
                OR author_association IS NOT ?9 OR activity_at IS NULL, revive_pending
         FROM thread WHERE id = ?1",
        params![
            id,
            state.is_author,
            state.subject_state.map(SubjectState::as_str),
            state.close_reason.map(CloseReason::as_str),
            state.is_draft,
            state.bot.is_some(),
            state.author.as_ref().map(|author| &author.login),
            state.author.as_ref().map(|author| &author.avatar_url),
            author_association(state)
        ],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
}

/// The stored form of the author's tag.
fn author_association(state: &CheckedState) -> Option<&'static str> {
    state
        .author
        .as_ref()
        .and_then(|author| author.association)
        .map(AuthorAssociation::as_str)
}

/// The stored form of the labels: a JSON array of their names.
fn labels_json(state: &CheckedState) -> Option<String> {
    state
        .labels
        .as_ref()
        .map(|labels| serde_json::to_string(labels).expect("a list of strings serializes"))
}

/// Writes a check's result and marks the thread checked for `checked_for`. A real update moves
/// `activity_at` to `checked_for` and brings back a thread waiting in `revive_pending`; any check fills
/// an empty `activity_at`. Reports what the write did.
pub fn store_activity(
    conn: &Connection,
    id: &str,
    activity: &CheckedActivity,
    checked_for: &str,
) -> rusqlite::Result<CheckWrite> {
    let (shown, waiting) = shown_fields_differ(conn, id, &activity.state)?;
    let moved: bool = conn.query_row(
        "SELECT ?2 AND (activity_at IS NOT ?3 OR revive_pending) FROM thread WHERE id = ?1",
        params![id, activity.real_update, checked_for],
        |row| row.get(0),
    )?;
    conn.execute(
        "UPDATE thread SET is_author = ?2, subject_state = ?3, close_reason = ?4,
            is_draft = ?7, latest_comment_body = ?5, checked_for = ?6,
            first_new_fragment = ?8, first_new_anchor = ?9, head_branch_exists = ?10,
            head_branch_deletable = ?11, opened_by_bot = ?12, bot_login = ?13, bot_avatar_url = ?14,
            opened_at = ?15, has_person_reply = has_person_reply OR ?16, head_oid = ?17,
            author_login = ?19, author_avatar_url = ?20, author_association = ?21,
            can_write_base = ?22, labels = ?23,
            activity_at = CASE WHEN ?18 OR activity_at IS NULL THEN ?6 ELSE activity_at END,
            is_done = CASE WHEN ?18 AND revive_pending THEN 0 ELSE is_done END,
            unsubscribed = CASE WHEN ?18 AND revive_pending THEN 0 ELSE unsubscribed END,
            revive_pending = 0
         WHERE id = ?1",
        params![
            id,
            activity.state.is_author,
            activity.state.subject_state.map(SubjectState::as_str),
            activity.state.close_reason.map(CloseReason::as_str),
            activity.latest_comment_body,
            checked_for,
            activity.state.is_draft,
            activity.first_new_fragment,
            activity.first_new_anchor,
            activity.state.head_branch_exists,
            activity.state.head_branch_deletable,
            activity.state.bot.is_some(),
            activity.state.bot.as_ref().map(|bot| &bot.login),
            activity.state.bot.as_ref().map(|bot| &bot.avatar_url),
            activity.opened_at,
            activity.has_person_reply,
            activity.state.head_oid,
            activity.real_update,
            activity.state.author.as_ref().map(|author| &author.login),
            activity
                .state
                .author
                .as_ref()
                .map(|author| &author.avatar_url),
            author_association(&activity.state),
            activity.state.can_write_base,
            labels_json(&activity.state),
        ],
    )?;
    Ok(CheckWrite {
        changed: shown || moved,
        waiting,
        revived: waiting && activity.real_update,
    })
}

/// Writes a state check's result and marks the thread checked for `checked_for`, leaving the latest
/// comment alone. A state check reads no events, so it fills only an empty `activity_at`, and a thread
/// waiting in `revive_pending` stays Done. Reports what the write did.
/// `Err(QueryReturnedNoRows)` when the thread is gone.
pub fn store_state(
    conn: &Connection,
    id: &str,
    state: &CheckedState,
    checked_for: &str,
) -> rusqlite::Result<CheckWrite> {
    let (changed, waiting) = shown_fields_differ(conn, id, state)?;
    conn.execute(
        "UPDATE thread SET is_author = ?2, subject_state = ?3, close_reason = ?4,
            is_draft = ?5, checked_for = ?6, head_branch_exists = ?7,
            head_branch_deletable = ?8, opened_by_bot = ?9, bot_login = ?10,
            bot_avatar_url = ?11, head_oid = ?12, activity_at = COALESCE(activity_at, ?6),
            author_login = ?13, author_avatar_url = ?14, author_association = ?15,
            can_write_base = ?16, labels = ?17,
            revive_pending = 0
         WHERE id = ?1",
        params![
            id,
            state.is_author,
            state.subject_state.map(SubjectState::as_str),
            state.close_reason.map(CloseReason::as_str),
            state.is_draft,
            checked_for,
            state.head_branch_exists,
            state.head_branch_deletable,
            state.bot.is_some(),
            state.bot.as_ref().map(|bot| &bot.login),
            state.bot.as_ref().map(|bot| &bot.avatar_url),
            state.head_oid,
            state.author.as_ref().map(|author| &author.login),
            state.author.as_ref().map(|author| &author.avatar_url),
            author_association(state),
            state.can_write_base,
            labels_json(state),
        ],
    )?;
    Ok(CheckWrite {
        changed,
        waiting,
        revived: false,
    })
}

/// Marks a thread checked for `checked_for` when the check gave up on it. What happened is unknown,
/// so it counts as a real update: `activity_at` moves to `checked_for` and a thread waiting in
/// `revive_pending` comes back. Reports what the write did. `Err(QueryReturnedNoRows)` when the
/// thread is gone.
pub fn mark_checked(
    conn: &Connection,
    id: &str,
    checked_for: &str,
) -> rusqlite::Result<CheckWrite> {
    let (moved, waiting) = conn.query_row(
        "SELECT activity_at IS NOT ?2 OR revive_pending, revive_pending FROM thread WHERE id = ?1",
        params![id, checked_for],
        |row| Ok((row.get::<_, bool>(0)?, row.get::<_, bool>(1)?)),
    )?;
    conn.execute(
        "UPDATE thread SET checked_for = ?2, activity_at = ?2,
            is_done = CASE WHEN revive_pending THEN 0 ELSE is_done END,
            unsubscribed = CASE WHEN revive_pending THEN 0 ELSE unsubscribed END,
            revive_pending = 0
         WHERE id = ?1",
        params![id, checked_for],
    )?;
    Ok(CheckWrite {
        changed: moved,
        waiting,
        revived: waiting,
    })
}

/// A CI notification thread whose workflow run is still to be looked up.
#[derive(Debug, PartialEq)]
pub struct CiLinkThread {
    pub id: String,
    pub repo_owner: String,
    pub repo_name: String,
    pub updated_at: String,
    pub title: CiTitle,
}

/// The CI threads not Done whose workflow run was not looked up at their current `updated_at`.
#[derive(Debug, Default)]
pub struct CiLinkQueue {
    /// Newest first.
    pub threads: Vec<CiLinkThread>,
    /// The id and `updated_at` of each whose title is not a CI title, so nothing can be asked
    /// about it.
    pub unreadable: Vec<(String, String)>,
}

/// Which rows of `thread` wait for their lookup, with the CI subject type as `?1`. A workflow wait
/// is stored with its pull request, and a lookup would overwrite it.
const CI_WAITING_SQL: &str = "is_done = 0 AND subject_type = ?1 AND workflow_wait = 0 \
     AND ci_pr_checked_for IS NOT updated_at";

/// How many threads `ci_link_queue` holds.
pub fn ci_waiting_count(conn: &Connection) -> rusqlite::Result<u32> {
    conn.query_row(
        &format!("SELECT COUNT(*) FROM thread WHERE {CI_WAITING_SQL}"),
        params![SubjectType::CheckSuite.as_str()],
        |row| row.get(0),
    )
}

pub fn ci_link_queue(conn: &Connection) -> rusqlite::Result<CiLinkQueue> {
    let mut stmt = conn.prepare(&format!(
        "SELECT id, repo_owner, repo_name, updated_at, subject_title
         FROM thread
         WHERE {CI_WAITING_SQL}
         ORDER BY updated_at DESC, id"
    ))?;
    let rows = stmt.query_map(params![SubjectType::CheckSuite.as_str()], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, String>(4)?,
        ))
    })?;
    let mut queue = CiLinkQueue::default();
    for row in rows {
        let (id, repo_owner, repo_name, updated_at, title) = row?;
        let Some(title) = parse_title(&title) else {
            queue.unreadable.push((id, updated_at));
            continue;
        };
        queue.threads.push(CiLinkThread {
            id,
            repo_owner,
            repo_name,
            updated_at,
            title,
        });
    }
    Ok(queue)
}

/// A security advisory thread that waits for its advisory lookup.
pub struct AdvisoryThread {
    pub id: String,
    pub repo_owner: String,
    pub repo_name: String,
    pub title: String,
    pub updated_at: String,
}

/// The advisory a thread is about.
pub struct AdvisoryLink {
    /// `GHSA-...`.
    pub id: String,
    pub html_url: String,
}

/// The live security advisory threads with no advisory that were not looked up at their current
/// `updated_at`, with those of one repository side by side.
pub fn advisory_queue(conn: &Connection) -> rusqlite::Result<Vec<AdvisoryThread>> {
    conn.prepare(
        "SELECT id, repo_owner, repo_name, subject_title, updated_at
         FROM thread
         WHERE is_done = 0 AND subject_type = ?1 AND advisory_id IS NULL
           AND advisory_checked_for IS NOT updated_at
         ORDER BY repo_owner, repo_name, id",
    )?
    .query_map(params![SubjectType::RepositoryAdvisory.as_str()], |row| {
        Ok(AdvisoryThread {
            id: row.get(0)?,
            repo_owner: row.get(1)?,
            repo_name: row.get(2)?,
            title: row.get(3)?,
            updated_at: row.get(4)?,
        })
    })?
    .collect()
}

/// Stores that `thread` was looked up, and what was found. The caller checks the link first.
pub fn store_advisory(
    conn: &Connection,
    thread: &AdvisoryThread,
    found: Option<&AdvisoryLink>,
) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE thread SET advisory_checked_for = ?2, advisory_id = ?3,
            subject_html_url = COALESCE(?4, subject_html_url)
         WHERE id = ?1",
        params![
            thread.id,
            thread.updated_at,
            found.map(|found| &found.id),
            found.map(|found| &found.html_url),
        ],
    )?;
    Ok(())
}

/// The most deployment review requests looked up in one sync, since each costs several requests.
const DEPLOYMENT_BATCH: i64 = 10;

/// A deployment review request that waits for its lookup.
pub struct DeploymentThread {
    pub id: String,
    pub repo_owner: String,
    pub repo_name: String,
    pub title: String,
    pub updated_at: String,
}

/// What a deployment review request is about.
pub struct Deployment {
    pub environment: String,
    pub workflow: String,
    pub run_number: i64,
    /// The workflow run's page.
    pub html_url: String,
}

/// The newest live deployment review requests that were not looked up at their current
/// `updated_at`.
pub fn deployment_queue(conn: &Connection) -> rusqlite::Result<Vec<DeploymentThread>> {
    conn.prepare(
        "SELECT id, repo_owner, repo_name, subject_title, updated_at
         FROM thread
         WHERE is_done = 0 AND subject_type = ?1 AND deployment_checked_for IS NOT updated_at
         ORDER BY updated_at DESC, id
         LIMIT ?2",
    )?
    .query_map(
        params![SubjectType::WorkflowRun.as_str(), DEPLOYMENT_BATCH],
        |row| {
            Ok(DeploymentThread {
                id: row.get(0)?,
                repo_owner: row.get(1)?,
                repo_name: row.get(2)?,
                title: row.get(3)?,
                updated_at: row.get(4)?,
            })
        },
    )?
    .collect()
}

/// Stores that `thread` was looked up, and replaces what an earlier lookup found. The caller checks
/// the link first.
pub fn store_deployment(
    conn: &Connection,
    thread: &DeploymentThread,
    found: Option<&Deployment>,
) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE thread SET deployment_checked_for = ?2, deployment_environment = ?3,
            deployment_workflow = ?4, deployment_run_number = ?5, subject_html_url = ?6
         WHERE id = ?1",
        params![
            thread.id,
            thread.updated_at,
            found.map(|found| &found.environment),
            found.map(|found| &found.workflow),
            found.map(|found| found.run_number),
            found.map(|found| &found.html_url),
        ],
    )?;
    Ok(())
}

/// The numbers of the pull requests that stored CI threads name for a run of commit `head_sha` on
/// `branch`, Done threads included.
pub fn ci_pull_request_numbers(
    conn: &Connection,
    repo_owner: &str,
    repo_name: &str,
    branch: &str,
    head_sha: &str,
) -> rusqlite::Result<Vec<i64>> {
    let mut stmt = conn.prepare(
        "SELECT ci_pr_number, subject_title
         FROM thread
         WHERE subject_type = ?1 AND repo_owner = ?2 AND repo_name = ?3 AND ci_run_head_sha = ?4
           AND ci_pr_number IS NOT NULL",
    )?;
    let rows = stmt.query_map(
        params![
            SubjectType::CheckSuite.as_str(),
            repo_owner,
            repo_name,
            head_sha
        ],
        |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
    )?;
    let mut numbers = Vec::new();
    for row in rows {
        let (number, title) = row?;
        if parse_title(&title).is_some_and(|title| title.branch == branch) {
            numbers.push(number);
        }
    }
    Ok(numbers)
}

/// Stores how the run of a CI thread's notification ended, the run it was about (`None` when the
/// match was not read), the pull request the run belongs to, and the `updated_at` they were looked up
/// at. The outcome is `None` when the title can't be read. `from_viewer_pr` decides the thread's
/// home list. Returns whether the thread may list differently, which includes its first lookup,
/// because that one makes it show. A new `updated_at` is a new run or a rerun, so checks that passed
/// before it no longer settle a failure.
pub fn store_ci_link(
    conn: &Connection,
    id: &str,
    outcome: Option<CiRunOutcome>,
    ci_match: Option<&CiMatch>,
    from_viewer_pr: bool,
    pull_request: Option<&LinkedPullRequest>,
    checked_for: &str,
) -> rusqlite::Result<bool> {
    let outcome = outcome.map(CiRunOutcome::github_value);
    let (shows_differently, old_number) = conn.query_row(
        "SELECT ci_pr_checked_for IS NULL OR ci_from_viewer_pr IS NOT ?2 OR ci_outcome IS NOT ?3,
            ci_pr_number
         FROM thread WHERE id = ?1",
        params![id, from_viewer_pr, outcome],
        |row| Ok((row.get::<_, bool>(0)?, row.get::<_, Option<i64>>(1)?)),
    )?;
    let number = pull_request.map(|pull_request| pull_request.number);
    if number != old_number {
        // The saved conversation is of the run, or of another pull request.
        conn.execute("DELETE FROM conversation WHERE thread_id = ?1", params![id])?;
    }
    store_ci_pull_request(conn, id, pull_request)?;
    let (kind, run) = match ci_match {
        Some(CiMatch::One(run)) => (Some("one"), Some(run)),
        Some(CiMatch::None) => (Some("none"), None),
        Some(CiMatch::Many) => (Some("many"), None),
        None => (None, None),
    };
    conn.execute(
        "UPDATE thread SET ci_pr_checked_for = ?2, ci_run_match = ?3, ci_run_id = ?4,
            ci_run_number = ?5, ci_run_html_url = ?6, ci_run_head_sha = ?7,
            ci_run_commit_headline = ?8, ci_run_started_at = ?9, ci_from_viewer_pr = ?10,
            ci_outcome = ?11,
            ci_passed_since = CASE WHEN ci_pr_checked_for IS ?2 THEN ci_passed_since ELSE 0 END
         WHERE id = ?1",
        params![
            id,
            checked_for,
            kind,
            run.map(|run| run.id),
            run.map(|run| run.run_number),
            run.map(|run| run.html_url.as_str()),
            run.map(|run| run.head_sha.as_str()),
            run.map(|run| run.commit_headline.as_str()),
            run.and_then(|run| run.started_at.as_deref()),
            from_viewer_pr,
            outcome,
        ],
    )?;
    Ok(shows_differently || number.is_some() || old_number.is_some())
}

/// Stores the facts of the pull request a CI thread shows as, or clears them.
fn store_ci_pull_request(
    conn: &Connection,
    id: &str,
    pull_request: Option<&LinkedPullRequest>,
) -> rusqlite::Result<()> {
    let facts = pull_request.map(|pull_request| &pull_request.facts);
    let author = facts.and_then(|facts| facts.author.as_ref());
    let bot = facts.and_then(|facts| facts.bot.as_ref());
    conn.execute(
        "UPDATE thread SET ci_pr_number = ?2, ci_pr_title = ?3, is_author = ?4,
            subject_state = ?5, is_draft = ?6, opened_by_bot = ?7, author_login = ?8,
            author_avatar_url = ?9, author_association = ?10, can_write_base = ?11,
            bot_login = ?12, bot_avatar_url = ?13
         WHERE id = ?1",
        params![
            id,
            pull_request.map(|pull_request| pull_request.number),
            pull_request.map(|pull_request| pull_request.title.as_str()),
            facts.is_some_and(|facts| facts.is_author),
            facts
                .and_then(|facts| facts.state)
                .map(SubjectState::as_str),
            facts.is_some_and(|facts| facts.is_draft),
            bot.is_some(),
            author.map(|author| author.login.as_str()),
            author.map(|author| author.avatar_url.as_str()),
            author
                .and_then(|author| author.association)
                .map(AuthorAssociation::as_str),
            facts.is_some_and(|facts| facts.can_write_base),
            bot.map(|bot| bot.login.as_str()),
            bot.map(|bot| bot.avatar_url.as_str()),
        ],
    )?;
    Ok(())
}

/// Stores each pull request whose workflows wait for approval as a row the app makes itself, shaped
/// like a CI notification tied to that pull request, and ends the stored waits that `waits` leaves
/// out. An incomplete answer ends none, because the pull request it lacks may still be waiting.
/// Returns whether anything the inbox shows changed.
pub fn store_workflow_waits(
    tx: &Transaction,
    waits: &[WorkflowWait],
    complete: bool,
) -> rusqlite::Result<bool> {
    let mut changed = false;
    let mut listed = HashSet::new();
    for wait in waits {
        let id = format!(
            "workflow-wait:{}#{}",
            wait.repository.full_name, wait.pull_request.number
        );
        changed |= store_workflow_wait(tx, &id, wait)?;
        listed.insert(id);
    }
    if complete {
        changed |= end_workflow_waits(tx, &listed)?;
    }
    Ok(changed)
}

/// Stores one wait. Another head commit than the stored one makes it a new wait, which is unread and
/// not Done, whatever the user did with the last one.
fn store_workflow_wait(tx: &Transaction, id: &str, wait: &WorkflowWait) -> rusqlite::Result<bool> {
    let stored = tx
        .query_row(
            "SELECT ci_run_head_sha, ci_pr_title, is_draft, subject_state FROM thread WHERE id = ?1",
            params![id],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, bool>(2)?,
                    row.get::<_, Option<String>>(3)?,
                ))
            },
        )
        .optional()?;
    let pull_request = &wait.pull_request;
    let changed = match stored {
        Some((head_oid, title, is_draft, state))
            if head_oid.as_deref() == Some(wait.head_oid.as_str()) =>
        {
            tx.execute(
                "UPDATE thread SET subject_title = ?2 WHERE id = ?1",
                params![id, pull_request.title],
            )?;
            title.as_deref() != Some(pull_request.title.as_str())
                || is_draft != pull_request.facts.is_draft
                || state.as_deref() != pull_request.facts.state.map(SubjectState::as_str)
        }
        _ => {
            let repository = &wait.repository;
            tx.execute(
                "INSERT INTO thread (
                    id, workflow_wait, subject_type, reason, subject_title, ci_from_viewer_pr,
                    ci_run_head_sha, updated_at, activity_at, ci_pr_checked_for, unread_remote,
                    local_unread, repo_full_name, repo_name, repo_owner, repo_owner_avatar_url,
                    owner_type, repo_private, repo_html_url
                ) VALUES (?1, 1, ?2, 'ci_activity', ?3, 1, ?4, ?5, ?5, ?5, 1, 0,
                    ?6, ?7, ?8, ?9, ?10, ?11, ?12)
                ON CONFLICT (id) DO UPDATE SET
                    subject_title = ?3, ci_run_head_sha = ?4, updated_at = ?5, activity_at = ?5,
                    ci_pr_checked_for = ?5, unread_remote = 1, local_unread = 0, is_done = 0,
                    last_read_at = NULL, unread_since = NULL, never_read_before = 0,
                    ci_passed_since = 0, check_status = NULL, repo_full_name = ?6, repo_name = ?7,
                    repo_owner = ?8, repo_owner_avatar_url = ?9, owner_type = ?10,
                    repo_private = ?11, repo_html_url = ?12",
                params![
                    id,
                    SubjectType::CheckSuite.as_str(),
                    pull_request.title,
                    wait.head_oid,
                    wait.since,
                    repository.full_name,
                    repository.name,
                    repository.owner_login,
                    repository.owner_avatar_url,
                    repository.owner_type.as_str(),
                    repository.is_private,
                    repository.html_url,
                ],
            )?;
            true
        }
    };
    store_ci_pull_request(tx, id, Some(pull_request))?;
    Ok(changed)
}

/// Drops the waits that are not in `listed`, as threads GitHub no longer lists. A row that stays
/// forgets its head commit, so a wait that comes back on the same commit is a new one.
fn end_workflow_waits(tx: &Transaction, listed: &HashSet<String>) -> rusqlite::Result<bool> {
    let mut ended = tx
        .prepare("SELECT id FROM thread WHERE workflow_wait = 1")?
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<String>>>()?;
    ended.retain(|id| !listed.contains(id));
    let changed = !not_done_among(tx, &ended)?.is_empty();
    drop_unlisted_in_tx(tx, &ended)?;
    let mut forget = tx.prepare("UPDATE thread SET ci_run_head_sha = NULL WHERE id = ?1")?;
    for id in &ended {
        forget.execute(params![id])?;
    }
    Ok(changed)
}

/// Puts every thread that is not Done back in the activity-check queue. Stored update events and head
/// commits stay, because a check needs them to tell a new update or push from one it has seen. CI
/// links stay, because no activity check affects them.
pub fn requeue_all(conn: &Connection) -> rusqlite::Result<usize> {
    conn.execute("UPDATE thread SET checked_for = NULL WHERE is_done = 0", [])
}

/// Puts one thread back in the activity-check queue.
pub fn requeue(conn: &Connection, id: &str) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE thread SET checked_for = NULL WHERE id = ?1",
        params![id],
    )?;
    Ok(())
}

/// Puts the live threads that get a full activity check back in the activity-check queue: those
/// never read, or updated after their anchor (`needs_events`). Team handles only change how events
/// after the anchor are classified, so every other thread keeps its result. CI links never depend
/// on teams and stay.
pub fn requeue_full_checks(conn: &Connection) -> rusqlite::Result<usize> {
    let tx = conn.unchecked_transaction()?;
    let ids: Vec<String> = {
        let mut stmt = tx.prepare(&format!(
            "SELECT t.id, t.updated_at, {ANCHOR_SQL} FROM thread t WHERE t.is_done = 0"
        ))?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
            ))
        })?;
        let mut ids = Vec::new();
        for row in rows {
            let (id, updated_at, anchor) = row?;
            if needs_events(&updated_at, anchor.as_deref()) {
                ids.push(id);
            }
        }
        ids
    };
    {
        let mut requeue = tx.prepare("UPDATE thread SET checked_for = NULL WHERE id = ?1")?;
        for id in &ids {
            requeue.execute(params![id])?;
        }
    }
    tx.commit()?;
    Ok(ids.len())
}

/// What storing an answer about a pull request did to one of its notifications.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StatusWrite {
    /// Whether anything the inbox shows or counts changed.
    pub changed: bool,
    /// The state the notification has now, when the answer changed it.
    pub new_state: Option<SubjectState>,
}

/// Stores what GitHub says of a pull request on one of its notifications: the state, and while it is
/// open the draft flag and the combined check status. Passing checks settle the failed run of a
/// CI notification, unless it failed at startup: such a run adds no check to the commit, so passing
/// checks say nothing about it. Nor do they settle a workflow wait, whose workflows have not run.
/// None of it is an update to the thread, and nothing here makes one unread. GitHub doesn't update a
/// pull request's notification when the user merges it, so this is how the app learns of that merge.
pub fn set_pull_request_status(
    conn: &Connection,
    id: &str,
    status: PullRequestStatus,
) -> rusqlite::Result<StatusWrite> {
    let checks = status.checks.map(|checks| match checks {
        ThreadCheckStatus::Passing => "passing",
        ThreadCheckStatus::Failing => "failing",
        ThreadCheckStatus::Running => "running",
    });
    // First, because the draft flag and the check status belong to an open pull request only.
    let state_changed = conn.execute(
        "UPDATE thread SET subject_state = ?2
         WHERE id = ?1 AND ?2 IS NOT NULL AND subject_state IS NOT ?2",
        params![id, status.state.map(SubjectState::as_str)],
    )? > 0;
    let is_draft = "(?2 AND t.subject_state IS 'open')";
    let check_status = "CASE WHEN t.subject_state IS 'open' THEN ?3 END";
    let passed_since = format!(
        "(t.ci_passed_since OR (?4 AND t.workflow_wait = 0 AND t.ci_pr_number IS NOT NULL
            AND {LOUD_RUN_SQL} AND t.ci_outcome IS NOT 'startup_failure'))"
    );
    let rest_changed = conn.execute(
        &format!(
            "UPDATE thread AS t
             SET is_draft = {is_draft}, check_status = {check_status},
                ci_passed_since = {passed_since}
             WHERE t.id = ?1 AND (t.is_draft IS NOT {is_draft}
                OR t.check_status IS NOT {check_status}
                OR t.ci_passed_since IS NOT {passed_since})"
        ),
        params![
            id,
            status.is_draft,
            checks,
            status.checks == Some(ThreadCheckStatus::Passing)
        ],
    )? > 0;
    Ok(StatusWrite {
        changed: state_changed || rest_changed,
        new_state: status.state.filter(|_| state_changed),
    })
}

pub fn set_subject_number(conn: &Connection, id: &str, number: i64) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE thread SET subject_number = ?2 WHERE id = ?1",
        params![id, number],
    )?;
    Ok(())
}

/// Every listed row with the action queue applied, without writing the thread rows. A pull request
/// lists as one row (see `rows`). A queued done counts as Done, so its thread is left out unless it
/// is bookmarked or has a reminder, which then stays with no attention items (as `mark_done_local`
/// leaves it).
/// Auto-done's Done stops applying once it is failing, so the thread lists as before until GitHub
/// takes it. A queued read lists the thread and every item read. A queued subscription change sets
/// `unsubscribed`. A thread the activity check has not read yet is left out. Newest activity first.
pub fn list_for_ui(conn: &Connection) -> rusqlite::Result<Vec<Thread>> {
    list_threads(conn, None, Listing::Lists)
}

/// The rows of `list_for_ui` that the notifications `ids` belong to, each whole, in the same order.
/// An id that does not exist, or whose row does not list, adds nothing.
pub fn list_for_ui_ids(conn: &Connection, ids: &[String]) -> rusqlite::Result<Vec<Thread>> {
    list_threads(conn, Some(ids), Listing::Lists)
}

/// `list_for_ui_ids`, with the rows that no list shows as Done rows.
pub(crate) fn search_rows(conn: &Connection, ids: &[String]) -> rusqlite::Result<Vec<Thread>> {
    list_threads(conn, Some(ids), Listing::Search)
}

/// Every row that is Done, whether or not another list shows it, newest activity first. A queued Done
/// counts as Done.
pub fn list_done(conn: &Connection) -> rusqlite::Result<Vec<Thread>> {
    // A Done row always holds a Done notification, but a row that holds one can still be in the inbox.
    let ids = conn
        .prepare(&format!(
            "SELECT t.id FROM thread t LEFT JOIN action_queue q ON q.thread_id = t.id WHERE {done}",
            done = done_sql(),
        ))?
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<String>>>()?;
    let mut rows = search_rows(conn, &ids)?;
    rows.retain(|row| row.is_done);
    Ok(rows)
}

/// The query for the ids of every stored thread in the rows to list. With `filtered`, those are the
/// rows of the thread ids in the JSON array `?1`. Without, every row that holds a thread that is
/// bookmarked, has a reminder, or is not Done.
fn member_ids_sql(filtered: bool) -> String {
    // Separate branches rather than one `OR`, so each can use its own index to filter: bookmarked
    // rows (any done state) use `thread_bookmarked_updated`, rows with a reminder (any done state)
    // use `thread_reminder`, and the rest use `thread_done_updated` without reading Done rows.
    // `UNION` drops the rows that two branches find. The filtered scan starts from the ids and looks
    // each up by primary key, because the planner would otherwise walk every not-Done row through
    // `thread_done_updated`.
    let keys = if filtered {
        format!(
            "SELECT DISTINCT {ROW_KEY_SQL} AS row_key
             FROM json_each(?1) j CROSS JOIN thread t ON t.id = j.value"
        )
    } else {
        let hidden = action_queue::hides_as_done();
        format!(
            "SELECT {ROW_KEY_SQL} AS row_key
             FROM thread t
             WHERE t.bookmarked = 1 AND {THREAD_CHECKED_SQL}
             UNION
             SELECT {ROW_KEY_SQL}
             FROM thread t
             WHERE t.reminder_at IS NOT NULL AND {THREAD_CHECKED_SQL}
             UNION
             SELECT {ROW_KEY_SQL}
             FROM thread t
             LEFT JOIN action_queue q ON q.thread_id = t.id
             WHERE t.bookmarked = 0 AND t.is_done = 0 AND NOT {hidden} AND {THREAD_CHECKED_SQL}"
        )
    };
    format!("SELECT t.id FROM ({keys}) k CROSS JOIN thread t ON {ROW_KEY_SQL} = k.row_key")
}

/// The id of one stored notification in each row that `list_for_ui` may list.
pub fn one_id_per_row(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    conn.prepare(&format!(
        "SELECT MIN(t.id) FROM ({members}) m CROSS JOIN thread t ON t.id = m.id
         GROUP BY {ROW_KEY_SQL}",
        members = member_ids_sql(false),
    ))?
    .query_map([], |row| row.get(0))?
    .collect()
}

fn list_threads(
    conn: &Connection,
    ids: Option<&[String]>,
    listing: Listing,
) -> rusqlite::Result<Vec<Thread>> {
    // The ids go in as one JSON array, so a list of any size uses one parameter.
    let ids_json = ids.map(attention_events::ids_json);
    let member_ids = conn
        .prepare(&member_ids_sql(ids.is_some()))?
        .query_map(params_from_iter(ids_json.iter()), |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<String>>>()?;
    let hidden = action_queue::hides_as_done();
    let done = done_sql();
    let unread = format!("{THREAD_UNREAD_SQL} AND q.want_read IS NULL");
    let mut stmt = conn.prepare(&format!(
        "SELECT t.id, t.repo_full_name, t.repo_owner, t.repo_name, t.repo_private, {SHOWN_TYPE_SQL},
                {SHOWN_TITLE_SQL}, {SHOWN_NUMBER_SQL}, t.reason, t.owner_type, t.is_author,
                {unread},
                t.updated_at, t.bookmarked, {done} AS done,
                CASE WHEN {unread} THEN {ANCHOR_SQL} END,
                t.repo_owner_avatar_url, t.subject_state, t.close_reason, t.is_draft,
                COALESCE(q.want_ignored, t.unsubscribed),
                q.want_read IS NOT NULL, {hidden},
                COALESCE(t.subject_state = 'merged' AND t.head_branch_deletable = 1, 0),
                t.opened_by_bot, t.activity_at, t.author_login, t.author_avatar_url,
                t.author_association,
                CASE WHEN {LISTS_CHECK_STATUS_SQL} AND NOT {hidden} THEN t.check_status END,
                t.ci_from_viewer_pr,
                CASE WHEN t.subject_type = 'CheckSuite' THEN t.subject_title END,
                {ROW_KEY_SQL}, {THREAD_CHECKED_SQL} AS checked, t.subject_type = 'CheckSuite',
                {QUIET_RUN_SQL} AS quiet_run, {settled}, COALESCE(t.unread_since, t.last_read_at),
                t.reminder_at IS NOT NULL AS has_reminder, t.reminder_at, t.reminder_is_due,
                t.reminder_seen_at, t.advisory_id,
                CASE WHEN {deployment_known}
                    THEN t.deployment_workflow || ' #' || t.deployment_run_number
                END AS deployment_run,
                t.workflow_wait,
                -- By insertion, because a push can carry its commit's date, which may be older than an
                -- earlier push.
                CASE WHEN {unread} THEN (
                    SELECT u.before_oid FROM update_event u
                    WHERE u.thread_id = t.id AND u.kind = '{pushed}'
                      AND julianday(u.created_at) > julianday({ANCHOR_SQL})
                    ORDER BY u.rowid LIMIT 1
                ) END AS seen_head_oid
         FROM json_each(?1) j
         CROSS JOIN thread t ON t.id = j.value
         LEFT JOIN action_queue q ON q.thread_id = t.id",
        settled = settled_run_sql!(),
        deployment_known = deployment_known_sql!(),
        pushed = UpdateKind::Pushed.as_str(),
    ))?;
    // The full list reads every uncleared event and update, which is cheaper than naming the ids.
    let filter = ids.map(|_| member_ids.as_slice());
    let mut attention = match filter {
        Some(ids) => attention_events::for_ui_ids(conn, ids)?,
        None => attention_events::for_ui(conn)?,
    };
    let mut updates = update_events::for_ui(conn, filter)?;
    let members = stmt
        .query_map(params![attention_events::ids_json(&member_ids)], |row| {
            let repo_full_name: String = row.get(1)?;
            let owner_type = parse_text(9, &row.get::<_, String>(9)?, OwnerType::from_db)?;
            let id: String = row.get(0)?;
            let mut items = attention.remove(&id).unwrap_or_default();
            if row.get::<_, bool>(22)? {
                items.clear();
            } else if row.get::<_, bool>(21)? {
                for item in &mut items {
                    item.unread = false;
                }
            }
            let ci_title = row
                .get::<_, Option<String>>(31)?
                .and_then(|title| parse_title(&title));
            let is_run: bool = row.get(34)?;
            let standing = standing(row)?;
            let thread = Thread {
                row_key: row.get(32)?,
                notification_ids: vec![id.clone()],
                can_unsubscribe: true,
                failed_workflows: Vec::new(),
                workflows_need_approval: false,
                attention: items,
                id: id.clone(),
                repo_full_name,
                org_login: row.get(2)?,
                org_avatar_url: row.get(16)?,
                repo_name: row.get(3)?,
                is_private: row.get(4)?,
                subject_type: parse_subject_type(row, 5)?,
                title: row.get(6)?,
                number: row.get(7)?,
                advisory_id: row.get("advisory_id")?,
                deployment_run: row.get("deployment_run")?,
                reason: row.get(8)?,
                owner_type,
                is_author: row.get(10)?,
                is_from_viewer_pr: row.get(30)?,
                ci_outcome: ci_title.as_ref().map(|title| title.outcome),
                subject_state: parse_optional(row, 17, SubjectState::from_db)?,
                close_reason: parse_optional(row, 18, CloseReason::from_db)?,
                is_draft: row.get(19)?,
                unread: row.get(11)?,
                updated_at: row.get(12)?,
                // NULL only before the first check, and no row lists or dates from such a thread.
                activity_at: row.get::<_, Option<String>>(25)?.unwrap_or_default(),
                updates: Vec::new(),
                bookmarked: standing.bookmarked,
                reminder: reminder(row)?,
                unsubscribed: row.get(20)?,
                is_done: standing.done,
                new_since: row
                    .get::<_, Option<String>>(15)?
                    .map(|time| {
                        Ok::<_, rusqlite::Error>(NewSince {
                            time,
                            head_oid: row.get("seen_head_oid")?,
                        })
                    })
                    .transpose()?,
                branch_deletable: row.get(23)?,
                opened_by_bot: row.get(24)?,
                author_login: row.get(26)?,
                author_avatar_url: row.get(27)?,
                author_association: parse_optional(row, 28, AuthorAssociation::from_db)?,
                check_status: parse_optional(row, 29, ThreadCheckStatus::from_db)?,
            };
            Ok(Member {
                thread,
                standing,
                is_run,
                is_workflow_wait: row.get("workflow_wait")?,
                settled: row.get(36)?,
                workflow_name: ci_title.map(|title| title.workflow_name),
                read_at: row.get(37)?,
                updates: updates.remove(&id).unwrap_or_default(),
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows::build(members, listing))
}

/// The row key of each of `ids` that has a stored thread.
pub fn row_keys(conn: &Connection, ids: &[String]) -> rusqlite::Result<HashMap<String, String>> {
    conn.prepare(&format!(
        "SELECT t.id, {ROW_KEY_SQL} FROM json_each(?1) j CROSS JOIN thread t ON t.id = j.value"
    ))?
    .query_map(params![attention_events::ids_json(ids)], |row| {
        Ok((row.get(0)?, row.get(1)?))
    })?
    .collect()
}

/// The notification Mark as unread marks in each row that `ids` belong to, among those of `ids`: one
/// that is not Done before a Done one, then an own notification or loud run before a quiet run,
/// which is no real update, then the newest.
pub fn mark_unread_targets(conn: &Connection, ids: &[String]) -> rusqlite::Result<Vec<String>> {
    let done = done_sql();
    conn.prepare(&format!(
        "SELECT id FROM (
             SELECT t.id, ROW_NUMBER() OVER (
                 PARTITION BY {ROW_KEY_SQL}
                 ORDER BY {done}, {QUIET_RUN_SQL}, t.activity_at DESC, t.id
             ) AS place
             FROM json_each(?1) j
             CROSS JOIN thread t ON t.id = j.value
             LEFT JOIN action_queue q ON q.thread_id = t.id
         )
         WHERE place = 1"
    ))?
    .query_map(params![attention_events::ids_json(ids)], |row| row.get(0))?
    .collect()
}

/// The stored fields `links::thread_html_url` needs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinkFields {
    pub repo_html_url: String,
    pub subject_type: SubjectType,
    pub subject_url: Option<String>,
    pub subject_number: Option<i64>,
    /// The page of a release, a security advisory, or a deployment's workflow run, stored when the app read it from GitHub.
    pub subject_html_url: Option<String>,
    /// The URL fragment of the earliest new comment, and the attention anchor it was found for.
    pub first_new_fragment: Option<String>,
    pub first_new_anchor: Option<String>,
}

pub fn link_fields(conn: &Connection, id: &str) -> rusqlite::Result<Option<LinkFields>> {
    conn.query_row(
        &format!(
            "SELECT repo_html_url, {SHOWN_TYPE_SQL}, subject_url, {SHOWN_NUMBER_SQL},
                subject_html_url, first_new_fragment, first_new_anchor
             FROM thread t WHERE id = ?1"
        ),
        params![id],
        |row| {
            Ok(LinkFields {
                repo_html_url: row.get(0)?,
                subject_type: SubjectType::from_api(&row.get::<_, String>(1)?),
                subject_url: row.get(2)?,
                subject_number: row.get(3)?,
                subject_html_url: row.get(4)?,
                first_new_fragment: row.get(5)?,
                first_new_anchor: row.get(6)?,
            })
        },
    )
    .optional()
}

/// Stores a release thread's github.com page. The caller checks the URL first.
pub fn set_subject_html_url(conn: &Connection, id: &str, url: &str) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE thread SET subject_html_url = ?2 WHERE id = ?1",
        params![id, url],
    )?;
    Ok(())
}

pub fn set_local_unread(conn: &Connection, ids: &[String], unread: bool) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    {
        let mut stmt = tx.prepare(
            "UPDATE thread SET local_unread = ?2,
                unread_remote = CASE WHEN ?2 THEN unread_remote ELSE 0 END
             WHERE id = ?1",
        )?;
        for id in ids {
            stmt.execute(params![id, unread])?;
        }
    }
    tx.commit()
}

/// Clears both unread flags and records `read_at` as the read time. A thread that was unread keeps the read time it
/// had before, as `unread_since`, or the fact that it had none, as `never_read_before`, so the divider and the update
/// types survive Mark as unread. A second read keeps the first marker.
pub fn mark_read_local(conn: &Connection, ids: &[String], read_at: &str) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    mark_read_in_tx(&tx, ids, read_at)?;
    tx.commit()
}

/// `mark_read_local` inside the caller's transaction.
pub fn mark_read_in_tx(conn: &Connection, ids: &[String], read_at: &str) -> rusqlite::Result<()> {
    let mut stmt = conn.prepare(
        "UPDATE thread SET
            unread_since = CASE WHEN (local_unread OR unread_remote) AND NOT never_read_before
                THEN COALESCE(unread_since, last_read_at) ELSE unread_since END,
            never_read_before = never_read_before OR ((local_unread OR unread_remote)
                AND COALESCE(unread_since, last_read_at) IS NULL),
            local_unread = 0, unread_remote = 0, last_read_at = ?2
         WHERE id = ?1",
    )?;
    for id in ids {
        stmt.execute(params![id, read_at])?;
        attention_events::set_read(conn, id, None, true)?;
    }
    Ok(())
}

pub fn set_bookmarked(conn: &Connection, ids: &[String], bookmarked: bool) -> rusqlite::Result<()> {
    let bookmarked_at = bookmarked.then(|| rfc3339_secs(Timestamp::now()));
    let tx = conn.unchecked_transaction()?;
    {
        let mut stmt =
            tx.prepare("UPDATE thread SET bookmarked = ?2, bookmarked_at = ?3 WHERE id = ?1")?;
        for id in ids {
            stmt.execute(params![id, bookmarked, bookmarked_at])?;
        }
    }
    tx.commit()
}

/// Sets when to be reminded of the threads. A reminder that was due or seen is upcoming again.
pub fn set_reminder(conn: &Connection, ids: &[String], due_at: Timestamp) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE thread SET reminder_at = ?2, reminder_is_due = 0, reminder_seen_at = NULL
         WHERE id IN (SELECT value FROM json_each(?1))",
        params![attention_events::ids_json(ids), rfc3339_secs(due_at)],
    )?;
    Ok(())
}

pub fn remove_reminder(conn: &Connection, ids: &[String]) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE thread SET reminder_at = NULL, reminder_is_due = 0, reminder_seen_at = NULL
         WHERE id IN (SELECT value FROM json_each(?1))",
        params![attention_events::ids_json(ids)],
    )?;
    Ok(())
}

/// Records that the user saw the due reminders of the threads. One already seen keeps its time.
pub fn mark_reminders_seen(
    conn: &Connection,
    ids: &[String],
    seen_at: Timestamp,
) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE thread SET reminder_seen_at = ?2
         WHERE id IN (SELECT value FROM json_each(?1))
           AND reminder_is_due = 1 AND reminder_seen_at IS NULL",
        params![attention_events::ids_json(ids), rfc3339_secs(seen_at)],
    )?;
    Ok(())
}

/// Makes each upcoming reminder whose time has come due, and returns the ids of those threads.
pub fn mark_reminders_due(conn: &Connection, now: Timestamp) -> rusqlite::Result<Vec<String>> {
    conn.prepare(
        "UPDATE thread SET reminder_is_due = 1
         WHERE reminder_at IS NOT NULL AND reminder_at <= ?1 AND reminder_is_due = 0
         RETURNING id",
    )?
    .query_map(params![rfc3339_secs(now)], |row| row.get(0))?
    .collect()
}

/// When the next upcoming reminder comes due. Due and seen ones are left out: their time has passed.
pub fn next_reminder_due(conn: &Connection) -> rusqlite::Result<Option<Timestamp>> {
    let text: Option<String> = conn.query_row(
        "SELECT MIN(reminder_at) FROM thread
         WHERE reminder_at IS NOT NULL AND reminder_is_due = 0",
        [],
        |row| row.get(0),
    )?;
    Ok(text.map(|text| {
        text.parse()
            .expect("reminder times are written through `set_reminder`")
    }))
}

/// Removes each seen reminder whose time to leave has come, and returns how many.
pub fn remove_expired_reminders(conn: &Connection, now: Timestamp) -> rusqlite::Result<usize> {
    conn.execute(
        "UPDATE thread SET reminder_at = NULL, reminder_is_due = 0, reminder_seen_at = NULL
         WHERE reminder_at IS NOT NULL AND reminder_seen_at <= ?1",
        params![rfc3339_secs(now - SEEN_REMINDER_LIFETIME)],
    )
}

/// Stores `ignored` from GitHub's subscription response.
pub fn set_unsubscribed(
    conn: &Connection,
    ids: &[String],
    unsubscribed: bool,
) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    {
        let mut stmt = tx.prepare("UPDATE thread SET unsubscribed = ?2 WHERE id = ?1")?;
        for id in ids {
            stmt.execute(params![id, unsubscribed])?;
        }
    }
    tx.commit()
}

/// Done on GitHub, whether the app sent it or GitHub lists it as done.
pub fn mark_done_local(conn: &Connection, ids: &[String]) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    mark_done_on_github_in_tx(&tx, ids)?;
    tx.commit()
}

/// Hides every thread and clears its attention events. A thread with no bookmark and no reminder
/// also drops its cached conversation, which nothing shows and a fetch rebuilds. No check reads a
/// Done row, so an empty `activity_at` takes `updated_at`.
pub fn mark_done_on_github_in_tx(conn: &Connection, ids: &[String]) -> rusqlite::Result<()> {
    let mut hide = conn.prepare(
        "UPDATE thread SET is_done = 1, activity_at = COALESCE(activity_at, updated_at)
         WHERE id = ?1",
    )?;
    let mut drop_conversation = conn.prepare(
        "DELETE FROM conversation WHERE thread_id = ?1
           AND EXISTS (SELECT 1 FROM thread
                       WHERE id = ?1 AND bookmarked = 0 AND reminder_at IS NULL)",
    )?;
    for id in ids {
        attention_events::clear(conn, id, None)?;
        hide.execute(params![id])?;
        drop_conversation.execute(params![id])?;
    }
    Ok(())
}

/// GitHub no longer lists these threads. A thread that is bookmarked or has a reminder is hidden
/// with its attention events cleared, and every other one is deleted. No check reads a Done row, so
/// an empty `activity_at` takes `updated_at`.
pub fn drop_unlisted_in_tx(tx: &Transaction, ids: &[String]) -> rusqlite::Result<()> {
    let mut keep = tx.prepare(
        "UPDATE thread SET is_done = 1, activity_at = COALESCE(activity_at, updated_at)
         WHERE id = ?1 AND (bookmarked = 1 OR reminder_at IS NOT NULL)",
    )?;
    let mut delete =
        tx.prepare("DELETE FROM thread WHERE id = ?1 AND bookmarked = 0 AND reminder_at IS NULL")?;
    for id in ids {
        attention_events::clear(tx, id, None)?;
        keep.execute(params![id])?;
        delete.execute(params![id])?;
    }
    Ok(())
}

/// Every thread the walk did not list, hidden or not, except workflow waits, which GitHub never
/// lists.
pub fn missing_since_reconcile(
    conn: &Connection,
    ids_seen: &HashSet<String>,
) -> rusqlite::Result<Vec<String>> {
    let mut stmt = conn.prepare("SELECT id FROM thread WHERE workflow_wait = 0 ORDER BY id")?;
    let ids = stmt
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(ids
        .into_iter()
        .filter(|id| !ids_seen.contains(id))
        .collect())
}

/// Whether the row `id` is a workflow wait. An id with no row is not one.
pub fn is_workflow_wait(conn: &Connection, id: &str) -> rusqlite::Result<bool> {
    let wait = conn
        .query_row(
            "SELECT workflow_wait FROM thread WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )
        .optional()?;
    Ok(wait == Some(true))
}

/// The ids among `ids` whose row is not done.
pub fn not_done_among(conn: &Connection, ids: &[String]) -> rusqlite::Result<Vec<String>> {
    let mut stmt = conn.prepare("SELECT is_done FROM thread WHERE id = ?1")?;
    let mut visible = Vec::new();
    for id in ids {
        if stmt
            .query_row(params![id], |row| row.get::<_, bool>(0))
            .optional()?
            == Some(false)
        {
            visible.push(id.clone());
        }
    }
    Ok(visible)
}

/// The `is_done` and `updated_at` stored for a thread, or `None` without a row.
pub fn done_state(conn: &Connection, id: &str) -> rusqlite::Result<Option<(bool, String)>> {
    conn.query_row(
        "SELECT is_done, updated_at FROM thread WHERE id = ?1",
        params![id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .optional()
}

pub fn set_updated_at(tx: &Transaction, id: &str, updated_at: &str) -> rusqlite::Result<()> {
    tx.execute(
        "UPDATE thread SET updated_at = ?2 WHERE id = ?1",
        params![id, updated_at],
    )?;
    Ok(())
}

/// One notification, as the alert triggers read it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AlertRow {
    pub id: String,
    /// The key of the inbox row it belongs to.
    pub row_key: String,
    pub title: String,
    pub is_done: bool,
    pub activity_at: String,
    pub unread: bool,
    /// Whether its row is bookmarked, through this notification or another one.
    pub bookmarked: bool,
    pub is_author: bool,
    pub is_from_viewer_pr: bool,
    /// Whether it is a row the app made for a pull request whose workflows wait for approval.
    pub is_workflow_wait: bool,
    pub subject_type: SubjectType,
    pub subject_state: Option<SubjectState>,
    pub repo_full_name: String,
    pub repo_owner: String,
}

/// Every notification that is in the inbox and not queued as Done, newest activity first, with what
/// the alert triggers read. A notification its row leaves out (`rows::parts`) is not one. A CI
/// thread waiting for the lookup of its latest update is left out even while it shows, because its
/// stored outcome is of the run before. It counts as new activity once the lookup answers.
pub fn alert_rows(conn: &Connection) -> rusqlite::Result<Vec<AlertRow>> {
    let done = done_sql();
    let mut stmt = conn.prepare(&format!(
        "SELECT t.id, t.subject_title, t.activity_at,
                {THREAD_UNREAD_SQL}, t.bookmarked, t.is_author, t.subject_type,
                t.subject_state, t.repo_full_name, t.repo_owner,
                t.ci_from_viewer_pr, {ROW_KEY_SQL}, t.workflow_wait, {done} AS done,
                t.reminder_at IS NOT NULL AS has_reminder,
                {THREAD_CHECKED_SQL} AS checked, {QUIET_RUN_SQL} AS quiet_run,
                q.want_done IS NULL AND (t.subject_type <> 'CheckSuite'
                    OR t.ci_pr_checked_for IS t.updated_at) AS alertable
         FROM ({members}) m
         CROSS JOIN thread t ON t.id = m.id
         LEFT JOIN action_queue q ON q.thread_id = t.id
         ORDER BY t.activity_at DESC, t.id",
        members = member_ids_sql(false),
    ))?;
    // Each notification with its part's input and whether it may alert.
    let members = stmt
        .query_map([], |row| {
            let alert = AlertRow {
                id: row.get(0)?,
                row_key: row.get(11)?,
                title: row.get(1)?,
                is_done: false,
                // NULL only before the first check, and no such thread is in the inbox.
                activity_at: row.get::<_, Option<String>>(2)?.unwrap_or_default(),
                unread: row.get(3)?,
                bookmarked: false,
                is_author: row.get(5)?,
                is_from_viewer_pr: row.get(10)?,
                is_workflow_wait: row.get(12)?,
                subject_type: parse_subject_type(row, 6)?,
                subject_state: parse_optional(row, 7, SubjectState::from_db)?,
                repo_full_name: row.get(8)?,
                repo_owner: row.get(9)?,
            };
            Ok((alert, standing(row)?, row.get::<_, bool>("alertable")?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let parts = rows::parts_by_key(
        members
            .iter()
            .map(|(alert, standing, _)| (alert.row_key.as_str(), *standing)),
    );
    let bookmarked: HashSet<String> = members
        .iter()
        .zip(&parts)
        .filter(|((_, standing, _), part)| **part != Part::Out && standing.bookmarked)
        .map(|((alert, _, _), _)| alert.row_key.clone())
        .collect();
    Ok(members
        .into_iter()
        .zip(parts)
        .filter(|((_, _, alertable), part)| *part == Part::Live && *alertable)
        .map(|((alert, _, _), _)| AlertRow {
            bookmarked: bookmarked.contains(&alert.row_key),
            ..alert
        })
        .collect())
}

/// The ids of the `Part::Live` notifications of the row `thread_id` belongs to, most recently updated
/// first.
pub fn live_row_ids(conn: &Connection, thread_id: &str) -> rusqlite::Result<Vec<String>> {
    let done = done_sql();
    let mut stmt = conn.prepare(&format!(
        "SELECT t.id, {done} AS done, {THREAD_CHECKED_SQL} AS checked, t.bookmarked,
                t.reminder_at IS NOT NULL AS has_reminder, {QUIET_RUN_SQL} AS quiet_run
         FROM ({members}) m
         CROSS JOIN thread t ON t.id = m.id
         LEFT JOIN action_queue q ON q.thread_id = t.id
         ORDER BY t.updated_at DESC, t.id",
        members = member_ids_sql(true),
    ))?;
    let (ids, standings): (Vec<String>, Vec<Standing>) = stmt
        .query_map(
            params![attention_events::ids_json(&[thread_id.to_owned()])],
            |row| Ok((row.get(0)?, standing(row)?)),
        )?
        .collect::<rusqlite::Result<Vec<(String, Standing)>>>()?
        .into_iter()
        .unzip();
    Ok(ids
        .into_iter()
        .zip(rows::parts(&standings))
        .filter(|(_, part)| *part == Part::Live)
        .map(|(id, _)| id)
        .collect())
}

/// Whether any stored notification of the row `thread_id` belongs to has a reminder, Done ones
/// included.
pub fn row_has_reminder(conn: &Connection, thread_id: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        &format!(
            "SELECT EXISTS (SELECT 1 FROM ({members}) m CROSS JOIN thread t ON t.id = m.id
                            WHERE t.reminder_at IS NOT NULL)",
            members = member_ids_sql(true),
        ),
        params![attention_events::ids_json(&[thread_id.to_owned()])],
        |row| row.get(0),
    )
}

/// A notification of a pull request that is in the inbox: the pull request's own, or a CI
/// notification of one of its runs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LivePullRequestNotification {
    pub id: String,
    /// The key of the inbox row it belongs to.
    pub row_key: String,
    pub repo_owner: String,
    pub repo_name: String,
    pub number: i64,
    /// Whether the pull request is open, as far as this notification knows.
    pub is_open: bool,
    /// Whether this notification says that the user opened the pull request or can write to its
    /// repository.
    pub is_actionable: bool,
    pub is_author: bool,
    pub is_merged: bool,
    /// `None` until this notification has a branch answer.
    pub head_branch_exists: Option<bool>,
}

/// Every `Part::Live` notification of a pull request, newest first.
pub fn live_pull_request_notifications(
    conn: &Connection,
) -> rusqlite::Result<Vec<LivePullRequestNotification>> {
    let done = done_sql();
    let mut stmt = conn.prepare(&format!(
        "SELECT t.id, {ROW_KEY_SQL}, t.repo_owner, t.repo_name, {SHOWN_NUMBER_SQL},
                t.subject_state IS 'open', {actionable}, {done} AS done,
                {THREAD_CHECKED_SQL} AS checked, t.bookmarked, {QUIET_RUN_SQL} AS quiet_run,
                t.is_author, t.subject_state IS 'merged' AS merged, t.head_branch_exists,
                t.reminder_at IS NOT NULL AS has_reminder
         FROM ({members}) m
         CROSS JOIN thread t ON t.id = m.id
         LEFT JOIN action_queue q ON q.thread_id = t.id
         WHERE {ROW_KEY_SQL} <> t.id
         ORDER BY t.updated_at DESC, t.id",
        actionable = actionable_sql!(),
        members = member_ids_sql(false),
    ))?;
    let members = stmt
        .query_map([], |row| {
            let notification = LivePullRequestNotification {
                id: row.get(0)?,
                row_key: row.get(1)?,
                repo_owner: row.get(2)?,
                repo_name: row.get(3)?,
                number: row.get(4)?,
                is_open: row.get(5)?,
                is_actionable: row.get(6)?,
                is_author: row.get("is_author")?,
                is_merged: row.get("merged")?,
                head_branch_exists: row.get("head_branch_exists")?,
            };
            Ok((notification, standing(row)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let parts = rows::parts_by_key(
        members
            .iter()
            .map(|(notification, standing)| (notification.row_key.as_str(), *standing)),
    );
    Ok(members
        .into_iter()
        .zip(parts)
        .filter(|(_, part)| *part == Part::Live)
        .map(|((notification, _), _)| notification)
        .collect())
}

/// The unread count of the app icon: the unread rows in Inbox.
pub fn unread_item_count(conn: &Connection) -> rusqlite::Result<i64> {
    Ok(count_unread(&list_for_ui(conn)?))
}

/// The rows of `rows` that count as unread. A row that is not Done counts once when it is unread as
/// a whole or holds an unread event item. A whole-thread item is as unread as its row, and a team
/// review request never counts.
pub fn count_unread(rows: &[Thread]) -> i64 {
    rows.iter()
        .filter(|row| {
            !row.is_done
                && (row.unread
                    || row.attention.iter().any(|item| {
                        item.unread
                            && !item.category.is_whole_thread()
                            && item.category.is_alertable()
                    }))
        })
        .count() as i64
}

#[cfg(test)]
#[path = "threads_tests.rs"]
mod tests;
