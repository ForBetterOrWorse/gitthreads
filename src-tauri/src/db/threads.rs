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
use crate::github::graphql::{BotAuthor, LinkedPullRequest, PullRequestStatus, ThreadAuthor};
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

/// Which rows of `thread` wait for their lookup, with the CI subject type as `?1`.
const CI_WAITING_SQL: &str =
    "is_done = 0 AND subject_type = ?1 AND ci_pr_checked_for IS NOT updated_at";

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
/// checks say nothing about it. None of it is an update to the thread, and nothing here makes one
/// unread. GitHub doesn't update a pull request's notification when the user merges it, so this is
/// how the app learns of that merge.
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
        "(t.ci_passed_since OR (?4 AND t.ci_pr_number IS NOT NULL AND {LOUD_RUN_SQL}
            AND t.ci_outcome IS NOT 'startup_failure'))"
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
pub fn mark_read_in_tx(tx: &Transaction, ids: &[String], read_at: &str) -> rusqlite::Result<()> {
    let mut stmt = tx.prepare(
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
        attention_events::set_read(tx, id, None, true)?;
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
pub fn mark_done_on_github_in_tx(tx: &Transaction, ids: &[String]) -> rusqlite::Result<()> {
    let mut hide = tx.prepare(
        "UPDATE thread SET is_done = 1, activity_at = COALESCE(activity_at, updated_at)
         WHERE id = ?1",
    )?;
    let mut drop_conversation = tx.prepare(
        "DELETE FROM conversation WHERE thread_id = ?1
           AND EXISTS (SELECT 1 FROM thread
                       WHERE id = ?1 AND bookmarked = 0 AND reminder_at IS NULL)",
    )?;
    for id in ids {
        attention_events::clear(tx, id, None)?;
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

/// Every thread the walk did not list, hidden or not.
pub fn missing_since_reconcile(
    conn: &Connection,
    ids_seen: &HashSet<String>,
) -> rusqlite::Result<Vec<String>> {
    let mut stmt = conn.prepare("SELECT id FROM thread ORDER BY id")?;
    let ids = stmt
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(ids
        .into_iter()
        .filter(|id| !ids_seen.contains(id))
        .collect())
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
    pub subject_type: SubjectType,
    pub subject_state: Option<SubjectState>,
    pub repo_full_name: String,
    pub repo_owner: String,
    pub owner_type: OwnerType,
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
                t.subject_state, t.repo_full_name, t.repo_owner, t.owner_type,
                t.ci_from_viewer_pr, {ROW_KEY_SQL}, {done} AS done,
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
                row_key: row.get(12)?,
                title: row.get(1)?,
                is_done: false,
                // NULL only before the first check, and no such thread is in the inbox.
                activity_at: row.get::<_, Option<String>>(2)?.unwrap_or_default(),
                unread: row.get(3)?,
                bookmarked: false,
                is_author: row.get(5)?,
                is_from_viewer_pr: row.get(11)?,
                subject_type: parse_subject_type(row, 6)?,
                subject_state: parse_optional(row, 7, SubjectState::from_db)?,
                repo_full_name: row.get(8)?,
                repo_owner: row.get(9)?,
                owner_type: parse_text(10, &row.get::<_, String>(10)?, OwnerType::from_db)?,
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
mod tests {
    use super::*;
    use crate::db::attention_events::NewAttentionEvent;
    use crate::db::test_support::temp_db;
    use crate::dto::{AttentionCategory, UpdateKind};
    use crate::github::test_support::linked_pull_request;

    fn notification(id: &str, updated_at: &str, unread: bool) -> Notification {
        serde_json::from_str(&format!(
            r#"{{
              "id": "{id}",
              "unread": {unread},
              "reason": "review_requested",
              "updated_at": "{updated_at}",
              "last_read_at": null,
              "subject": {{
                "title": "Fix the thing",
                "url": "https://api.github.com/repos/octo-org/octo-repo/pulls/42",
                "latest_comment_url": null,
                "type": "PullRequest"
              }},
              "repository": {{
                "name": "octo-repo",
                "full_name": "octo-org/octo-repo",
                "private": true,
                "html_url": "https://github.com/octo-org/octo-repo",
                "owner": {{ "login": "octo-org", "avatar_url": "https://avatars.githubusercontent.com/u/1?v=4", "type": "Organization" }}
              }}
            }}"#
        ))
        .unwrap()
    }

    /// Upserts a pull request and, for a new row, fills `activity_at` as its first check would.
    fn upsert(conn: &mut Connection, n: &Notification, number: Option<i64>) -> UpsertOutcome {
        let tx = conn.transaction().unwrap();
        let outcome = upsert_from_notification(&tx, n, SubjectType::PullRequest, number).unwrap();
        tx.execute(
            "UPDATE thread SET activity_at = updated_at WHERE id = ?1 AND activity_at IS NULL",
            params![n.id],
        )
        .unwrap();
        tx.commit().unwrap();
        outcome
    }

    fn event(id: &str, category: AttentionCategory, created_at: &str) -> NewAttentionEvent {
        NewAttentionEvent {
            event_id: id.to_owned(),
            category,
            created_at: created_at.to_owned(),
            fragment: None,
            teams: Vec::new(),
        }
    }

    fn store_events(conn: &Connection, thread_id: &str, events: &[NewAttentionEvent]) {
        attention_events::insert_new(conn, thread_id, events).unwrap();
    }

    fn uncleared(conn: &Connection) -> i64 {
        conn.query_row(
            "SELECT COUNT(*) FROM attention_event WHERE cleared = 0",
            [],
            |row| row.get(0),
        )
        .unwrap()
    }

    fn unread_events(conn: &Connection) -> i64 {
        conn.query_row(
            "SELECT COUNT(*) FROM attention_event WHERE read = 0",
            [],
            |row| row.get(0),
        )
        .unwrap()
    }

    fn ids(values: &[&str]) -> Vec<String> {
        values.iter().map(|v| v.to_string()).collect()
    }

    fn column<T: rusqlite::types::FromSql>(conn: &Connection, id: &str, column: &str) -> T {
        conn.query_row(
            &format!("SELECT {column} FROM thread WHERE id = ?1"),
            params![id],
            |row| row.get(0),
        )
        .unwrap()
    }

    #[test]
    fn should_insert_a_new_thread_and_report_it() {
        let (_dir, mut conn) = temp_db();
        let outcome = upsert(
            &mut conn,
            &notification("1", "2026-11-16T06:00:00Z", true),
            Some(42),
        );
        assert_eq!(
            outcome,
            UpsertOutcome {
                is_new: true,
                updated_at_changed: false,
                was_done: false
            }
        );
        assert_eq!(column::<i64>(&conn, "1", "subject_number"), 42);
        assert_eq!(column::<String>(&conn, "1", "owner_type"), "Organization");
        assert!(!column::<bool>(&conn, "1", "is_author"));
    }

    #[test]
    fn should_keep_local_unread_when_updated_at_is_equal() {
        let (_dir, mut conn) = temp_db();
        let n = notification("1", "2026-11-16T06:00:00Z", false);
        upsert(&mut conn, &n, Some(42));
        set_local_unread(&conn, &ids(&["1"]), true).unwrap();
        let outcome = upsert(&mut conn, &n, Some(42));
        assert!(!outcome.updated_at_changed);
        assert!(column::<bool>(&conn, "1", "local_unread"));
        assert_eq!(unread_item_count(&conn).unwrap(), 1);
    }

    #[test]
    fn should_clear_unsubscribed_when_updated_at_is_newer() {
        let (_dir, mut conn) = temp_db();
        upsert(
            &mut conn,
            &notification("1", "2026-11-16T06:00:00Z", false),
            Some(42),
        );
        set_unsubscribed(&conn, &ids(&["1"]), true).unwrap();
        upsert(
            &mut conn,
            &notification("1", "2026-11-16T06:00:00Z", false),
            Some(42),
        );
        assert!(column::<bool>(&conn, "1", "unsubscribed"));
        upsert(
            &mut conn,
            &notification("1", "2026-11-16T07:00:00Z", false),
            Some(42),
        );
        assert!(!column::<bool>(&conn, "1", "unsubscribed"));
    }

    #[test]
    fn should_set_and_clear_unsubscribed_and_list_it() {
        let (_dir, mut conn) = temp_db();
        upsert(
            &mut conn,
            &notification("1", "2026-11-16T06:00:00Z", false),
            Some(42),
        );
        set_unsubscribed(&conn, &ids(&["1"]), true).unwrap();
        assert!(list_for_ui(&conn).unwrap()[0].unsubscribed);
        set_unsubscribed(&conn, &ids(&["1"]), false).unwrap();
        assert!(!list_for_ui(&conn).unwrap()[0].unsubscribed);
    }

    #[test]
    fn should_clear_local_unread_when_updated_at_is_newer() {
        let (_dir, mut conn) = temp_db();
        upsert(
            &mut conn,
            &notification("1", "2026-11-16T06:00:00Z", false),
            Some(42),
        );
        set_local_unread(&conn, &ids(&["1"]), true).unwrap();
        let outcome = upsert(
            &mut conn,
            &notification("1", "2026-11-16T07:00:00Z", false),
            Some(42),
        );
        assert!(outcome.updated_at_changed);
        assert!(!column::<bool>(&conn, "1", "local_unread"));
        assert_eq!(unread_item_count(&conn).unwrap(), 0);
    }

    #[test]
    fn should_keep_a_bookmarked_thread_as_done_and_return_it_from_the_list() {
        let (_dir, mut conn) = temp_db();
        upsert(
            &mut conn,
            &notification("1", "2026-11-16T06:00:00Z", true),
            Some(42),
        );
        set_bookmarked(&conn, &ids(&["1"]), true).unwrap();
        mark_done_local(&conn, &ids(&["1"])).unwrap();
        assert!(column::<bool>(&conn, "1", "is_done"));
        let listed = list_for_ui(&conn).unwrap();
        assert_eq!(listed.len(), 1);
        assert!(listed[0].is_done && listed[0].bookmarked);
    }

    #[test]
    fn should_hide_an_unbookmarked_thread_and_drop_its_conversation_on_done() {
        let (_dir, mut conn) = temp_db();
        upsert(
            &mut conn,
            &notification("1", "2026-11-16T06:00:00Z", true),
            Some(42),
        );
        crate::db::conversations::put(&conn, "1", "2026-11-16T06:00:00Z", 1, "{}", 0).unwrap();
        mark_done_local(&conn, &ids(&["1"])).unwrap();
        let threads: i64 = conn
            .query_row("SELECT COUNT(*) FROM thread", [], |row| row.get(0))
            .unwrap();
        let conversations: i64 = conn
            .query_row("SELECT COUNT(*) FROM conversation", [], |row| row.get(0))
            .unwrap();
        assert_eq!((threads, conversations), (1, 0));
        assert!(column::<bool>(&conn, "1", "is_done"));
        assert!(list_for_ui(&conn).unwrap().is_empty());
    }

    #[test]
    fn should_keep_a_thread_with_a_reminder_as_done_until_the_reminder_is_removed() {
        let (_dir, mut conn) = temp_db();
        for (id, number) in [("1", 41), ("2", 42)] {
            upsert(
                &mut conn,
                &notification(id, "2026-11-16T06:00:00Z", true),
                Some(number),
            );
            crate::db::conversations::put(&conn, id, "2026-11-16T06:00:00Z", 1, "{}", 0).unwrap();
        }
        set_reminder(&conn, &ids(&["1", "2"]), Timestamp::UNIX_EPOCH).unwrap();
        let listed = |conn: &Connection| -> Vec<(String, bool)> {
            list_for_ui(conn)
                .unwrap()
                .into_iter()
                .map(|thread| (thread.id, thread.is_done))
                .collect()
        };
        let drop_unlisted = |conn: &Connection, dropped: &[&str]| {
            let tx = conn.unchecked_transaction().unwrap();
            drop_unlisted_in_tx(&tx, &ids(dropped)).unwrap();
            tx.commit().unwrap();
        };
        let both_done = [("1".to_owned(), true), ("2".to_owned(), true)];

        // One is marked Done first, and GitHub drops the other while it is in the inbox.
        mark_done_local(&conn, &ids(&["1"])).unwrap();
        drop_unlisted(&conn, &["2"]);
        assert_eq!(listed(&conn), both_done);
        drop_unlisted(&conn, &["1"]);
        assert_eq!(listed(&conn), both_done);
        let conversations: i64 = conn
            .query_row("SELECT COUNT(*) FROM conversation", [], |row| row.get(0))
            .unwrap();
        assert_eq!(conversations, 2);

        remove_reminder(&conn, &ids(&["1"])).unwrap();
        assert_eq!(listed(&conn), [("2".to_owned(), true)]);
        drop_unlisted(&conn, &["1"]);
        assert_eq!(done_state(&conn, "1").unwrap(), None);
    }

    #[test]
    fn should_move_a_reminder_from_upcoming_to_due_to_seen_to_gone_on_time() {
        let (_dir, mut conn) = temp_db();
        upsert(
            &mut conn,
            &notification("1", "2026-11-16T06:00:00Z", true),
            Some(42),
        );
        let one = ids(&["1"]);
        let time = |text: &str| text.parse::<Timestamp>().unwrap();
        let reminder = |conn: &Connection| list_for_ui(conn).unwrap()[0].reminder.clone();
        let state = |is_due: bool, leaves_at: Option<&str>| {
            Some(ThreadReminder {
                due_at: "2026-11-17T09:00:00Z".to_owned(),
                is_due,
                leaves_at: leaves_at.map(str::to_owned),
            })
        };
        let upcoming = state(false, None);
        let seen = state(false, Some("2026-11-25T10:00:00Z"));
        set_reminder(&conn, &one, time("2026-11-17T09:00:00Z")).unwrap();

        mark_reminders_seen(&conn, &one, time("2026-11-17T08:00:00Z")).unwrap();
        assert_eq!(reminder(&conn), upcoming, "seen before due");
        let due = mark_reminders_due(&conn, time("2026-11-17T08:59:59Z")).unwrap();
        assert!(due.is_empty(), "just before the time: {due:?}");
        assert_eq!(reminder(&conn), upcoming);
        let due = mark_reminders_due(&conn, time("2026-11-17T09:00:00Z")).unwrap();
        assert_eq!(due, one, "at the time");
        assert_eq!(reminder(&conn), state(true, None));
        let due = mark_reminders_due(&conn, time("2026-11-17T09:00:01Z")).unwrap();
        assert!(due.is_empty(), "already due: {due:?}");
        assert_eq!(
            remove_expired_reminders(&conn, time("2027-01-01T00:00:00Z")).unwrap(),
            0,
            "a due reminder stays until seen"
        );

        mark_reminders_seen(&conn, &one, time("2026-11-18T10:00:00Z")).unwrap();
        assert_eq!(reminder(&conn), seen);
        mark_reminders_seen(&conn, &one, time("2026-11-20T10:00:00Z")).unwrap();
        assert_eq!(reminder(&conn), seen, "seen again");

        let removed = remove_expired_reminders(&conn, time("2026-11-25T09:59:59Z")).unwrap();
        assert_eq!((removed, reminder(&conn)), (0, seen), "just before 7 days");
        for now in ["2026-11-25T10:00:00Z", "2026-11-25T10:00:01Z"] {
            conn.execute(
                "UPDATE thread SET reminder_at = '2026-11-17T09:00:00Z', reminder_is_due = 1,
                    reminder_seen_at = '2026-11-18T10:00:00Z'",
                [],
            )
            .unwrap();
            let removed = remove_expired_reminders(&conn, time(now)).unwrap();
            assert_eq!((removed, reminder(&conn)), (1, None), "{now}");
        }

        set_reminder(&conn, &one, time("2026-11-17T09:00:00Z")).unwrap();
        mark_reminders_due(&conn, time("2026-11-18T00:00:00Z")).unwrap();
        mark_reminders_seen(&conn, &one, time("2026-11-18T10:00:00Z")).unwrap();
        set_reminder(&conn, &one, time("2026-11-17T09:00:00Z")).unwrap();
        assert_eq!(reminder(&conn), upcoming, "a new time on a seen one");
    }

    #[test]
    fn should_reopen_a_returning_done_thread_at_once_only_when_no_check_reads_it() {
        // (subject type, reopened by the upsert)
        let cases = [
            (SubjectType::Release, true),
            (SubjectType::Commit, true),
            (SubjectType::PullRequest, false),
            (SubjectType::Issue, false),
            (SubjectType::Discussion, false),
        ];
        for (subject_type, reopened) in cases {
            let (_dir, mut conn) = temp_db();
            let upsert_as = |conn: &mut Connection, updated_at| {
                let tx = conn.transaction().unwrap();
                let outcome = upsert_from_notification(
                    &tx,
                    &notification("1", updated_at, true),
                    subject_type,
                    Some(42),
                )
                .unwrap();
                tx.commit().unwrap();
                outcome
            };
            upsert_as(&mut conn, "2026-11-16T06:00:00Z");
            set_bookmarked(&conn, &ids(&["1"]), true).unwrap();
            mark_done_local(&conn, &ids(&["1"])).unwrap();
            let outcome = upsert_as(&mut conn, "2026-11-16T08:00:00Z");
            assert_eq!(outcome.was_done, reopened, "{subject_type:?}");
            assert_eq!(
                column::<bool>(&conn, "1", "is_done"),
                !reopened,
                "{subject_type:?}"
            );
            assert_eq!(
                column::<bool>(&conn, "1", "revive_pending"),
                !reopened,
                "{subject_type:?}"
            );
        }
    }

    #[test]
    fn should_count_a_give_up_as_a_real_update_and_bring_back_a_thread_waiting_for_its_check() {
        let (_dir, mut conn) = temp_db();
        upsert(
            &mut conn,
            &notification("1", "2026-11-16T06:00:00Z", true),
            Some(42),
        );
        mark_checked(&conn, "1", "2026-11-16T06:00:00Z").unwrap();
        mark_done_local(&conn, &ids(&["1"])).unwrap();
        upsert(
            &mut conn,
            &notification("1", "2026-11-16T08:00:00Z", true),
            Some(42),
        );
        assert!(column::<bool>(&conn, "1", "revive_pending"));

        assert!(
            mark_checked(&conn, "1", "2026-11-16T08:00:00Z")
                .unwrap()
                .changed
        );

        assert!(!column::<bool>(&conn, "1", "is_done"));
        assert!(!column::<bool>(&conn, "1", "revive_pending"));
        assert_eq!(
            column::<String>(&conn, "1", "activity_at"),
            "2026-11-16T08:00:00Z"
        );
    }

    #[test]
    fn should_list_a_thread_with_its_org_and_attention_groups() {
        let (_dir, mut conn) = temp_db();
        upsert(
            &mut conn,
            &notification("1", "2026-11-16T06:00:00Z", true),
            Some(42),
        );
        store_events(
            &conn,
            "1",
            &[event(
                "c1",
                AttentionCategory::Mention,
                "2026-11-16T06:00:00Z",
            )],
        );
        let listed = list_for_ui(&conn).unwrap();
        assert_eq!(listed.len(), 1);
        let thread = &listed[0];
        assert_eq!(thread.org_login, "octo-org");
        assert_eq!(
            thread.org_avatar_url,
            "https://avatars.githubusercontent.com/u/1?v=4"
        );
        assert_eq!(thread.number, Some(42));
        assert!(thread.unread && thread.is_private);
        let json = serde_json::to_value(thread).unwrap();
        assert_eq!(
            json["attention"],
            serde_json::json!([{
                "category": "mention",
                "events": [{ "id": "c1", "createdAt": "2026-11-16T06:00:00Z" }],
                "latestEventAt": "2026-11-16T06:00:00Z",
                "unread": true,
                "teams": []
            }])
        );
    }

    #[test]
    fn should_list_most_recently_updated_first() {
        let (_dir, mut conn) = temp_db();
        upsert(
            &mut conn,
            &notification("old", "2026-11-16T06:00:00Z", true),
            None,
        );
        upsert(
            &mut conn,
            &notification("new", "2026-11-16T09:00:00Z", true),
            None,
        );
        let order: Vec<String> = list_for_ui(&conn)
            .unwrap()
            .into_iter()
            .map(|t| t.id)
            .collect();
        assert_eq!(order, ids(&["new", "old"]));
    }

    #[test]
    fn should_report_every_thread_missing_from_a_reconcile_hidden_or_not() {
        let (_dir, mut conn) = temp_db();
        for id in ["1", "2", "3"] {
            upsert(
                &mut conn,
                &notification(id, "2026-11-16T06:00:00Z", true),
                None,
            );
        }
        set_bookmarked(&conn, &ids(&["3"]), true).unwrap();
        mark_done_local(&conn, &ids(&["3"])).unwrap();
        let seen: HashSet<String> = ["1".to_string()].into();
        assert_eq!(
            missing_since_reconcile(&conn, &seen).unwrap(),
            ids(&["2", "3"])
        );
    }

    #[test]
    fn should_count_local_or_remote_unread_and_exclude_done() {
        let (_dir, mut conn) = temp_db();
        upsert(
            &mut conn,
            &notification("remote", "2026-11-16T06:00:00Z", true),
            None,
        );
        upsert(
            &mut conn,
            &notification("local", "2026-11-16T06:00:00Z", false),
            None,
        );
        upsert(
            &mut conn,
            &notification("read", "2026-11-16T06:00:00Z", false),
            None,
        );
        upsert(
            &mut conn,
            &notification("done", "2026-11-16T06:00:00Z", true),
            None,
        );
        set_local_unread(&conn, &ids(&["local"]), true).unwrap();
        set_bookmarked(&conn, &ids(&["done"]), true).unwrap();
        mark_done_local(&conn, &ids(&["done"])).unwrap();
        assert_eq!(unread_item_count(&conn).unwrap(), 2);
    }

    /// Inserts a thread and stores one unread event per given category on it.
    fn item_count_thread(
        conn: &mut Connection,
        id: &str,
        thread_unread: bool,
        categories: &[AttentionCategory],
    ) {
        upsert(
            conn,
            &notification(id, "2026-11-16T06:00:00Z", thread_unread),
            id.parse().ok(),
        );
        for (index, category) in categories.iter().enumerate() {
            let event_id = format!("{id}-{index}");
            store_events(
                conn,
                id,
                &[event(&event_id, *category, "2026-11-16T05:00:00Z")],
            );
        }
    }

    #[test]
    fn should_count_unread_items_per_scenario() {
        use AttentionCategory::*;
        type Setup = fn(&Connection);
        let none: Setup = |_| {};
        let cases: [(&str, bool, &[AttentionCategory], Setup, i64); 11] = [
            (
                "unread mention item on a read thread",
                false,
                &[Mention],
                none,
                1,
            ),
            (
                "unread mention item on a thread unread in its repo",
                true,
                &[Mention],
                none,
                1,
            ),
            (
                "two event categories on a read thread",
                false,
                &[Mention, Assign],
                none,
                1,
            ),
            (
                "two events of one category",
                false,
                &[Mention, Mention],
                none,
                1,
            ),
            (
                "whole-thread item on an unread thread",
                true,
                &[ApprovalRequested],
                none,
                1,
            ),
            (
                "whole-thread item on a read thread",
                false,
                &[ApprovalRequested],
                none,
                0,
            ),
            (
                "both whole-thread categories on an unread thread",
                true,
                &[ApprovalRequested, SecurityAlert],
                none,
                1,
            ),
            ("unread thread without items", true, &[], none, 1),
            (
                "team review item on a read thread",
                false,
                &[TeamReviewRequested],
                none,
                0,
            ),
            (
                "read event item",
                false,
                &[Mention],
                |conn| {
                    attention_events::set_read(conn, "1", Some(Mention), true).unwrap();
                },
                0,
            ),
            (
                "done bookmarked thread",
                true,
                &[Mention],
                |conn| {
                    set_bookmarked(conn, &ids(&["1"]), true).unwrap();
                    mark_done_local(conn, &ids(&["1"])).unwrap();
                },
                0,
            ),
        ];
        for (name, thread_unread, categories, setup, expected) in cases {
            let (_dir, mut conn) = temp_db();
            item_count_thread(&mut conn, "1", thread_unread, categories);
            setup(&conn);
            assert_eq!(unread_item_count(&conn).unwrap(), expected, "{name}");
        }
    }

    #[test]
    fn should_keep_a_thread_read_and_in_place_when_github_reports_only_housekeeping() {
        let (_dir, mut conn) = temp_db();
        upsert(
            &mut conn,
            &notification("labeled", "2026-11-16T06:00:00Z", true),
            None,
        );
        upsert(
            &mut conn,
            &notification("newer", "2026-11-16T07:00:00Z", false),
            None,
        );
        mark_read_local(&conn, &ids(&["labeled"]), "2026-11-16T08:00:00Z").unwrap();
        // A label change: GitHub marks the thread unread with a newer time, and the check finds no
        // real update, so `activity_at` stays.
        let mut labeled = notification("labeled", "2026-11-16T09:00:00Z", true);
        labeled.last_read_at = Some("2026-11-16T08:00:00Z".to_owned());
        upsert(&mut conn, &labeled, None);
        assert!(column::<bool>(&conn, "labeled", "unread_remote"));

        let listed = list_for_ui(&conn).unwrap();
        let order: Vec<&str> = listed.iter().map(|thread| thread.id.as_str()).collect();
        assert_eq!(order, ["newer", "labeled"]);
        assert!(!listed[1].unread);
        assert_eq!(listed[1].new_since, None);
        assert_eq!(unread_item_count(&conn).unwrap(), 0);
        let alert = alert_rows(&conn).unwrap();
        assert_eq!(alert[1].id, "labeled");
        assert!(!alert[1].unread);
    }

    #[test]
    fn should_hide_a_thread_until_its_first_check_fills_activity_at() {
        let (_dir, mut conn) = temp_db();
        let tx = conn.transaction().unwrap();
        upsert_from_notification(
            &tx,
            &notification("1", "2026-11-16T06:00:00Z", true),
            SubjectType::PullRequest,
            Some(42),
        )
        .unwrap();
        tx.commit().unwrap();
        assert!(list_for_ui(&conn).unwrap().is_empty());
        assert!(list_for_ui_ids(&conn, &ids(&["1"])).unwrap().is_empty());
        assert!(alert_rows(&conn).unwrap().is_empty());
        assert_eq!(unread_item_count(&conn).unwrap(), 0);

        let state = CheckedState {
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
        };
        store_state(&conn, "1", &state, "2026-11-16T06:00:00Z").unwrap();

        let listed = list_for_ui(&conn).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].activity_at, "2026-11-16T06:00:00Z");
        assert_eq!(alert_rows(&conn).unwrap().len(), 1);
        assert_eq!(unread_item_count(&conn).unwrap(), 1);
    }

    #[test]
    fn should_count_nothing_for_a_team_review_request_alone_but_list_it_unread() {
        let (_dir, mut conn) = temp_db();
        item_count_thread(
            &mut conn,
            "1",
            false,
            &[AttentionCategory::TeamReviewRequested],
        );
        assert_eq!(unread_item_count(&conn).unwrap(), 0);
        let listed = list_for_ui(&conn).unwrap();
        assert!(!listed[0].unread);
        assert_eq!(
            listed[0].attention[0].category,
            AttentionCategory::TeamReviewRequested
        );
        assert!(listed[0].attention[0].unread);
    }

    #[test]
    fn should_list_the_kinds_of_updates_after_the_anchor_newest_first_while_unread() {
        use crate::db::update_events::{self, NewUpdateEvent};
        let (_dir, mut conn) = temp_db();
        let mut n = notification("1", "2026-11-16T09:00:00Z", true);
        n.last_read_at = Some("2026-11-16T06:00:00Z".to_owned());
        upsert(&mut conn, &n, None);
        let update = |id: &str, kind, created_at: &str| NewUpdateEvent {
            event_id: id.to_owned(),
            kind,
            created_at: created_at.to_owned(),
            before_oid: None,
        };
        update_events::insert_new(
            &conn,
            "1",
            &[
                update("before", UpdateKind::Merged, "2026-11-16T05:00:00Z"),
                update("c1", UpdateKind::Commented, "2026-11-16T07:00:00Z"),
                update("review", UpdateKind::Approved, "2026-11-16T07:15:00Z"),
                update("push", UpdateKind::Pushed, "2026-11-16T08:00:00Z"),
                update("c2", UpdateKind::Commented, "2026-11-16T08:30:00Z"),
            ],
        )
        .unwrap();
        let expected = [
            UpdateKind::Commented,
            UpdateKind::Pushed,
            UpdateKind::Approved,
        ];
        assert_eq!(list_for_ui(&conn).unwrap()[0].updates, expected);
        assert_eq!(
            list_for_ui_ids(&conn, &ids(&["1"])).unwrap()[0].updates,
            expected
        );

        // Reading in the app keeps the anchor, so the events are still after it.
        mark_read_local(&conn, &ids(&["1"]), "2026-11-16T10:00:00Z").unwrap();
        assert_eq!(
            attention_anchor(&conn, "1").unwrap().as_deref(),
            Some("2026-11-16T06:00:00Z")
        );
        assert!(list_for_ui(&conn).unwrap()[0].updates.is_empty());
    }

    #[test]
    fn should_restore_the_updates_of_a_first_read_thread_marked_unread_until_newer_activity() {
        use crate::db::update_events::{self, NewUpdateEvent};
        let (_dir, mut conn) = temp_db();
        upsert(
            &mut conn,
            &notification("1", "2026-11-16T09:00:00Z", true),
            None,
        );
        let add_update = |conn: &Connection, id: &str, kind, created_at: &str| {
            let update = NewUpdateEvent {
                event_id: id.to_owned(),
                kind,
                created_at: created_at.to_owned(),
                before_oid: None,
            };
            update_events::insert_new(conn, "1", &[update]).unwrap();
        };
        add_update(&conn, "c1", UpdateKind::Commented, "2026-11-16T09:00:00Z");

        for read_at in ["2026-11-16T10:00:00Z", "2026-11-16T11:00:00Z"] {
            mark_read_local(&conn, &ids(&["1"]), read_at).unwrap();
            assert!(list_for_ui(&conn).unwrap()[0].updates.is_empty());
            set_local_unread(&conn, &ids(&["1"]), true).unwrap();
            let listed = &list_for_ui(&conn).unwrap()[0];
            assert_eq!(listed.updates, [UpdateKind::Commented], "{read_at}");
            assert_eq!(listed.new_since, None, "{read_at}");
        }

        mark_read_local(&conn, &ids(&["1"]), "2026-11-16T12:00:00Z").unwrap();
        let mut later = notification("1", "2026-11-16T13:00:00Z", true);
        later.last_read_at = Some("2026-11-16T12:00:00Z".to_owned());
        upsert(&mut conn, &later, None);
        add_update(&conn, "push", UpdateKind::Pushed, "2026-11-16T13:00:00Z");
        mark_checked(&conn, "1", "2026-11-16T13:00:00Z").unwrap();
        let listed = &list_for_ui(&conn).unwrap()[0];
        assert_eq!(listed.updates, [UpdateKind::Pushed]);
        assert_eq!(
            listed.new_since.as_ref().map(|since| since.time.as_str()),
            Some("2026-11-16T12:00:00Z")
        );
    }

    #[test]
    fn should_drop_only_the_item_when_done_clears_an_event_item() {
        let (_dir, mut conn) = temp_db();
        item_count_thread(&mut conn, "1", true, &[AttentionCategory::Mention]);
        assert_eq!(unread_item_count(&conn).unwrap(), 1);
        attention_events::clear(&conn, "1", Some(AttentionCategory::Mention)).unwrap();
        assert_eq!(unread_item_count(&conn).unwrap(), 1);
        mark_read_local(&conn, &ids(&["1"]), "2026-11-20T09:00:00Z").unwrap();
        assert_eq!(unread_item_count(&conn).unwrap(), 0);
    }

    fn queue(conn: &Connection, id: &str, wanted: crate::db::action_queue::Wanted) {
        crate::db::action_queue::set_wanted(
            conn,
            id,
            wanted,
            crate::db::action_queue::Origin::User,
            Timestamp::now(),
        )
        .unwrap();
    }

    #[test]
    fn should_list_a_thread_with_a_queued_read_as_read_with_every_item_read() {
        use crate::db::action_queue::Wanted;
        let (_dir, mut conn) = temp_db();
        let mut unread = notification("1", "2026-11-16T06:00:00Z", true);
        unread.last_read_at = Some("2026-11-10T00:00:00Z".to_string());
        upsert(&mut conn, &unread, Some(42));
        store_events(
            &conn,
            "1",
            &[
                event("a", AttentionCategory::Mention, "2026-11-16T05:00:00Z"),
                event(
                    "b",
                    AttentionCategory::ApprovalRequested,
                    "2026-11-16T05:00:00Z",
                ),
            ],
        );
        let before = list_for_ui(&conn).unwrap();
        assert!(before[0].unread && before[0].attention.iter().all(|item| item.unread));
        assert_eq!(unread_item_count(&conn).unwrap(), 1);

        queue(&conn, "1", Wanted::Read);
        let after = list_for_ui(&conn).unwrap();
        assert_eq!(after.len(), 1);
        assert!(!after[0].unread);
        assert_eq!(after[0].new_since, None);
        assert_eq!(after[0].attention.len(), 2);
        assert!(after[0].attention.iter().all(|item| !item.unread));
        assert_eq!(unread_item_count(&conn).unwrap(), 0);
        assert!(column::<bool>(&conn, "1", "unread_remote"));
        assert_eq!(unread_events(&conn), 2);
    }

    #[test]
    fn should_leave_a_thread_with_a_queued_done_out_of_the_list_and_the_count() {
        use crate::db::action_queue::Wanted;
        let (_dir, mut conn) = temp_db();
        item_count_thread(&mut conn, "1", true, &[AttentionCategory::Mention]);
        item_count_thread(&mut conn, "2", true, &[]);
        queue(&conn, "1", Wanted::Done);
        let listed = list_for_ui(&conn).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, "2");
        assert_eq!(unread_item_count(&conn).unwrap(), 1);
        assert_eq!(column::<i64>(&conn, "1", "is_done"), 0);
    }

    #[test]
    fn should_keep_a_bookmarked_thread_with_a_queued_done_as_done_without_items() {
        use crate::db::action_queue::Wanted;
        let (_dir, mut conn) = temp_db();
        item_count_thread(&mut conn, "1", true, &[AttentionCategory::Mention]);
        set_bookmarked(&conn, &ids(&["1"]), true).unwrap();
        queue(&conn, "1", Wanted::Done);
        let listed = list_for_ui(&conn).unwrap();
        assert_eq!(listed.len(), 1);
        assert!(listed[0].is_done);
        assert!(listed[0].attention.is_empty());
        assert_eq!(unread_item_count(&conn).unwrap(), 0);
    }

    #[test]
    fn should_overlay_a_queued_unsubscribe_and_subscribe() {
        use crate::db::action_queue::Wanted;
        let (_dir, mut conn) = temp_db();
        item_count_thread(&mut conn, "1", false, &[]);
        item_count_thread(&mut conn, "2", false, &[]);
        set_unsubscribed(&conn, &ids(&["2"]), true).unwrap();
        queue(&conn, "1", Wanted::Ignored(true));
        queue(&conn, "2", Wanted::Ignored(false));
        let listed = list_for_ui(&conn).unwrap();
        let find = |id: &str| listed.iter().find(|thread| thread.id == id).unwrap();
        assert!(find("1").unsubscribed);
        assert!(!find("2").unsubscribed);
        assert!(!column::<bool>(&conn, "1", "unsubscribed"));
    }

    #[test]
    fn should_clear_both_unread_flags_when_marking_read() {
        let (_dir, mut conn) = temp_db();
        upsert(
            &mut conn,
            &notification("1", "2026-11-16T06:00:00Z", true),
            None,
        );
        set_local_unread(&conn, &ids(&["1"]), true).unwrap();
        mark_read_local(&conn, &ids(&["1"]), "2026-11-20T09:00:00Z").unwrap();
        assert!(!column::<bool>(&conn, "1", "local_unread"));
        assert!(!column::<bool>(&conn, "1", "unread_remote"));
        assert_eq!(unread_item_count(&conn).unwrap(), 0);
        assert_eq!(
            column::<Option<String>>(&conn, "1", "last_read_at").as_deref(),
            Some("2026-11-20T09:00:00Z")
        );
    }

    #[test]
    fn should_keep_the_divider_position_when_marking_unread_after_a_read() {
        let (_dir, mut conn) = temp_db();
        let mut unread = notification("1", "2026-11-16T06:00:00Z", true);
        unread.last_read_at = Some("2026-11-10T00:00:00Z".to_string());
        upsert(&mut conn, &unread, None);
        mark_read_local(&conn, &ids(&["1"]), "2026-11-20T09:00:00Z").unwrap();
        assert_eq!(list_for_ui(&conn).unwrap()[0].new_since, None);

        set_local_unread(&conn, &ids(&["1"]), true).unwrap();
        assert_eq!(
            list_for_ui(&conn).unwrap()[0]
                .new_since
                .as_ref()
                .map(|since| since.time.as_str()),
            Some("2026-11-10T00:00:00Z")
        );

        mark_read_local(&conn, &ids(&["1"]), "2026-11-21T09:00:00Z").unwrap();
        set_local_unread(&conn, &ids(&["1"]), true).unwrap();
        assert_eq!(
            list_for_ui(&conn).unwrap()[0]
                .new_since
                .as_ref()
                .map(|since| since.time.as_str()),
            Some("2026-11-10T00:00:00Z")
        );
    }

    #[test]
    fn should_report_the_head_commit_before_the_first_push_after_the_anchor_while_unread() {
        use crate::db::update_events::{self, NewUpdateEvent};
        let (_dir, mut conn) = temp_db();
        let mut n = notification("1", "2026-11-16T09:00:00Z", true);
        n.last_read_at = Some("2026-11-16T06:00:00Z".to_owned());
        upsert(&mut conn, &n, None);
        let push = |head: &str, before: &str, created_at: &str| NewUpdateEvent {
            event_id: format!("push:{head}"),
            kind: UpdateKind::Pushed,
            created_at: created_at.to_owned(),
            before_oid: Some(before.to_owned()),
        };
        update_events::insert_new(
            &conn,
            "1",
            &[
                push("bbb", "aaa", "2026-11-16T05:00:00Z"),
                push("ccc", "bbb", "2026-11-16T08:00:00Z"),
                // Pushed later, with an older commit date.
                push("ddd", "ccc", "2026-11-16T07:00:00Z"),
            ],
        )
        .unwrap();
        let head = |conn: &Connection| {
            list_for_ui(conn).unwrap()[0]
                .new_since
                .clone()
                .map(|since| since.head_oid)
        };
        assert_eq!(head(&conn), Some(Some("bbb".to_owned())));

        mark_read_local(&conn, &ids(&["1"]), "2026-11-16T10:00:00Z").unwrap();
        assert_eq!(head(&conn), None);

        set_local_unread(&conn, &ids(&["1"]), true).unwrap();
        assert_eq!(head(&conn), Some(Some("bbb".to_owned())));
    }

    #[test]
    fn should_keep_the_divider_of_a_thread_marked_unread_through_new_activity() {
        let (_dir, mut conn) = temp_db();
        let mut first = notification("1", "2026-11-16T06:00:00Z", true);
        first.last_read_at = Some("2026-11-10T00:00:00Z".to_string());
        upsert(&mut conn, &first, None);
        mark_read_local(&conn, &ids(&["1"]), "2026-11-20T09:00:00Z").unwrap();
        set_local_unread(&conn, &ids(&["1"]), true).unwrap();

        for updated_at in ["2026-11-22T06:00:00Z", "2026-11-23T06:00:00Z"] {
            let mut later = notification("1", updated_at, true);
            later.last_read_at = Some("2026-11-20T09:00:00Z".to_string());
            upsert(&mut conn, &later, None);
            assert_eq!(
                list_for_ui(&conn).unwrap()[0]
                    .new_since
                    .as_ref()
                    .map(|since| since.time.as_str()),
                Some("2026-11-10T00:00:00Z"),
                "{updated_at}"
            );
            assert_eq!(
                attention_anchor(&conn, "1").unwrap().as_deref(),
                Some("2026-11-10T00:00:00Z")
            );
        }
    }

    #[test]
    fn should_move_the_divider_when_new_activity_arrives_on_a_read_thread() {
        let (_dir, mut conn) = temp_db();
        let mut first = notification("1", "2026-11-16T06:00:00Z", true);
        first.last_read_at = Some("2026-11-10T00:00:00Z".to_string());
        upsert(&mut conn, &first, None);
        mark_read_local(&conn, &ids(&["1"]), "2026-11-20T09:00:00Z").unwrap();

        let mut later = notification("1", "2026-11-22T06:00:00Z", true);
        later.last_read_at = Some("2026-11-20T09:00:00Z".to_string());
        upsert(&mut conn, &later, None);
        mark_checked(&conn, "1", "2026-11-22T06:00:00Z").unwrap();
        assert_eq!(
            list_for_ui(&conn).unwrap()[0]
                .new_since
                .as_ref()
                .map(|since| since.time.as_str()),
            Some("2026-11-20T09:00:00Z")
        );
    }

    #[test]
    fn should_preserve_local_fields_across_an_upsert() {
        let (_dir, mut conn) = temp_db();
        upsert(
            &mut conn,
            &notification("1", "2026-11-16T06:00:00Z", true),
            Some(42),
        );
        set_bookmarked(&conn, &ids(&["1"]), true).unwrap();
        let time = |text: &str| text.parse::<Timestamp>().unwrap();
        set_reminder(&conn, &ids(&["1"]), time("2026-11-16T06:10:00Z")).unwrap();
        mark_reminders_due(&conn, time("2026-11-16T06:20:00Z")).unwrap();
        mark_reminders_seen(&conn, &ids(&["1"]), time("2026-11-16T06:30:00Z")).unwrap();
        conn.execute(
            "UPDATE thread SET latest_comment_body = 'hi @me', checked_for = '2026-11-16T06:00:00Z',
                is_author = 1, subject_state = 'merged', close_reason = 'completed'",
            [],
        )
        .unwrap();
        upsert(
            &mut conn,
            &notification("1", "2026-11-16T07:00:00Z", true),
            None,
        );
        assert!(column::<bool>(&conn, "1", "bookmarked"));
        assert!(column::<Option<String>>(&conn, "1", "bookmarked_at").is_some());
        assert_eq!(
            column::<String>(&conn, "1", "reminder_at"),
            "2026-11-16T06:10:00Z"
        );
        assert!(column::<bool>(&conn, "1", "reminder_is_due"));
        assert_eq!(
            column::<String>(&conn, "1", "reminder_seen_at"),
            "2026-11-16T06:30:00Z"
        );
        assert_eq!(column::<i64>(&conn, "1", "subject_number"), 42);
        assert_eq!(
            column::<Option<String>>(&conn, "1", "latest_comment_body").as_deref(),
            Some("hi @me")
        );
        assert_eq!(
            column::<String>(&conn, "1", "checked_for"),
            "2026-11-16T06:00:00Z"
        );
        assert!(column::<bool>(&conn, "1", "is_author"));
        assert_eq!(column::<String>(&conn, "1", "subject_state"), "merged");
        assert_eq!(column::<String>(&conn, "1", "close_reason"), "completed");
    }

    #[test]
    fn should_not_write_a_relisted_thread_that_has_not_changed() {
        let (_dir, mut conn) = temp_db();
        let n = notification("1", "2026-11-16T06:00:00Z", true);
        let first = upsert(&mut conn, &n, Some(42));
        assert!(first.is_new);
        let writes_before = conn.total_changes();
        let outcome = upsert(&mut conn, &n, Some(42));
        assert_eq!(conn.total_changes(), writes_before);
        assert_eq!(
            outcome,
            UpsertOutcome {
                is_new: false,
                updated_at_changed: false,
                was_done: false
            }
        );
    }

    #[test]
    fn should_still_write_each_listed_field_that_changes_alone() {
        type Change = fn(&mut Notification);
        // Each case changes one field, keeps `updated_at`, and names the column and the text GitHub's
        // new value must read back as.
        let cases: [(&str, Change, &str, &str); 12] = [
            (
                "title",
                |n| n.subject.title = "Renamed".into(),
                "subject_title",
                "Renamed",
            ),
            (
                "reason",
                |n| n.reason = "mention".into(),
                "reason",
                "mention",
            ),
            (
                "unread",
                |n| n.unread = false,
                "CAST(unread_remote AS TEXT)",
                "0",
            ),
            (
                "repo owner",
                |n| n.repository.owner.login = "new-org".into(),
                "repo_owner",
                "new-org",
            ),
            (
                "repo name",
                |n| n.repository.name = "new-repo".into(),
                "repo_name",
                "new-repo",
            ),
            (
                "repo full name",
                |n| n.repository.full_name = "octo-org/new-repo".into(),
                "repo_full_name",
                "octo-org/new-repo",
            ),
            (
                "repo private",
                |n| n.repository.private = false,
                "CAST(repo_private AS TEXT)",
                "0",
            ),
            (
                "repo html url",
                |n| n.repository.html_url = "https://github.com/octo-org/new-repo".into(),
                "repo_html_url",
                "https://github.com/octo-org/new-repo",
            ),
            (
                "avatar url",
                |n| {
                    n.repository.owner.avatar_url =
                        "https://avatars.githubusercontent.com/u/2?v=4".into()
                },
                "repo_owner_avatar_url",
                "https://avatars.githubusercontent.com/u/2?v=4",
            ),
            (
                "owner type",
                |n| n.repository.owner.kind = "User".into(),
                "owner_type",
                "User",
            ),
            (
                "author reason",
                |n| n.reason = "author".into(),
                "CAST(is_author AS TEXT)",
                "1",
            ),
            (
                "last read at",
                |n| n.last_read_at = Some("2026-11-16T05:00:00Z".into()),
                "last_read_at",
                "2026-11-16T05:00:00Z",
            ),
        ];
        for (name, change, sql_column, expected) in cases {
            let (_dir, mut conn) = temp_db();
            upsert(
                &mut conn,
                &notification("1", "2026-11-16T06:00:00Z", true),
                Some(42),
            );
            let mut changed = notification("1", "2026-11-16T06:00:00Z", true);
            change(&mut changed);
            upsert(&mut conn, &changed, Some(42));
            assert_eq!(
                column::<String>(&conn, "1", sql_column),
                expected,
                "{name} was not written"
            );
        }

        let (_dir, mut conn) = temp_db();
        let n = notification("1", "2026-11-16T06:00:00Z", true);
        upsert(&mut conn, &n, Some(42));
        upsert(&mut conn, &n, Some(7));
        assert_eq!(column::<i64>(&conn, "1", "subject_number"), 7);
    }

    #[test]
    fn should_clear_the_bookmark_time_when_unbookmarking() {
        let (_dir, mut conn) = temp_db();
        upsert(
            &mut conn,
            &notification("1", "2026-11-16T06:00:00Z", true),
            None,
        );
        set_bookmarked(&conn, &ids(&["1"]), true).unwrap();
        set_bookmarked(&conn, &ids(&["1"]), false).unwrap();
        assert_eq!(column::<Option<String>>(&conn, "1", "bookmarked_at"), None);
    }

    #[test]
    fn should_set_is_author_from_the_author_reason_and_never_clear_it_on_upsert() {
        let (_dir, mut conn) = temp_db();
        let mut authored = notification("1", "2026-11-16T06:00:00Z", true);
        authored.reason = "author".to_owned();
        upsert(&mut conn, &authored, None);
        assert!(column::<bool>(&conn, "1", "is_author"));
        upsert(
            &mut conn,
            &notification("1", "2026-11-16T07:00:00Z", true),
            None,
        );
        assert!(column::<bool>(&conn, "1", "is_author"));
    }

    #[test]
    fn should_store_a_user_owner_type() {
        let (_dir, mut conn) = temp_db();
        let mut n = notification("1", "2026-11-16T06:00:00Z", true);
        n.repository.owner.kind = "User".to_owned();
        upsert(&mut conn, &n, None);
        assert_eq!(list_for_ui(&conn).unwrap()[0].owner_type, OwnerType::User);
    }

    #[test]
    fn should_store_checked_activity_and_report_visible_changes() {
        let (_dir, mut conn) = temp_db();
        upsert(
            &mut conn,
            &notification("1", "2026-11-16T06:00:00Z", true),
            None,
        );
        let activity = CheckedActivity {
            state: CheckedState {
                is_author: true,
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
            opened_at: "2026-11-15T00:00:00Z".to_owned(),
            has_person_reply: false,
            latest_comment_body: Some("latest".to_owned()),
            first_new_fragment: None,
            first_new_anchor: None,
            real_update: false,
        };
        assert!(
            store_activity(&conn, "1", &activity, "2026-11-16T06:00:00Z")
                .unwrap()
                .changed
        );
        assert!(
            !store_activity(&conn, "1", &activity, "2026-11-16T06:00:00Z")
                .unwrap()
                .changed
        );
        let merged = CheckedActivity {
            state: CheckedState {
                subject_state: Some(SubjectState::Merged),
                ..activity.state.clone()
            },
            ..activity.clone()
        };
        assert!(
            store_activity(&conn, "1", &merged, "2026-11-16T06:00:00Z")
                .unwrap()
                .changed
        );
        let draft = CheckedActivity {
            state: CheckedState {
                is_draft: true,
                ..merged.state.clone()
            },
            ..merged.clone()
        };
        assert!(
            store_activity(&conn, "1", &draft, "2026-11-16T06:00:00Z")
                .unwrap()
                .changed
        );
        assert!(list_for_ui(&conn).unwrap()[0].is_draft);
        let thread = &list_for_ui(&conn).unwrap()[0];
        assert_eq!(thread.subject_state, Some(SubjectState::Merged));
        assert!(thread.is_author);
        assert_eq!(
            column::<Option<String>>(&conn, "1", "latest_comment_body").as_deref(),
            Some("latest")
        );
    }

    #[test]
    fn should_write_the_first_new_fragment_on_a_full_check_clear_it_on_the_next_and_keep_it_on_a_state_check()
     {
        let (_dir, mut conn) = temp_db();
        upsert(
            &mut conn,
            &notification("1", "2026-11-16T06:00:00Z", true),
            None,
        );
        let state = CheckedState {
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
        };
        let found = CheckedActivity {
            state: state.clone(),
            opened_at: "2026-11-09T00:00:00Z".to_owned(),
            has_person_reply: false,
            latest_comment_body: None,
            first_new_fragment: Some("issuecomment-987".to_owned()),
            first_new_anchor: Some("2026-11-10T00:00:00Z".to_owned()),
            real_update: false,
        };
        store_activity(&conn, "1", &found, "2026-11-16T06:00:00Z").unwrap();
        assert_eq!(
            column::<Option<String>>(&conn, "1", "first_new_fragment").as_deref(),
            Some("issuecomment-987")
        );
        assert_eq!(
            column::<Option<String>>(&conn, "1", "first_new_anchor").as_deref(),
            Some("2026-11-10T00:00:00Z")
        );

        store_state(&conn, "1", &state, "2026-11-16T07:00:00Z").unwrap();
        assert_eq!(
            column::<Option<String>>(&conn, "1", "first_new_fragment").as_deref(),
            Some("issuecomment-987")
        );

        let none = CheckedActivity {
            first_new_fragment: None,
            ..found.clone()
        };
        store_activity(&conn, "1", &none, "2026-11-16T08:00:00Z").unwrap();
        assert_eq!(
            column::<Option<String>>(&conn, "1", "first_new_fragment"),
            None
        );
    }

    #[test]
    fn should_store_the_bot_login_and_report_a_change_when_only_it_differs() {
        let (_dir, mut conn) = temp_db();
        upsert(
            &mut conn,
            &notification("1", "2026-11-16T06:00:00Z", true),
            None,
        );
        let human = CheckedState {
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
        };
        store_state(&conn, "1", &human, "2026-11-16T06:00:00Z").unwrap();
        assert!(!column::<bool>(&conn, "1", "opened_by_bot"));
        assert_eq!(column::<Option<String>>(&conn, "1", "bot_login"), None);

        let bot = CheckedState {
            bot: Some(BotAuthor {
                login: "dependabot".to_owned(),
                avatar_url: "https://avatars.githubusercontent.com/in/29110".to_owned(),
            }),
            author: None,
            can_write_base: false,
            ..human
        };
        assert!(
            store_state(&conn, "1", &bot, "2026-11-16T07:00:00Z")
                .unwrap()
                .changed
        );
        assert!(column::<bool>(&conn, "1", "opened_by_bot"));
        assert_eq!(
            column::<Option<String>>(&conn, "1", "bot_login").as_deref(),
            Some("dependabot")
        );
        assert_eq!(
            column::<Option<String>>(&conn, "1", "bot_avatar_url").as_deref(),
            Some("https://avatars.githubusercontent.com/in/29110")
        );
        assert!(list_for_ui(&conn).unwrap()[0].opened_by_bot);
        assert!(
            !store_state(&conn, "1", &bot, "2026-11-16T08:00:00Z")
                .unwrap()
                .changed
        );

        let authored = CheckedState {
            author: Some(ThreadAuthor {
                login: "octocat".to_owned(),
                avatar_url: "https://avatars.githubusercontent.com/u/583231".to_owned(),
                association: None,
            }),
            ..bot
        };
        assert!(
            store_state(&conn, "1", &authored, "2026-11-16T09:00:00Z")
                .unwrap()
                .changed
        );
    }

    #[test]
    fn should_keep_a_stored_person_reply_and_leave_it_alone_on_a_state_check() {
        let (_dir, mut conn) = temp_db();
        upsert(
            &mut conn,
            &notification("1", "2026-11-16T06:00:00Z", true),
            None,
        );
        let state = CheckedState {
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
        };
        let replied = CheckedActivity {
            state: state.clone(),
            opened_at: "2026-11-09T00:00:00Z".to_owned(),
            has_person_reply: true,
            latest_comment_body: None,
            first_new_fragment: None,
            first_new_anchor: None,
            real_update: false,
        };
        store_activity(&conn, "1", &replied, "2026-11-16T06:00:00Z").unwrap();
        assert!(column::<bool>(&conn, "1", "has_person_reply"));
        assert_eq!(
            column::<Option<String>>(&conn, "1", "opened_at").as_deref(),
            Some("2026-11-09T00:00:00Z")
        );

        let later = CheckedActivity {
            has_person_reply: false,
            ..replied
        };
        store_activity(&conn, "1", &later, "2026-11-16T07:00:00Z").unwrap();
        assert!(column::<bool>(&conn, "1", "has_person_reply"));

        store_state(&conn, "1", &state, "2026-11-16T08:00:00Z").unwrap();
        assert!(column::<bool>(&conn, "1", "has_person_reply"));
        assert_eq!(
            column::<Option<String>>(&conn, "1", "opened_at").as_deref(),
            Some("2026-11-09T00:00:00Z")
        );
    }

    #[test]
    fn should_replace_the_stored_labels_on_each_check_without_reporting_a_change() {
        let (_dir, mut conn) = temp_db();
        upsert(
            &mut conn,
            &notification("1", "2026-11-16T06:00:00Z", true),
            None,
        );
        let state = |labels: Option<&[&str]>| CheckedState {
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
            labels: labels.map(|names| names.iter().map(|&name| name.to_owned()).collect()),
        };
        let full = |conn: &Connection, state: CheckedState| {
            let activity = CheckedActivity {
                state,
                opened_at: "2026-11-09T00:00:00Z".to_owned(),
                has_person_reply: false,
                latest_comment_body: None,
                first_new_fragment: None,
                first_new_anchor: None,
                real_update: false,
            };
            store_activity(conn, "1", &activity, "2026-11-16T06:00:00Z").unwrap()
        };
        let state_only = |conn: &Connection, state: CheckedState| {
            store_state(conn, "1", &state, "2026-11-16T06:00:00Z").unwrap()
        };
        type Store<'a> = &'a dyn Fn(&Connection, CheckedState) -> CheckWrite;
        let stores: [(&str, Store); 2] = [("full", &full), ("state", &state_only)];
        let cases: [(Option<&[&str]>, Option<&str>); 3] = [
            (Some(&["UX", "bug"]), Some(r#"["UX","bug"]"#)),
            (Some(&[]), Some("[]")),
            (None, None),
        ];
        full(&conn, state(None));
        for (name, store) in stores {
            for (labels, expected) in cases {
                let write = store(&conn, state(labels));
                assert!(!write.changed, "{name} {labels:?}");
                assert_eq!(
                    column::<Option<String>>(&conn, "1", "labels").as_deref(),
                    expected,
                    "{name} {labels:?}"
                );
            }
        }
    }

    #[test]
    fn should_requeue_every_thread_that_is_not_done() {
        let (_dir, mut conn) = temp_db();
        for id in ["1", "2"] {
            upsert(
                &mut conn,
                &notification(id, "2026-11-16T06:00:00Z", true),
                None,
            );
            mark_checked(&conn, id, "2026-11-16T06:00:00Z").unwrap();
            conn.execute(
                "UPDATE thread SET ci_pr_checked_for = '2026-11-16T06:00:00Z' WHERE id = ?1",
                params![id],
            )
            .unwrap();
        }
        set_bookmarked(&conn, &ids(&["2"]), true).unwrap();
        mark_done_local(&conn, &ids(&["2"])).unwrap();
        assert_eq!(requeue_all(&conn).unwrap(), 1);
        assert_eq!(column::<Option<String>>(&conn, "1", "checked_for"), None);
        assert!(column::<Option<String>>(&conn, "2", "checked_for").is_some());
        assert!(column::<Option<String>>(&conn, "1", "ci_pr_checked_for").is_some());
        assert!(column::<Option<String>>(&conn, "2", "ci_pr_checked_for").is_some());
    }

    #[test]
    fn should_requeue_only_threads_that_get_a_full_check_after_a_team_change() {
        let (_dir, mut conn) = temp_db();
        let checked = "2026-11-16T06:00:00Z";
        // (id, updated_at, last_read_at, requeued)
        let cases = [
            ("unread", checked, None, true),
            (
                "updated_after_read",
                "2026-11-16T06:00:00Z",
                Some("2026-11-10T00:00:00Z"),
                true,
            ),
            (
                "read",
                "2026-11-10T00:00:00Z",
                Some("2026-11-16T06:00:00Z"),
                false,
            ),
            // Same instant, different spelling: not after the anchor.
            (
                "same_instant",
                "2026-11-16T06:00:00Z",
                Some("2026-11-16T07:00:00+01:00"),
                false,
            ),
        ];
        for (id, updated_at, last_read_at, _) in cases {
            upsert(&mut conn, &notification(id, updated_at, true), None);
            conn.execute(
                "UPDATE thread SET last_read_at = ?2, checked_for = ?3, ci_pr_checked_for = ?3
                 WHERE id = ?1",
                params![id, last_read_at, checked],
            )
            .unwrap();
        }

        assert_eq!(requeue_full_checks(&conn).unwrap(), 2);

        for (id, .., requeued) in cases {
            assert_eq!(
                column::<Option<String>>(&conn, id, "checked_for").is_none(),
                requeued,
                "{id}"
            );
            assert_eq!(
                column::<Option<String>>(&conn, id, "ci_pr_checked_for").as_deref(),
                Some(checked),
                "{id}"
            );
        }
    }

    #[test]
    fn should_clear_every_event_of_done_threads_bookmarked_or_not() {
        let (_dir, mut conn) = temp_db();
        for id in ["1", "2"] {
            upsert(
                &mut conn,
                &notification(id, "2026-11-16T06:00:00Z", true),
                None,
            );
            store_events(
                &conn,
                id,
                &[
                    event("a", AttentionCategory::Mention, "2026-11-16T05:00:00Z"),
                    event("b", AttentionCategory::Assign, "2026-11-16T05:30:00Z"),
                ],
            );
        }
        set_bookmarked(&conn, &ids(&["1"]), true).unwrap();
        mark_done_local(&conn, &ids(&["1", "2"])).unwrap();
        // Both threads stay as Done rows with every event cleared.
        let remaining: Vec<(String, bool)> = conn
            .prepare("SELECT thread_id, cleared FROM attention_event")
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(remaining.len(), 4);
        assert!(remaining.iter().all(|(_, cleared)| *cleared));
        assert!(list_for_ui(&conn).unwrap()[0].attention.is_empty());
    }

    #[test]
    fn should_mark_every_event_of_a_thread_read_when_the_thread_is_read() {
        let (_dir, mut conn) = temp_db();
        for id in ["1", "2"] {
            upsert(
                &mut conn,
                &notification(id, "2026-11-16T06:00:00Z", true),
                None,
            );
            store_events(
                &conn,
                id,
                &[
                    event("a", AttentionCategory::Mention, "2026-11-16T05:00:00Z"),
                    event("b", AttentionCategory::Assign, "2026-11-16T05:30:00Z"),
                ],
            );
        }
        mark_read_local(&conn, &ids(&["1"]), "2026-11-20T09:00:00Z").unwrap();
        assert_eq!(unread_events(&conn), 2);
        let listed = list_for_ui(&conn).unwrap();
        let one = listed.iter().find(|t| t.id == "1").unwrap();
        assert!(one.attention.iter().all(|item| !item.unread));
    }

    #[test]
    fn should_leave_events_alone_when_marking_a_thread_unread() {
        let (_dir, mut conn) = temp_db();
        upsert(
            &mut conn,
            &notification("1", "2026-11-16T06:00:00Z", false),
            None,
        );
        store_events(
            &conn,
            "1",
            &[event(
                "a",
                AttentionCategory::Mention,
                "2026-11-16T05:00:00Z",
            )],
        );
        mark_read_local(&conn, &ids(&["1"]), "2026-11-20T09:00:00Z").unwrap();
        set_local_unread(&conn, &ids(&["1"]), true).unwrap();
        assert_eq!(unread_events(&conn), 0);
        assert_eq!(uncleared(&conn), 1);
    }

    #[test]
    fn should_list_ids_like_the_full_list_filtered_to_them() {
        use crate::db::action_queue::{
            self, Wanted,
            tests::{seed, t},
        };
        let (_dir, conn) = temp_db();
        for id in [
            "plain",
            "done",
            "bm_done",
            "q_read",
            "q_done",
            "bm_q_done",
            "other",
        ] {
            seed(&conn, id, true, false);
            store_events(
                &conn,
                id,
                &[
                    event("c1", AttentionCategory::Assign, "2026-11-16T06:00:00Z"),
                    event("m1", AttentionCategory::Mention, "2026-11-16T06:01:00Z"),
                ],
            );
        }
        conn.execute(
            "UPDATE thread SET is_done = 1 WHERE id IN ('done', 'bm_done')",
            [],
        )
        .unwrap();
        conn.execute(
            "UPDATE thread SET bookmarked = 1 WHERE id IN ('bm_done', 'bm_q_done')",
            [],
        )
        .unwrap();
        action_queue::set_wanted(
            &conn,
            "q_read",
            Wanted::Read,
            action_queue::Origin::User,
            t(0),
        )
        .unwrap();
        action_queue::set_wanted(
            &conn,
            "q_done",
            Wanted::Done,
            action_queue::Origin::User,
            t(0),
        )
        .unwrap();
        action_queue::set_wanted(
            &conn,
            "bm_q_done",
            Wanted::Done,
            action_queue::Origin::User,
            t(0),
        )
        .unwrap();

        let wanted = ids(&[
            "plain",
            "done",
            "bm_done",
            "q_read",
            "q_done",
            "bm_q_done",
            "missing",
        ]);
        let expected: Vec<Thread> = list_for_ui(&conn)
            .unwrap()
            .into_iter()
            .filter(|thread| wanted.contains(&thread.id))
            .collect();
        let listed = list_for_ui_ids(&conn, &wanted).unwrap();

        assert_eq!(listed, expected);
        let listed_ids: Vec<&str> = listed.iter().map(|thread| thread.id.as_str()).collect();
        assert_eq!(listed_ids.len(), 4);
        for id in ["plain", "bm_done", "q_read", "bm_q_done"] {
            assert!(listed_ids.contains(&id), "{id} should list");
        }
        let by_id = |id: &str| listed.iter().find(|thread| thread.id == id).unwrap();
        assert_eq!(by_id("plain").attention.len(), 2);
        assert!(by_id("q_read").attention.iter().all(|item| !item.unread));
        assert!(by_id("bm_q_done").attention.is_empty());
        assert!(list_for_ui_ids(&conn, &[]).unwrap().is_empty());
    }

    /// Where the UI test of the same rules reads the threads and Rust's answers.
    const UI_RULES_FIXTURE: &str = "../src/test/ui-rules-fixture.json";

    struct RuleCase {
        id: &'static str,
        reason: &'static str,
        subject_type: SubjectType,
        unread: bool,
        categories: &'static [AttentionCategory],
        setup: fn(&Connection),
    }

    /// A CI thread with a saved conversation of its workflow run.
    fn insert_ci_thread(conn: &Connection) {
        conn.execute_batch(
            "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, subject_type, subject_title, reason, unread_remote, updated_at,
                activity_at)
             VALUES ('ci', 'o/r', 'o', 'r', 0, 'https://github.com/o/r', 'CheckSuite',
                'Build workflow run failed for fix branch', 'ci_activity', 1,
                '2026-11-16T06:00:00Z', '2026-11-16T06:00:00Z');
             INSERT INTO conversation (thread_id, payload_json, fetched_for_updated_at, fetched_at,
                format)
             VALUES ('ci', '{}', '2026-11-16T06:00:00Z', '2026-11-16T06:00:00Z', 1);",
        )
        .unwrap();
    }

    fn link_ci_thread(conn: &Connection, pull_request: Option<&LinkedPullRequest>) -> bool {
        link_ci_run(conn, Some(CiRunOutcome::Failure), pull_request)
    }

    fn link_ci_run(
        conn: &Connection,
        outcome: Option<CiRunOutcome>,
        pull_request: Option<&LinkedPullRequest>,
    ) -> bool {
        store_ci_link(
            conn,
            "ci",
            outcome,
            None,
            true,
            pull_request,
            "2026-11-16T06:00:00Z",
        )
        .unwrap()
    }

    fn listed_ci_thread(conn: &Connection) -> Thread {
        list_for_ui(conn).unwrap().pop().unwrap()
    }

    #[test]
    fn should_store_the_bot_of_a_ci_threads_pull_request_and_clear_it_with_the_link() {
        let (_dir, conn) = temp_db();
        insert_ci_thread(&conn);
        let mut pull_request = linked_pull_request(7, "Bump serde");
        pull_request.facts.bot = Some(BotAuthor {
            login: "dependabot".to_owned(),
            avatar_url: "https://avatars.githubusercontent.com/in/29110".to_owned(),
        });
        let stored = |conn: &Connection| {
            (
                column::<Option<String>>(conn, "ci", "bot_login"),
                column::<Option<String>>(conn, "ci", "bot_avatar_url"),
            )
        };

        link_ci_thread(&conn, Some(&pull_request));

        assert_eq!(
            stored(&conn),
            (
                Some("dependabot".to_owned()),
                Some("https://avatars.githubusercontent.com/in/29110".to_owned())
            )
        );

        link_ci_thread(&conn, None);

        assert_eq!(stored(&conn), (None, None));
    }

    #[test]
    fn should_show_and_link_a_ci_thread_as_the_pull_request_of_its_run() {
        let (_dir, conn) = temp_db();
        insert_ci_thread(&conn);

        assert!(link_ci_thread(
            &conn,
            Some(&linked_pull_request(7, "Fix login"))
        ));

        let thread = listed_ci_thread(&conn);
        assert_eq!(thread.subject_type, SubjectType::PullRequest);
        assert_eq!(thread.title, "Fix login");
        assert_eq!(thread.number, Some(7));
        assert_eq!(thread.author_login.as_deref(), Some("mockuser"));
        assert_eq!(thread.subject_state, Some(SubjectState::Open));
        assert_eq!(thread.failed_workflows, ["Build"]);
        let link = link_fields(&conn, "ci").unwrap().unwrap();
        assert_eq!(
            (link.subject_type, link.subject_number),
            (SubjectType::PullRequest, Some(7))
        );
        let saved: i64 = conn
            .query_row("SELECT COUNT(*) FROM conversation", [], |row| row.get(0))
            .unwrap();
        assert_eq!(saved, 0);

        // A later run on the branch belongs to no pull request the app can name.
        assert!(link_ci_thread(&conn, None));

        let thread = listed_ci_thread(&conn);
        assert_eq!(thread.subject_type, SubjectType::CheckSuite);
        assert_eq!(thread.title, "Build workflow run failed for fix branch");
        assert_eq!((thread.number, thread.author_login), (None, None));
        assert_eq!(thread.subject_state, None);
        assert_eq!(thread.ci_outcome, Some(CiRunOutcome::Failure));
    }

    #[test]
    fn should_count_a_ci_thread_unread_only_for_a_loud_unsettled_run_or_a_mark() {
        use CiRunOutcome::*;
        type Setup = fn(&Connection);
        const NONE: Setup = |_| {};
        const MERGED: Setup = |conn| {
            conn.execute("UPDATE thread SET subject_state = 'merged'", [])
                .unwrap();
        };
        const CLOSED: Setup = |conn| {
            conn.execute("UPDATE thread SET subject_state = 'closed'", [])
                .unwrap();
        };
        const PASSED_SINCE: Setup = |conn| {
            conn.execute("UPDATE thread SET ci_passed_since = 1", [])
                .unwrap();
        };
        const MARKED: Setup = |conn| {
            set_local_unread(conn, &ids(&["ci"]), true).unwrap();
        };
        const READ: Setup = |conn| {
            mark_read_local(conn, &ids(&["ci"]), "2026-11-16T07:00:00Z").unwrap();
        };
        const QUEUED_READ: Setup = |conn| {
            queue(conn, "ci", crate::db::action_queue::Wanted::Read);
        };
        const PR: bool = true;
        const NO_PR: bool = false;
        // Outcome (`None` for a title that can't be read), pull request, setups, unread, and whether
        // the row lists the failed workflow as an update.
        type Case = (Option<CiRunOutcome>, bool, &'static [Setup], bool, bool);
        let cases: [Case; 20] = [
            (Some(Success), NO_PR, &[NONE], false, false),
            (Some(Cancelled), NO_PR, &[NONE], false, false),
            (Some(Skipped), NO_PR, &[NONE], false, false),
            (Some(Success), PR, &[NONE], false, false),
            (Some(Failure), NO_PR, &[NONE], true, false),
            (Some(StartupFailure), NO_PR, &[NONE], true, false),
            (None, NO_PR, &[NONE], true, false),
            (Some(Failure), PR, &[NONE], true, true),
            (Some(StartupFailure), PR, &[NONE], true, true),
            (Some(Failure), PR, &[MERGED], false, false),
            (Some(Failure), PR, &[CLOSED], false, false),
            (Some(Failure), PR, &[PASSED_SINCE], false, false),
            (Some(Success), PR, &[MARKED], true, false),
            (Some(Cancelled), NO_PR, &[MARKED], true, false),
            (Some(Skipped), NO_PR, &[MARKED], true, false),
            (Some(Failure), PR, &[MERGED, MARKED], true, true),
            (Some(Failure), PR, &[PASSED_SINCE, MARKED], true, true),
            (Some(Failure), PR, &[READ], false, false),
            (Some(Failure), PR, &[READ, MARKED], true, true),
            (Some(Failure), PR, &[QUEUED_READ], false, false),
        ];
        for (index, (outcome, has_pull_request, setups, unread, listed)) in
            cases.into_iter().enumerate()
        {
            let (_dir, conn) = temp_db();
            insert_ci_thread(&conn);
            let pull_request = linked_pull_request(7, "Fix login");
            link_ci_run(&conn, outcome, has_pull_request.then_some(&pull_request));
            for setup in setups {
                setup(&conn);
            }

            let thread = listed_ci_thread(&conn);
            let updates: &[UpdateKind] = if listed {
                &[UpdateKind::WorkflowFailed]
            } else {
                &[]
            };
            assert_eq!(thread.unread, unread, "case {index}: unread");
            assert_eq!(thread.updates, updates, "case {index}: updates");
            assert_eq!(
                unread_item_count(&conn).unwrap(),
                i64::from(unread),
                "case {index}: count"
            );
            assert_eq!(
                list_for_ui_ids(&conn, &ids(&["ci"])).unwrap()[0].updates,
                updates,
                "case {index}: updates by id"
            );
        }
    }

    #[test]
    fn should_order_a_failed_workflow_among_the_stored_updates_by_time() {
        use crate::db::update_events::{self, NewUpdateEvent};
        let (_dir, conn) = temp_db();
        insert_ci_thread(&conn);
        link_ci_thread(&conn, Some(&linked_pull_request(7, "Fix login")));
        let update = |id: &str, kind, created_at: &str| NewUpdateEvent {
            event_id: id.to_owned(),
            kind,
            created_at: created_at.to_owned(),
            before_oid: None,
        };
        update_events::insert_new(
            &conn,
            "ci",
            &[
                update("push", UpdateKind::Pushed, "2026-11-16T05:00:00Z"),
                update("comment", UpdateKind::Commented, "2026-11-16T07:00:00Z"),
            ],
        )
        .unwrap();

        assert_eq!(
            listed_ci_thread(&conn).updates,
            [
                UpdateKind::Commented,
                UpdateKind::WorkflowFailed,
                UpdateKind::Pushed
            ]
        );
    }

    #[test]
    fn should_report_a_ci_link_as_a_change_when_only_the_outcome_differs() {
        let (_dir, conn) = temp_db();
        insert_ci_thread(&conn);
        link_ci_run(&conn, Some(CiRunOutcome::Failure), None);

        assert!(!link_ci_run(&conn, Some(CiRunOutcome::Failure), None));
        assert!(link_ci_run(&conn, Some(CiRunOutcome::Success), None));
    }

    /// The pull request's own notification, open, a draft, and with failing checks.
    fn insert_own_notification(conn: &Connection) {
        conn.execute_batch(
            "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, subject_type, subject_title, subject_number, reason, unread_remote,
                updated_at, activity_at, subject_state, is_author, is_draft, check_status)
             VALUES ('pr', 'o/r', 'o', 'r', 0, 'https://github.com/o/r', 'PullRequest',
                'Fix login', 7, 'author', 0, '2026-11-16T06:00:00Z', '2026-11-16T06:00:00Z',
                'open', 1, 1, 'failing')",
        )
        .unwrap();
    }

    fn status(state: SubjectState, checks: Option<ThreadCheckStatus>) -> PullRequestStatus {
        PullRequestStatus {
            state: Some(state),
            is_draft: false,
            checks,
        }
    }

    #[test]
    fn should_store_a_merge_a_check_status_run_reports_and_clear_what_only_an_open_one_has() {
        let (_dir, conn) = temp_db();
        insert_ci_thread(&conn);
        link_ci_thread(&conn, Some(&linked_pull_request(7, "Fix login")));
        insert_own_notification(&conn);
        let merged = PullRequestStatus {
            is_draft: true,
            ..status(SubjectState::Merged, Some(ThreadCheckStatus::Failing))
        };

        for id in ["ci", "pr"] {
            let write = set_pull_request_status(&conn, id, merged).unwrap();
            assert_eq!(
                write,
                StatusWrite {
                    changed: true,
                    new_state: Some(SubjectState::Merged)
                },
                "{id}"
            );
            assert!(!column::<bool>(&conn, id, "is_draft"), "{id}");
            let check_status: Option<String> = column(&conn, id, "check_status");
            assert_eq!(check_status, None, "{id}");

            let again = set_pull_request_status(&conn, id, merged).unwrap();
            assert_eq!(
                again,
                StatusWrite {
                    changed: false,
                    new_state: None
                },
                "{id} again"
            );
        }
    }

    #[test]
    fn should_store_the_checks_on_a_notification_that_does_not_tell_that_the_user_can_act() {
        let (_dir, conn) = temp_db();
        insert_own_notification(&conn);
        conn.execute("UPDATE thread SET is_author = 0", []).unwrap();

        set_pull_request_status(
            &conn,
            "pr",
            status(SubjectState::Open, Some(ThreadCheckStatus::Running)),
        )
        .unwrap();

        let check_status: String = column(&conn, "pr", "check_status");
        assert_eq!(check_status, "running");
        assert_eq!(list_for_ui(&conn).unwrap()[0].check_status, None);
    }

    #[test]
    fn should_settle_only_a_failure_that_passing_checks_speak_for() {
        use CiRunOutcome::*;
        use ThreadCheckStatus::*;
        // Outcome, the pull request's checks, and whether the run is settled.
        let cases = [
            (Some(Failure), Some(Passing), true),
            (None, Some(Passing), true),
            (Some(StartupFailure), Some(Passing), false),
            (Some(Success), Some(Passing), false),
            (Some(Failure), Some(Failing), false),
            (Some(Failure), Some(Running), false),
            (Some(Failure), None::<ThreadCheckStatus>, false),
        ];
        for (outcome, checks, settled) in cases {
            let name = format!("{outcome:?} {checks:?}");
            let (_dir, conn) = temp_db();
            insert_ci_thread(&conn);
            link_ci_run(&conn, outcome, Some(&linked_pull_request(7, "Fix login")));
            let unread = unread_item_count(&conn).unwrap();
            // Leaves only what the checks settle to change.
            conn.execute(
                "UPDATE thread SET check_status = ?1",
                [checks.map(|checks| match checks {
                    Passing => "passing",
                    Failing => "failing",
                    Running => "running",
                })],
            )
            .unwrap();

            let write = set_pull_request_status(&conn, "ci", status(SubjectState::Open, checks));

            assert_eq!(write.unwrap().changed, settled, "{name}");
            assert_eq!(
                column::<bool>(&conn, "ci", "ci_passed_since"),
                settled,
                "{name}"
            );
            let expected = if settled { 0 } else { unread };
            assert_eq!(unread_item_count(&conn).unwrap(), expected, "{name}");
        }
    }

    #[test]
    fn should_count_a_new_failure_after_an_earlier_one_was_settled() {
        const RERUN: &str = "2026-11-16T08:00:00Z";
        type Fail = fn(&Connection);
        let same_notification: Fail = |conn| {
            conn.execute(
                "UPDATE thread SET updated_at = ?1, activity_at = ?1",
                [RERUN],
            )
            .unwrap();
            store_ci_link(
                conn,
                "ci",
                Some(CiRunOutcome::Failure),
                None,
                true,
                Some(&linked_pull_request(7, "Fix login")),
                RERUN,
            )
            .unwrap();
        };
        let new_notification: Fail = |conn| {
            insert_own_notification(conn);
            add_run(conn, "pr", "failed", "failure");
        };
        for (name, fail) in [
            ("the same notification", same_notification),
            ("a new notification", new_notification),
        ] {
            let (_dir, conn) = temp_db();
            insert_ci_thread(&conn);
            let pull_request = linked_pull_request(7, "Fix login");
            link_ci_thread(&conn, Some(&pull_request));
            let passing = status(SubjectState::Open, Some(ThreadCheckStatus::Passing));
            set_pull_request_status(&conn, "ci", passing).unwrap();
            // Looking the same update up again leaves it settled.
            link_ci_thread(&conn, Some(&pull_request));
            assert_eq!(unread_item_count(&conn).unwrap(), 0, "{name}");

            fail(&conn);

            assert_eq!(unread_item_count(&conn).unwrap(), 1, "{name}");
        }
    }

    fn rule_case_notification(case: &RuleCase) -> Notification {
        let subject_type = match case.subject_type {
            SubjectType::PullRequest => "PullRequest",
            SubjectType::Issue => "Issue",
            SubjectType::Discussion => "Discussion",
            SubjectType::CheckSuite => "CheckSuite",
            other => unreachable!("no rule case uses {other:?}"),
        };
        serde_json::from_value(serde_json::json!({
            "id": case.id,
            "unread": case.unread,
            "reason": case.reason,
            "updated_at": "2026-11-16T06:00:00Z",
            "last_read_at": null,
            "subject": {
                "title": case.id,
                "url": null,
                "latest_comment_url": null,
                "type": subject_type,
            },
            "repository": {
                "name": "octo-repo",
                "full_name": "octo-org/octo-repo",
                "private": true,
                "html_url": "https://github.com/octo-org/octo-repo",
                "owner": { "login": "octo-org", "avatar_url": "https://avatars.githubusercontent.com/u/1?v=4", "type": "Organization" },
            },
        }))
        .unwrap()
    }

    /// A CI notification of the pull request `own`, for a run that ended as `outcome`.
    fn add_run(conn: &Connection, own: &str, phrase: &str, outcome: &str) {
        conn.execute(
            "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, repo_owner_avatar_url, owner_type, subject_type, subject_title,
                reason, unread_remote, updated_at, activity_at, ci_pr_number, ci_pr_title,
                ci_pr_checked_for, ci_outcome)
             SELECT id || '-run', repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, repo_owner_avatar_url, owner_type, 'CheckSuite',
                'Build workflow run ' || ?2 || ' for fix branch', 'ci_activity', 1, updated_at,
                updated_at, subject_number, subject_title, updated_at, ?3
             FROM thread WHERE id = ?1",
            params![own, phrase, outcome],
        )
        .unwrap();
    }

    fn home_name(home: crate::alerts::Home) -> &'static str {
        use crate::alerts::Home;
        match home {
            Home::Attention => "attention",
            Home::YourPrs => "your-prs",
            Home::YourIssues => "your-issues",
            Home::Repo => "repo",
        }
    }

    /// The UI decides which list holds a thread and counts unread items over the threads it shows,
    /// and Rust decides the same for alerts and the app icon badge. This writes Rust's answers for a
    /// set of threads to a file that a UI test checks its own answers against, so the two can't drift
    /// apart. A change to the threads' shape changes the file; `docs/development.md` says how to
    /// write it again.
    #[test]
    fn should_match_the_ui_rules_fixture() {
        use AttentionCategory::*;
        let none: fn(&Connection) = |_| {};
        let cases = [
            RuleCase {
                id: "repo-unread",
                reason: "review_requested",
                subject_type: SubjectType::PullRequest,
                unread: true,
                categories: &[],
                setup: none,
            },
            RuleCase {
                id: "repo-read",
                reason: "subscribed",
                subject_type: SubjectType::Issue,
                unread: false,
                categories: &[],
                setup: none,
            },
            RuleCase {
                id: "your-pr",
                reason: "author",
                subject_type: SubjectType::PullRequest,
                unread: true,
                categories: &[],
                setup: none,
            },
            RuleCase {
                id: "your-issue",
                reason: "author",
                subject_type: SubjectType::Issue,
                unread: true,
                categories: &[],
                setup: none,
            },
            RuleCase {
                id: "your-discussion",
                reason: "author",
                subject_type: SubjectType::Discussion,
                unread: true,
                categories: &[],
                setup: none,
            },
            RuleCase {
                id: "workflow-run",
                reason: "ci_activity",
                subject_type: SubjectType::CheckSuite,
                unread: true,
                categories: &[],
                setup: |conn| {
                    store_ci_link(
                        conn,
                        "workflow-run",
                        Some(CiRunOutcome::Failure),
                        None,
                        false,
                        None,
                        "2026-11-16T06:00:00Z",
                    )
                    .unwrap();
                },
            },
            RuleCase {
                id: "workflow-run-of-your-pr",
                reason: "ci_activity",
                subject_type: SubjectType::CheckSuite,
                unread: true,
                categories: &[],
                setup: |conn| {
                    store_ci_link(
                        conn,
                        "workflow-run-of-your-pr",
                        Some(CiRunOutcome::Failure),
                        None,
                        true,
                        None,
                        "2026-11-16T06:00:00Z",
                    )
                    .unwrap();
                },
            },
            RuleCase {
                id: "approval-on-your-pr",
                reason: "author",
                subject_type: SubjectType::PullRequest,
                unread: true,
                categories: &[ApprovalRequested],
                setup: none,
            },
            RuleCase {
                id: "security-alert-read",
                reason: "security_alert",
                subject_type: SubjectType::PullRequest,
                unread: false,
                categories: &[SecurityAlert],
                setup: none,
            },
            RuleCase {
                id: "mention-on-read",
                reason: "mention",
                subject_type: SubjectType::Issue,
                unread: false,
                categories: &[Mention],
                setup: none,
            },
            RuleCase {
                id: "mention-on-your-pr",
                reason: "author",
                subject_type: SubjectType::PullRequest,
                unread: true,
                categories: &[Mention, Assign],
                setup: none,
            },
            RuleCase {
                id: "approval-cleared",
                reason: "approval_requested",
                subject_type: SubjectType::PullRequest,
                unread: true,
                categories: &[ApprovalRequested],
                setup: |conn| {
                    attention_events::clear(conn, "approval-cleared", Some(ApprovalRequested))
                        .unwrap()
                },
            },
            RuleCase {
                id: "team-review-on-read",
                reason: "review_requested",
                subject_type: SubjectType::PullRequest,
                unread: false,
                categories: &[TeamReviewRequested],
                setup: none,
            },
            RuleCase {
                id: "label-after-read",
                reason: "subscribed",
                subject_type: SubjectType::Issue,
                unread: true,
                categories: &[],
                setup: |conn| {
                    conn.execute(
                        "UPDATE thread SET last_read_at = '2026-11-16T05:30:00Z',
                            activity_at = '2026-11-16T05:00:00Z'
                         WHERE id = 'label-after-read'",
                        [],
                    )
                    .unwrap();
                },
            },
            RuleCase {
                id: "waiting-for-check",
                reason: "mention",
                subject_type: SubjectType::Issue,
                unread: true,
                categories: &[Mention],
                setup: |conn| {
                    conn.execute(
                        "UPDATE thread SET activity_at = NULL WHERE id = 'waiting-for-check'",
                        [],
                    )
                    .unwrap();
                },
            },
            RuleCase {
                id: "done-bookmarked",
                reason: "mention",
                subject_type: SubjectType::PullRequest,
                unread: true,
                categories: &[Mention],
                setup: |conn| {
                    set_bookmarked(conn, &ids(&["done-bookmarked"]), true).unwrap();
                    mark_done_local(conn, &ids(&["done-bookmarked"])).unwrap();
                },
            },
        ];
        // Pull requests that also have a workflow run, each one row.
        let cases = cases.into_iter().chain([
            RuleCase {
                id: "run-on-unread",
                reason: "subscribed",
                subject_type: SubjectType::PullRequest,
                unread: true,
                categories: &[],
                setup: |conn| add_run(conn, "run-on-unread", "failed", "failure"),
            },
            RuleCase {
                id: "failure-on-read",
                reason: "author",
                subject_type: SubjectType::PullRequest,
                unread: false,
                categories: &[],
                setup: |conn| add_run(conn, "failure-on-read", "failed", "failure"),
            },
            RuleCase {
                id: "success-on-unread",
                reason: "subscribed",
                subject_type: SubjectType::PullRequest,
                unread: true,
                categories: &[],
                setup: |conn| add_run(conn, "success-on-unread", "succeeded", "success"),
            },
        ]);
        let (_dir, mut conn) = temp_db();
        for (number, case) in (1..).zip(cases) {
            let tx = conn.transaction().unwrap();
            upsert_from_notification(
                &tx,
                &rule_case_notification(&case),
                case.subject_type,
                Some(number),
            )
            .unwrap();
            tx.commit().unwrap();
            // As the first activity check would; a case's setup may change it.
            conn.execute(
                "UPDATE thread SET activity_at = updated_at WHERE id = ?1",
                params![case.id],
            )
            .unwrap();
            for (index, category) in case.categories.iter().enumerate() {
                store_events(
                    &conn,
                    case.id,
                    &[event(
                        &format!("{}-{index}", case.id),
                        *category,
                        "2026-11-16T05:00:00Z",
                    )],
                );
            }
            (case.setup)(&conn);
        }

        let lifted: HashSet<String> = attention_events::alert_keys(&conn)
            .unwrap()
            .into_iter()
            .filter(|key| key.category.is_whole_thread())
            .map(|key| key.thread_id)
            .collect();
        let listed = list_for_ui(&conn).unwrap();
        // The home of each row, by the id the row lists under.
        let homes: std::collections::BTreeMap<String, &str> = alert_rows(&conn)
            .unwrap()
            .iter()
            .filter(|row| listed.iter().any(|thread| thread.id == row.id))
            .map(|row| {
                (
                    row.id.clone(),
                    home_name(crate::alerts::home_of(row, lifted.contains(&row.id))),
                )
            })
            .collect();
        let fixture = serde_json::json!({
            "threads": listed,
            "homes": homes,
            "inboxUnread": unread_item_count(&conn).unwrap(),
        });
        let written = serde_json::to_string_pretty(&fixture).unwrap() + "\n";
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(UI_RULES_FIXTURE);
        if std::env::var_os("GITTHREADS_UPDATE_UI_RULES_FIXTURE").is_some() {
            std::fs::write(&path, &written).unwrap();
        }
        let stored = std::fs::read_to_string(&path).unwrap_or_default();
        assert!(
            stored == written,
            "{UI_RULES_FIXTURE} is out of date. Run with GITTHREADS_UPDATE_UI_RULES_FIXTURE=1, then `pnpm test`, and fix whichever side disagrees."
        );
    }

    #[test]
    fn should_keep_a_run_out_of_every_list_and_count_until_its_first_lookup() {
        let (_dir, conn) = temp_db();
        insert_ci_thread(&conn);
        let shown = |conn: &Connection| {
            (
                list_for_ui(conn).unwrap().len(),
                list_for_ui_ids(conn, &ids(&["ci"])).unwrap().len(),
                unread_item_count(conn).unwrap(),
                alert_rows(conn).unwrap().len(),
            )
        };

        assert_eq!(shown(&conn), (0, 0, 0, 0));

        link_ci_thread(&conn, None);
        assert_eq!(shown(&conn), (1, 1, 1, 1));

        // A later update keeps the row listed, and alerts wait for its lookup.
        conn.execute(
            "UPDATE thread SET updated_at = '2026-11-16T07:00:00Z',
                activity_at = '2026-11-16T07:00:00Z'",
            [],
        )
        .unwrap();
        assert_eq!(shown(&conn), (1, 1, 1, 0));
    }

    #[test]
    fn should_list_a_bookmarked_done_run_that_was_never_looked_up() {
        let (_dir, conn) = temp_db();
        insert_ci_thread(&conn);
        set_bookmarked(&conn, &ids(&["ci"]), true).unwrap();
        mark_done_local(&conn, &ids(&["ci"])).unwrap();

        assert_eq!(list_for_ui(&conn).unwrap().len(), 1);
    }
}
