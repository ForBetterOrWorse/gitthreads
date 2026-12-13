use std::collections::HashMap;

use chrono::{DateTime, Utc};
use rusqlite::types::Type;
use rusqlite::{Connection, OptionalExtension, params};

use crate::alerts::is_strictly_newer;
use crate::db::action_queue::{self, Origin, Wanted};
use crate::dto::{AttentionCategory, AutoDoneRule, SubjectState, SubjectType};

/// What the sync knows about one thread when deciding whether to mark it Done.
pub struct AutoDoneFacts {
    pub subject_type: SubjectType,
    pub subject_state: Option<SubjectState>,
    pub is_draft: bool,
    pub is_author: bool,
    /// Opened by a bot account. A thread the user opened is Yours even when this is true.
    pub opened_by_bot: bool,
    /// `None` until the head branch has been checked.
    pub head_branch_exists: Option<bool>,
    /// RFC 3339 time of the thread's latest activity, as GitHub reports it.
    pub updated_at: String,
    /// True only for a personal "Mentioned you" mention that is not cleared.
    pub has_uncleared_mention: bool,
    pub already_done_or_queued: bool,
}

/// The switch that covers a thread, or `None` when no switch applies to it.
pub fn matching_rule(
    subject_type: SubjectType,
    subject_state: Option<SubjectState>,
    is_author: bool,
    opened_by_bot: bool,
) -> Option<AutoDoneRule> {
    use AutoDoneRule::*;
    let (merged_pr, closed_pr, closed_issue) = if is_author {
        (YourPrMerged, YourPrClosed, YourIssueClosed)
    } else if opened_by_bot {
        (BotPrMerged, BotPrClosed, BotIssueClosed)
    } else {
        (OtherPrMerged, OtherPrClosed, OtherIssueClosed)
    };
    match (subject_type, subject_state) {
        (SubjectType::PullRequest, Some(SubjectState::Merged)) => Some(merged_pr),
        (SubjectType::PullRequest, Some(SubjectState::Closed)) => Some(closed_pr),
        (SubjectType::Issue, Some(SubjectState::Closed)) => Some(closed_issue),
        _ => None,
    }
}

/// What prompted an auto-done decision.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Trigger {
    /// A sync or periodic check. New activity means the thread's `updated_at` moved past the
    /// switch's turn-on time.
    Sync,
    /// The user's own action in the app, such as deleting the head branch. GitHub does not
    /// update the thread for it, so the action itself counts as new activity.
    UserAction,
}

/// Whether a thread should be marked Done now. `enabled` maps each On switch to the time it
/// was turned on.
pub fn should_mark_done(
    facts: &AutoDoneFacts,
    enabled: &HashMap<AutoDoneRule, String>,
    trigger: Trigger,
) -> bool {
    let Some(rule) = matching_rule(
        facts.subject_type,
        facts.subject_state,
        facts.is_author,
        facts.opened_by_bot,
    ) else {
        return false;
    };
    let Some(enabled_at) = enabled.get(&rule) else {
        return false;
    };
    // A draft is unfinished work, even when it was closed.
    if facts.is_draft {
        return false;
    }
    // A merged PR whose branch still exists is unfinished cleanup, so it stays
    // in Your PRs until the branch is gone. An unchecked branch counts as there.
    if rule == AutoDoneRule::YourPrMerged && facts.head_branch_exists != Some(false) {
        return false;
    }
    // Switches act only on activity after they were turned on, so turning one on
    // does not sweep up old threads. An unreadable time never matches.
    let has_new_activity =
        trigger == Trigger::UserAction || is_strictly_newer(&facts.updated_at, enabled_at);
    has_new_activity && !facts.has_uncleared_mention && !facts.already_done_or_queued
}

/// Queues the thread as Done when `should_mark_done` says so, reading its facts from the database.
/// Returns whether it queued the thread. A thread with no row is left alone.
pub fn apply(
    conn: &Connection,
    thread_id: &str,
    enabled: &HashMap<AutoDoneRule, String>,
    trigger: Trigger,
    now: DateTime<Utc>,
) -> rusqlite::Result<bool> {
    let facts = conn
        .query_row(
            "SELECT t.subject_type, t.subject_state, t.is_draft, t.is_author, t.opened_by_bot,
                    t.head_branch_exists, t.updated_at,
                    EXISTS (SELECT 1 FROM attention_event e
                            WHERE e.thread_id = t.id AND e.category = ?2 AND NOT e.cleared),
                    t.is_done OR EXISTS (SELECT 1 FROM action_queue q
                                         WHERE q.thread_id = t.id AND q.want_done = 1)
             FROM thread t WHERE t.id = ?1",
            params![thread_id, AttentionCategory::Mention.as_str()],
            |row| {
                let subject_type: String = row.get(0)?;
                let subject_state = row
                    .get::<_, Option<String>>(1)?
                    .map(|text| {
                        SubjectState::from_db(&text).map_err(|_| {
                            rusqlite::Error::FromSqlConversionFailure(
                                1,
                                Type::Text,
                                "unknown enum value".into(),
                            )
                        })
                    })
                    .transpose()?;
                Ok(AutoDoneFacts {
                    subject_type: SubjectType::from_api(&subject_type),
                    subject_state,
                    is_draft: row.get(2)?,
                    is_author: row.get(3)?,
                    opened_by_bot: row.get(4)?,
                    head_branch_exists: row.get(5)?,
                    updated_at: row.get(6)?,
                    has_uncleared_mention: row.get(7)?,
                    already_done_or_queued: row.get(8)?,
                })
            },
        )
        .optional()?;
    let Some(facts) = facts else {
        return Ok(false);
    };
    if !should_mark_done(&facts, enabled, trigger) {
        return Ok(false);
    }
    action_queue::set_wanted(conn, thread_id, Wanted::Done, Origin::AutoDone, now)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use AutoDoneRule::*;

    const ENABLED_AT: &str = "2026-01-01T00:00:00Z";
    const AFTER: &str = "2026-01-02T00:00:00Z";
    const BEFORE: &str = "2025-12-31T00:00:00Z";

    fn facts(
        subject_type: SubjectType,
        subject_state: SubjectState,
        is_author: bool,
    ) -> AutoDoneFacts {
        AutoDoneFacts {
            subject_type,
            subject_state: Some(subject_state),
            is_draft: false,
            is_author,
            opened_by_bot: false,
            head_branch_exists: Some(false),
            updated_at: AFTER.to_string(),
            has_uncleared_mention: false,
            already_done_or_queued: false,
        }
    }

    fn on(rule: AutoDoneRule) -> HashMap<AutoDoneRule, String> {
        HashMap::from([(rule, ENABLED_AT.to_string())])
    }

    #[test]
    fn should_mark_done_only_when_every_condition_holds() {
        use SubjectState::{Closed, Merged, Open};
        use SubjectType::{Discussion, Issue, PullRequest};

        let mut cases: Vec<(&str, AutoDoneFacts, AutoDoneRule, bool)> = vec![
            (
                "your PR merged",
                facts(PullRequest, Merged, true),
                YourPrMerged,
                true,
            ),
            (
                "your PR closed",
                facts(PullRequest, Closed, true),
                YourPrClosed,
                true,
            ),
            (
                "your issue closed",
                facts(Issue, Closed, true),
                YourIssueClosed,
                true,
            ),
            (
                "other PR merged",
                facts(PullRequest, Merged, false),
                OtherPrMerged,
                true,
            ),
            (
                "other PR closed",
                facts(PullRequest, Closed, false),
                OtherPrClosed,
                true,
            ),
            (
                "other issue closed",
                facts(Issue, Closed, false),
                OtherIssueClosed,
                true,
            ),
            (
                "wrong rule on",
                facts(PullRequest, Closed, true),
                OtherPrClosed,
                false,
            ),
            (
                "open PR",
                facts(PullRequest, Open, true),
                YourPrClosed,
                false,
            ),
            (
                "discussion",
                facts(Discussion, Closed, true),
                YourPrClosed,
                false,
            ),
        ];

        let bot = |subject_type, subject_state, is_author| {
            let mut bot = facts(subject_type, subject_state, is_author);
            bot.opened_by_bot = true;
            bot
        };
        cases.push((
            "bot PR merged",
            bot(PullRequest, Merged, false),
            BotPrMerged,
            true,
        ));
        cases.push((
            "bot PR closed",
            bot(PullRequest, Closed, false),
            BotPrClosed,
            true,
        ));
        cases.push((
            "bot issue closed",
            bot(Issue, Closed, false),
            BotIssueClosed,
            true,
        ));
        cases.push((
            "bot PR merged, only Other rule on",
            bot(PullRequest, Merged, false),
            OtherPrMerged,
            false,
        ));
        cases.push((
            "bot PR closed, only Other rule on",
            bot(PullRequest, Closed, false),
            OtherPrClosed,
            false,
        ));
        cases.push((
            "bot issue closed, only Other rule on",
            bot(Issue, Closed, false),
            OtherIssueClosed,
            false,
        ));
        cases.push((
            "your PR closed by bot flag, Your rule",
            bot(PullRequest, Closed, true),
            YourPrClosed,
            true,
        ));
        cases.push((
            "your PR closed by bot flag, Bot rule only",
            bot(PullRequest, Closed, true),
            BotPrClosed,
            false,
        ));
        let mut bot_draft = bot(PullRequest, Closed, false);
        bot_draft.is_draft = true;
        cases.push(("bot draft", bot_draft, BotPrClosed, false));

        let mut no_state = facts(PullRequest, Closed, true);
        no_state.subject_state = None;
        cases.push(("no state", no_state, YourPrClosed, false));

        let mut draft = facts(PullRequest, Closed, true);
        draft.is_draft = true;
        cases.push(("draft", draft, YourPrClosed, false));

        let mut branch_there = facts(PullRequest, Merged, true);
        branch_there.head_branch_exists = Some(true);
        cases.push((
            "yours merged, branch there",
            branch_there,
            YourPrMerged,
            false,
        ));

        let mut branch_unchecked = facts(PullRequest, Merged, true);
        branch_unchecked.head_branch_exists = None;
        cases.push((
            "yours merged, branch unchecked",
            branch_unchecked,
            YourPrMerged,
            false,
        ));

        let mut other_branch_there = facts(PullRequest, Merged, false);
        other_branch_there.head_branch_exists = Some(true);
        cases.push((
            "other merged, branch there",
            other_branch_there,
            OtherPrMerged,
            true,
        ));

        let mut same_time = facts(PullRequest, Closed, true);
        same_time.updated_at = ENABLED_AT.to_string();
        cases.push(("updated at enable time", same_time, YourPrClosed, false));

        let mut older = facts(PullRequest, Closed, true);
        older.updated_at = BEFORE.to_string();
        cases.push(("updated before enable time", older, YourPrClosed, false));

        let mut mention = facts(PullRequest, Closed, true);
        mention.has_uncleared_mention = true;
        cases.push(("personal mention", mention, YourPrClosed, false));

        let mut queued = facts(PullRequest, Closed, true);
        queued.already_done_or_queued = true;
        cases.push(("already done or queued", queued, YourPrClosed, false));

        for (name, facts, rule, expected) in cases {
            let decided = should_mark_done(&facts, &on(rule), Trigger::Sync);
            assert_eq!(decided, expected, "{name}");
        }
    }

    #[test]
    fn should_count_a_user_action_as_new_activity() {
        let mut older = facts(SubjectType::PullRequest, SubjectState::Merged, true);
        older.updated_at = BEFORE.to_string();
        let enabled = on(YourPrMerged);
        assert!(should_mark_done(&older, &enabled, Trigger::UserAction));
        assert!(!should_mark_done(&older, &enabled, Trigger::Sync));

        older.has_uncleared_mention = true;
        assert!(!should_mark_done(&older, &enabled, Trigger::UserAction));
    }
}
