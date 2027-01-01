use jiff::Timestamp;
use rusqlite::types::Type;
use rusqlite::{Connection, params};

use crate::alerts::is_strictly_newer;
use crate::db::action_queue::{self, Origin, Wanted};
use crate::db::auto_done_filters::{self, AutoDoneFilterRow};
use crate::db::threads;
use crate::dto::{
    AttentionCategory, AutoDoneFilterActivity, AutoDoneFilterAuthor, AutoDoneFilterAuthorName,
    AutoDoneFilterAuthorValue, AutoDoneFilterCondition, AutoDoneFilterConditions,
    AutoDoneFilterGroup, AutoDoneFilterMatch, AutoDoneFilterOp, AutoDoneFilterRepository,
    AutoDoneFilterStatus, AutoDoneFilterType, CanonicalAutoDoneFilter, SubjectState, SubjectType,
};

/// Which requests to the user's teams a thread holds.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct TeamRequests {
    pub review: bool,
    pub mention: bool,
}

impl TeamRequests {
    const ALL: Self = Self {
        review: true,
        mention: true,
    };

    fn holds(self, activity: AutoDoneFilterActivity) -> bool {
        match activity {
            AutoDoneFilterActivity::TeamReviewRequested => self.review,
            AutoDoneFilterActivity::TeamMention => self.mention,
        }
    }
}

/// The team requests of a thread, for a rule that includes them and one that excludes them.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct TeamActivity {
    /// Every request, read or cleared.
    pub any: TeamRequests,
    /// The requests the user has not cleared.
    pub uncleared: TeamRequests,
}

impl TeamActivity {
    /// Adds a request of `category`. Other categories are not team requests and change nothing.
    pub fn add(&mut self, category: AttentionCategory, cleared: bool) {
        let mut request = TeamRequests::default();
        match category {
            AttentionCategory::TeamReviewRequested => request.review = true,
            AttentionCategory::TeamMention => request.mention = true,
            _ => return,
        }
        self.merge(Self {
            any: request,
            uncleared: if cleared {
                TeamRequests::default()
            } else {
                request
            },
        });
    }

    fn merge(&mut self, other: Self) {
        self.any.review |= other.any.review;
        self.any.mention |= other.any.mention;
        self.uncleared.review |= other.uncleared.review;
        self.uncleared.mention |= other.uncleared.mention;
    }
}

/// What the sync knows about one thread when deciding whether to mark it Done.
#[derive(Clone)]
pub struct AutoDoneFacts {
    pub subject_type: SubjectType,
    pub subject_state: Option<SubjectState>,
    pub is_draft: bool,
    pub is_author: bool,
    /// Normalized login of the bot that opened the thread. A thread the user opened is Yours
    /// even when this is set.
    pub bot_login: Option<String>,
    /// `None` until the head branch has been checked.
    pub head_branch_exists: Option<bool>,
    /// RFC 3339 time of the thread's latest activity, as GitHub reports it.
    pub updated_at: String,
    /// RFC 3339 time of the opening post. `None` until a full check has read it.
    pub opened_at: Option<String>,
    /// A person commented or reviewed after the opening post.
    pub has_person_reply: bool,
    /// True only for a personal "Mentioned you" mention that is not cleared.
    pub has_uncleared_mention: bool,
    /// An uncleared personal review request or assignment.
    pub has_uncleared_personal_request: bool,
    pub team_activity: TeamActivity,
    pub already_done_or_queued: bool,
    /// The user set a reminder on the thread's row.
    pub has_reminder: bool,
    /// Label names with GitHub's casing. `None` until a check has read them.
    pub labels: Option<Vec<String>>,
    /// `owner/name`, with GitHub's casing.
    pub repo_full_name: String,
    pub repo_owner: String,
    /// Who opened the thread, with GitHub's casing.
    pub author_login: Option<String>,
}

/// The On rules.
#[derive(Default)]
pub struct AutoDoneRules(Vec<AutoDoneFilterRow>);

impl AutoDoneRules {
    pub fn load(conn: &Connection) -> rusqlite::Result<Self> {
        let mut rules = auto_done_filters::list(conn)?;
        rules.retain(|rule| rule.enabled);
        Ok(Self(rules))
    }

    /// True when no rule is On, so no thread can be marked Done.
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// Whether any On rule can match the user's own merged pull request.
    pub fn can_match_own_merged_pull_request(&self) -> bool {
        self.0.iter().any(|rule| {
            rule.conditions
                .conditions
                .iter()
                .all(|condition| match condition {
                    AutoDoneFilterCondition::Author(AutoDoneFilterAuthor::Any { values }) => {
                        values.contains(&AutoDoneFilterAuthorValue::Group(AutoDoneFilterGroup::You))
                    }
                    AutoDoneFilterCondition::Type { values, .. } => {
                        values.contains(&AutoDoneFilterType::PullRequest)
                    }
                    AutoDoneFilterCondition::Status { values, .. } => {
                        values.contains(&AutoDoneFilterStatus::Merged)
                    }
                    // These can match it, depending on the thread.
                    AutoDoneFilterCondition::Author(AutoDoneFilterAuthor::None { .. })
                    | AutoDoneFilterCondition::Label { .. }
                    | AutoDoneFilterCondition::Repository { .. }
                    | AutoDoneFilterCondition::Activity { .. } => true,
                })
        })
    }
}

/// Whether a thread is what a rule's conditions describe, whatever its activity and whatever would
/// keep it in the inbox. Only issues and pull requests with a known state match any rule.
pub fn matches(conditions: &AutoDoneFilterConditions, facts: &AutoDoneFacts) -> bool {
    let kind = match facts.subject_type {
        SubjectType::Issue => AutoDoneFilterType::Issue,
        SubjectType::PullRequest => AutoDoneFilterType::PullRequest,
        _ => return false,
    };
    let Some(state) = facts.subject_state else {
        return false;
    };
    match conditions.matching {
        AutoDoneFilterMatch::All => conditions
            .conditions
            .iter()
            .all(|condition| match condition {
                AutoDoneFilterCondition::Author(AutoDoneFilterAuthor::Any { values }) => {
                    values.iter().any(|value| match value {
                        AutoDoneFilterAuthorValue::Group(group) => *group == group_of(facts),
                        AutoDoneFilterAuthorValue::Person(login) => is_person(facts, login),
                        AutoDoneFilterAuthorValue::Bot(login) => is_bot(facts, login),
                    })
                }
                AutoDoneFilterCondition::Author(AutoDoneFilterAuthor::None { values }) => {
                    !values.iter().any(|value| match value {
                        AutoDoneFilterAuthorName::Person(login) => is_person(facts, login),
                        AutoDoneFilterAuthorName::Bot(login) => is_bot(facts, login),
                    })
                }
                AutoDoneFilterCondition::Label { op, values } => {
                    facts.labels.as_ref().is_some_and(|labels| {
                        let listed = labels
                            .iter()
                            .any(|label| values.contains(&label.to_lowercase()));
                        listed == (*op == AutoDoneFilterOp::Any)
                    })
                }
                AutoDoneFilterCondition::Repository { op, values } => {
                    let listed = values.iter().any(|value| match value {
                        AutoDoneFilterRepository::Repo(name) => {
                            facts.repo_full_name.eq_ignore_ascii_case(name)
                        }
                        AutoDoneFilterRepository::Owner(name) => {
                            facts.repo_owner.eq_ignore_ascii_case(name)
                        }
                    });
                    listed == (*op == AutoDoneFilterOp::Any)
                }
                AutoDoneFilterCondition::Type { values, .. } => values.contains(&kind),
                AutoDoneFilterCondition::Status { values, .. } => {
                    covers_whatever_replies(facts, state, values)
                        || values
                            .iter()
                            .any(|status| has_status(facts, state, *status))
                }
                AutoDoneFilterCondition::Activity { op, values } => match op {
                    AutoDoneFilterOp::Any => values
                        .iter()
                        .any(|value| facts.team_activity.any.holds(*value)),
                    AutoDoneFilterOp::None => !values
                        .iter()
                        .any(|value| facts.team_activity.uncleared.holds(*value)),
                },
            }),
    }
}

/// The author group a thread belongs to. A thread the user opened is theirs even when a bot login
/// is set.
fn group_of(facts: &AutoDoneFacts) -> AutoDoneFilterGroup {
    if facts.is_author {
        AutoDoneFilterGroup::You
    } else if facts.bot_login.is_some() {
        AutoDoneFilterGroup::Bots
    } else {
        AutoDoneFilterGroup::People
    }
}

/// `login` is lowercase, as rules store it.
fn is_person(facts: &AutoDoneFacts, login: &str) -> bool {
    group_of(facts) == AutoDoneFilterGroup::People
        && facts
            .author_login
            .as_deref()
            .is_some_and(|author| author.eq_ignore_ascii_case(login))
}

fn is_bot(facts: &AutoDoneFacts, login: &str) -> bool {
    group_of(facts) == AutoDoneFilterGroup::Bots && facts.bot_login.as_deref() == Some(login)
}

/// Whether the thread is an open one that `statuses` cover with or without replies. Then it matters
/// neither whether a person replied, which is unknown for a workflow run, nor when it was opened.
fn covers_whatever_replies(
    facts: &AutoDoneFacts,
    state: SubjectState,
    statuses: &[AutoDoneFilterStatus],
) -> bool {
    state == SubjectState::Open
        && !facts.is_draft
        && statuses.contains(&AutoDoneFilterStatus::New)
        && statuses.contains(&AutoDoneFilterStatus::Open)
}

fn has_status(facts: &AutoDoneFacts, state: SubjectState, status: AutoDoneFilterStatus) -> bool {
    match status {
        AutoDoneFilterStatus::New => {
            state == SubjectState::Open
                && !facts.is_draft
                && facts.opened_at.is_some()
                && !facts.has_person_reply
        }
        AutoDoneFilterStatus::Open => {
            state == SubjectState::Open && !facts.is_draft && facts.has_person_reply
        }
        AutoDoneFilterStatus::Draft => state == SubjectState::Open && facts.is_draft,
        AutoDoneFilterStatus::Merged => state == SubjectState::Merged,
        AutoDoneFilterStatus::Closed => state == SubjectState::Closed,
    }
}

/// Whether a thread that matches `rule` stays in the inbox anyway, because something on it still
/// needs the user, the user set a reminder on it, or it has no activity the rule acts on.
fn is_held_back(rule: &AutoDoneFilterRow, facts: &AutoDoneFacts, trigger: Trigger) -> bool {
    if facts.has_uncleared_mention || facts.already_done_or_queued || facts.has_reminder {
        return true;
    }
    let is_open = facts.subject_state == Some(SubjectState::Open);
    if is_open && facts.has_uncleared_personal_request {
        return true;
    }
    // A merged PR whose branch still exists is unfinished cleanup, so it stays
    // in Your PRs until the branch is gone. An unchecked branch counts as there.
    if facts.is_author
        && facts.subject_type == SubjectType::PullRequest
        && facts.subject_state == Some(SubjectState::Merged)
        && facts.head_branch_exists != Some(false)
    {
        return true;
    }
    if trigger == Trigger::UserAction {
        return is_open;
    }
    !has_new_activity(rule, facts)
}

/// Rules act only on activity after `active_since`, so turning one on does not sweep up old
/// threads. For the `new` status without `open`, that activity is the opening itself. One status of the thread's
/// with new activity is enough. An unreadable time is never new.
fn has_new_activity(rule: &AutoDoneFilterRow, facts: &AutoDoneFacts) -> bool {
    let is_newer = |time: &str| is_strictly_newer(time, &rule.active_since);
    let statuses = rule
        .conditions
        .conditions
        .iter()
        .find_map(|condition| match condition {
            AutoDoneFilterCondition::Status { values, .. } => Some(values),
            _ => None,
        });
    let (Some(statuses), Some(state)) = (statuses, facts.subject_state) else {
        return is_newer(&facts.updated_at);
    };
    if covers_whatever_replies(facts, state, statuses) {
        return is_newer(&facts.updated_at);
    }
    statuses
        .iter()
        .filter(|status| has_status(facts, state, **status))
        .any(|status| match status {
            AutoDoneFilterStatus::New => facts.opened_at.as_deref().is_some_and(is_newer),
            _ => is_newer(&facts.updated_at),
        })
}

/// What prompted an auto-done decision.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Trigger {
    /// A sync or periodic check. New activity means the thread's `updated_at`, or its opening for
    /// the `new` status, is after the rule became active.
    Sync,
    /// The user's own action in the app, such as deleting the head branch. GitHub does not
    /// update the thread for it, so the action itself counts as new activity. It applies to
    /// merged and closed threads only.
    UserAction,
}

/// Whether a thread should be marked Done now: an On rule matches it and nothing holds it back.
pub fn should_mark_done(facts: &AutoDoneFacts, rules: &AutoDoneRules, trigger: Trigger) -> bool {
    rules
        .0
        .iter()
        .any(|rule| matches(&rule.conditions, facts) && !is_held_back(rule, facts, trigger))
}

/// The Live notifications of one inbox row.
pub struct LiveRow {
    /// What the rules judge the whole row by.
    pub facts: AutoDoneFacts,
    /// The notifications that are not queued as Done yet.
    unqueued: Vec<String>,
    /// One of them is a workflow wait.
    has_workflow_wait: bool,
}

/// The row `thread_id` belongs to, or `None` when it has no Live notification. The pull request's
/// own notification is judged while it is Live, so its mention keeps the whole row. Without it, the
/// newest Live notification of a workflow run is judged as the pull request.
pub fn live_row(conn: &Connection, thread_id: &str) -> rusqlite::Result<Option<LiveRow>> {
    // The reminder can be on any notification of the row, also one that is not Live.
    let has_reminder = threads::row_has_reminder(conn, thread_id)?;
    // Newest first.
    let mut live = Vec::new();
    let mut has_workflow_wait = false;
    for id in threads::live_row_ids(conn, thread_id)? {
        has_workflow_wait |= threads::is_workflow_wait(conn, &id)?;
        let facts = load_facts(conn, &id, has_reminder)?;
        live.push((id, facts));
    }
    if live.is_empty() {
        return Ok(None);
    }
    let judged = live
        .iter()
        .position(|(_, facts)| facts.subject_type != SubjectType::CheckSuite)
        .unwrap_or(0);
    // A run that arrived after the branch answer has none of its own, and a gone branch stays
    // gone for the whole row.
    let head_branch_exists = live
        .iter()
        .filter_map(|(_, facts)| facts.head_branch_exists)
        .min();
    // One that is queued already keeps its retry state.
    let unqueued = live
        .iter()
        .filter(|(_, facts)| !facts.already_done_or_queued)
        .map(|(id, _)| id.clone())
        .collect();
    let mut facts = live.swap_remove(judged).1;
    facts.head_branch_exists = head_branch_exists;
    // A run has no opening time, so the `new` status never matches it.
    if facts.subject_type == SubjectType::CheckSuite {
        facts.subject_type = SubjectType::PullRequest;
    }
    Ok(Some(LiveRow {
        facts,
        unqueued,
        has_workflow_wait,
    }))
}

/// Queues every Live notification of the row `thread_id` belongs to as Done when `should_mark_done`
/// says so for the row. Returns whether it queued any.
pub fn apply(
    conn: &Connection,
    thread_id: &str,
    rules: &AutoDoneRules,
    trigger: Trigger,
    now: Timestamp,
) -> rusqlite::Result<bool> {
    let Some(row) = live_row(conn, thread_id)? else {
        return Ok(false);
    };
    queue_row(conn, &row, rules, trigger, now)
}

/// What a full check found the thread asks of the user, whether or not the user has read it. The
/// store holds only what came after the user last read the thread, so a request read on GitHub first
/// is only here.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Asked {
    /// A personal mention that is not cleared.
    pub mention: bool,
    /// A personal review request or assignment that is not cleared.
    pub personal_request: bool,
    pub team_activity: TeamActivity,
}

/// `apply` after a full check of the thread, which also judges an open thread by what it `asked`.
/// On a merged or closed one, a mention or a team request counts only when it is stored, because
/// Need attention lists that one and the user can clear it.
pub fn apply_after_full_check(
    conn: &Connection,
    thread_id: &str,
    rules: &AutoDoneRules,
    asked: Asked,
    now: Timestamp,
) -> rusqlite::Result<bool> {
    let Some(mut row) = live_row(conn, thread_id)? else {
        return Ok(false);
    };
    if row.facts.subject_state == Some(SubjectState::Open) {
        row.facts.has_uncleared_mention |= asked.mention;
        row.facts.has_uncleared_personal_request |= asked.personal_request;
        row.facts.team_activity.merge(asked.team_activity);
    }
    queue_row(conn, &row, rules, Trigger::Sync, now)
}

fn queue_row(
    conn: &Connection,
    row: &LiveRow,
    rules: &AutoDoneRules,
    trigger: Trigger,
    now: Timestamp,
) -> rusqlite::Result<bool> {
    // An open pull request whose workflows wait for approval still needs the user.
    let awaits_approval =
        row.has_workflow_wait && row.facts.subject_state == Some(SubjectState::Open);
    if awaits_approval || !should_mark_done(&row.facts, rules, trigger) {
        return Ok(false);
    }
    for id in &row.unqueued {
        action_queue::set_wanted(conn, id, Wanted::Done, Origin::AutoDone, now)?;
    }
    Ok(true)
}

/// What a state check settled for the thread's row.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AfterStateCheck {
    /// It stays in the inbox.
    Kept,
    /// It was queued as Done.
    Queued,
    /// It is open and a rule may cover it, which only a full check can settle.
    NeedsFullCheck,
}

/// `apply` after a state check of the thread, which reads no events. That settles a merged or closed
/// thread. For an open one, only a full check can tell when it was opened, whether a person replied,
/// and what it asks of the user and their teams. So an unknown opening counts as recent here, and a
/// rule may cover the thread when it would with or without a reply or a team request.
pub fn apply_after_state_check(
    conn: &Connection,
    thread_id: &str,
    rules: &AutoDoneRules,
    now: Timestamp,
) -> rusqlite::Result<AfterStateCheck> {
    let Some(mut row) = live_row(conn, thread_id)? else {
        return Ok(AfterStateCheck::Kept);
    };
    if row.facts.subject_state == Some(SubjectState::Open) {
        if row.facts.opened_at.is_none() {
            row.facts.opened_at = Some(row.facts.updated_at.clone());
        }
        let mut requested = row.facts.clone();
        requested.team_activity.any = TeamRequests::ALL;
        let may_match = [row.facts, requested].into_iter().any(|mut facts| {
            let stored = should_mark_done(&facts, rules, Trigger::Sync);
            facts.has_person_reply = true;
            stored || should_mark_done(&facts, rules, Trigger::Sync)
        });
        return Ok(if may_match {
            AfterStateCheck::NeedsFullCheck
        } else {
            AfterStateCheck::Kept
        });
    }
    Ok(if queue_row(conn, &row, rules, Trigger::Sync, now)? {
        AfterStateCheck::Queued
    } else {
        AfterStateCheck::Kept
    })
}

/// How many inbox rows the conditions match now, whatever their activity and whatever would keep
/// them in the inbox.
pub fn count_matching_rows(
    conn: &Connection,
    filter: &CanonicalAutoDoneFilter,
) -> rusqlite::Result<u32> {
    let mut count = 0;
    for id in threads::one_id_per_row(conn)? {
        if live_row(conn, &id)?.is_some_and(|row| matches(filter.conditions(), &row.facts)) {
            count += 1;
        }
    }
    Ok(count)
}

fn load_facts(
    conn: &Connection,
    thread_id: &str,
    has_reminder: bool,
) -> rusqlite::Result<AutoDoneFacts> {
    let mut team_activity = TeamActivity::default();
    let mut requests =
        conn.prepare_cached("SELECT category, cleared FROM attention_event WHERE thread_id = ?1")?;
    let mut rows = requests.query(params![thread_id])?;
    while let Some(row) = rows.next()? {
        let category: String = row.get(0)?;
        if category == AttentionCategory::TeamReviewRequested.as_str() {
            team_activity.add(AttentionCategory::TeamReviewRequested, row.get(1)?);
        } else if category == AttentionCategory::TeamMention.as_str() {
            team_activity.add(AttentionCategory::TeamMention, row.get(1)?);
        }
    }
    conn.query_row(
        "SELECT t.subject_type, t.subject_state, t.is_draft, t.is_author, t.bot_login,
                    t.head_branch_exists, t.updated_at, t.opened_at, t.has_person_reply,
                    EXISTS (SELECT 1 FROM attention_event e
                            WHERE e.thread_id = t.id AND e.category = ?2 AND NOT e.cleared),
                    EXISTS (SELECT 1 FROM attention_event e
                            WHERE e.thread_id = t.id AND e.category IN (?3, ?4)
                              AND NOT e.cleared),
                    t.is_done OR EXISTS (SELECT 1 FROM action_queue q
                                         WHERE q.thread_id = t.id AND q.want_done = 1),
                    t.labels, t.repo_full_name, t.repo_owner, t.author_login
             FROM thread t WHERE t.id = ?1",
        params![
            thread_id,
            AttentionCategory::Mention.as_str(),
            AttentionCategory::ReviewRequested.as_str(),
            AttentionCategory::Assign.as_str(),
        ],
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
                bot_login: row.get(4)?,
                head_branch_exists: row.get(5)?,
                updated_at: row.get(6)?,
                opened_at: row.get(7)?,
                has_person_reply: row.get(8)?,
                has_uncleared_mention: row.get(9)?,
                has_uncleared_personal_request: row.get(10)?,
                team_activity,
                already_done_or_queued: row.get(11)?,
                has_reminder,
                labels: row.get::<_, Option<String>>(12)?.map(|text| {
                    serde_json::from_str(&text).expect("thread.labels is written as a JSON array")
                }),
                repo_full_name: row.get(13)?,
                repo_owner: row.get(14)?,
                author_login: row.get(15)?,
            })
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::test_support::temp_db;
    use serde_json::{Value, json};

    const ENABLED_AT: &str = "2026-01-01T00:00:00Z";
    const AFTER: &str = "2026-01-02T00:00:00Z";
    const BEFORE: &str = "2025-12-31T00:00:00Z";

    /// A rule for one author group, subject type, and status.
    type Simple = (&'static str, &'static str, &'static str);
    const YOUR_PR_MERGED: Simple = ("you", "pull-request", "merged");
    const YOUR_PR_CLOSED: Simple = ("you", "pull-request", "closed");
    const YOUR_ISSUE_CLOSED: Simple = ("you", "issue", "closed");
    const OTHER_PR_OPENED: Simple = ("people", "pull-request", "new");
    const OTHER_PR_MERGED: Simple = ("people", "pull-request", "merged");
    const OTHER_PR_CLOSED: Simple = ("people", "pull-request", "closed");
    const OTHER_ISSUE_OPENED: Simple = ("people", "issue", "new");
    const OTHER_ISSUE_CLOSED: Simple = ("people", "issue", "closed");
    const BOT_PR_OPENED: Simple = ("bots", "pull-request", "new");
    const BOT_PR_MERGED: Simple = ("bots", "pull-request", "merged");
    const BOT_PR_CLOSED: Simple = ("bots", "pull-request", "closed");
    const BOT_ISSUE_OPENED: Simple = ("bots", "issue", "new");
    const BOT_ISSUE_CLOSED: Simple = ("bots", "issue", "closed");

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
            bot_login: None,
            head_branch_exists: Some(false),
            updated_at: AFTER.to_string(),
            opened_at: Some(AFTER.to_string()),
            has_person_reply: false,
            has_uncleared_mention: false,
            has_uncleared_personal_request: false,
            team_activity: TeamActivity::default(),
            already_done_or_queued: false,
            has_reminder: false,
            labels: Some(Vec::new()),
            repo_full_name: "o/r".to_string(),
            repo_owner: "o".to_string(),
            author_login: None,
        }
    }

    fn conditions(conditions: Value) -> AutoDoneFilterConditions {
        serde_json::from_value(json!({"match": "all", "conditions": conditions})).unwrap()
    }

    /// On rules with these conditions, active since `ENABLED_AT`.
    fn rules(all: impl IntoIterator<Item = Value>) -> AutoDoneRules {
        AutoDoneRules(
            all.into_iter()
                .zip(1..)
                .map(|(each, id)| AutoDoneFilterRow {
                    id,
                    conditions: conditions(each),
                    enabled: true,
                    active_since: ENABLED_AT.to_string(),
                })
                .collect(),
        )
    }

    /// The conditions of a simple rule whose author condition names `authors`.
    fn simple(authors: Value, (_, kind, status): Simple) -> Vec<Value> {
        vec![
            json!({"field": "author", "op": "any", "values": [authors]}),
            json!({"field": "type", "op": "any", "values": [kind]}),
            json!({"field": "status", "op": "any", "values": [status]}),
        ]
    }

    /// Simple rules for the author groups, where the Bots ones leave out each bot in `bots`, plus
    /// each of those bots' own rules.
    fn simple_rules(groups: &[Simple], bots: &[(&str, &[Simple])]) -> AutoDoneRules {
        let mut all = Vec::new();
        for &rule in groups {
            let mut each = simple(json!({"group": rule.0}), rule);
            if rule.0 == "bots" && !bots.is_empty() {
                let names: Vec<Value> = bots
                    .iter()
                    .map(|(login, _)| json!({"bot": login}))
                    .collect();
                each.push(json!({"field": "author", "op": "none", "values": names}));
            }
            all.push(json!(each));
        }
        for (login, own) in bots {
            for &rule in *own {
                all.push(json!(simple(json!({"bot": login}), rule)));
            }
        }
        rules(all)
    }

    fn on(rule: Simple) -> AutoDoneRules {
        simple_rules(&[rule], &[])
    }

    #[test]
    fn should_mark_done_only_when_every_condition_holds() {
        use SubjectState::{Closed, Merged, Open};
        use SubjectType::{Discussion, Issue, PullRequest};

        let mut cases: Vec<(&str, AutoDoneFacts, Simple, bool)> = vec![
            (
                "your PR merged",
                facts(PullRequest, Merged, true),
                YOUR_PR_MERGED,
                true,
            ),
            (
                "your PR closed",
                facts(PullRequest, Closed, true),
                YOUR_PR_CLOSED,
                true,
            ),
            (
                "your issue closed",
                facts(Issue, Closed, true),
                YOUR_ISSUE_CLOSED,
                true,
            ),
            (
                "other PR merged",
                facts(PullRequest, Merged, false),
                OTHER_PR_MERGED,
                true,
            ),
            (
                "other PR closed",
                facts(PullRequest, Closed, false),
                OTHER_PR_CLOSED,
                true,
            ),
            (
                "other issue closed",
                facts(Issue, Closed, false),
                OTHER_ISSUE_CLOSED,
                true,
            ),
            (
                "wrong rule on",
                facts(PullRequest, Closed, true),
                OTHER_PR_CLOSED,
                false,
            ),
            (
                "open PR",
                facts(PullRequest, Open, true),
                YOUR_PR_CLOSED,
                false,
            ),
            (
                "discussion",
                facts(Discussion, Closed, true),
                YOUR_PR_CLOSED,
                false,
            ),
        ];

        let bot = |subject_type, subject_state, is_author| {
            let mut bot = facts(subject_type, subject_state, is_author);
            bot.bot_login = Some("dependabot".to_string());
            bot
        };
        cases.push((
            "bot PR merged",
            bot(PullRequest, Merged, false),
            BOT_PR_MERGED,
            true,
        ));
        cases.push((
            "bot PR closed",
            bot(PullRequest, Closed, false),
            BOT_PR_CLOSED,
            true,
        ));
        cases.push((
            "bot issue closed",
            bot(Issue, Closed, false),
            BOT_ISSUE_CLOSED,
            true,
        ));
        cases.push((
            "bot PR merged, only Other rule on",
            bot(PullRequest, Merged, false),
            OTHER_PR_MERGED,
            false,
        ));
        cases.push((
            "bot PR closed, only Other rule on",
            bot(PullRequest, Closed, false),
            OTHER_PR_CLOSED,
            false,
        ));
        cases.push((
            "bot issue closed, only Other rule on",
            bot(Issue, Closed, false),
            OTHER_ISSUE_CLOSED,
            false,
        ));
        cases.push((
            "your PR closed by bot flag, Your rule",
            bot(PullRequest, Closed, true),
            YOUR_PR_CLOSED,
            true,
        ));
        cases.push((
            "your PR closed by bot flag, Bot rule only",
            bot(PullRequest, Closed, true),
            BOT_PR_CLOSED,
            false,
        ));
        let mut no_state = facts(PullRequest, Closed, true);
        no_state.subject_state = None;
        cases.push(("no state", no_state, YOUR_PR_CLOSED, false));

        let mut branch_there = facts(PullRequest, Merged, true);
        branch_there.head_branch_exists = Some(true);
        cases.push((
            "yours merged, branch there",
            branch_there,
            YOUR_PR_MERGED,
            false,
        ));

        let mut branch_unchecked = facts(PullRequest, Merged, true);
        branch_unchecked.head_branch_exists = None;
        cases.push((
            "yours merged, branch unchecked",
            branch_unchecked,
            YOUR_PR_MERGED,
            false,
        ));

        let mut other_branch_there = facts(PullRequest, Merged, false);
        other_branch_there.head_branch_exists = Some(true);
        cases.push((
            "other merged, branch there",
            other_branch_there,
            OTHER_PR_MERGED,
            true,
        ));

        let mut same_time = facts(PullRequest, Closed, true);
        same_time.updated_at = ENABLED_AT.to_string();
        cases.push(("updated at enable time", same_time, YOUR_PR_CLOSED, false));

        let mut older = facts(PullRequest, Closed, true);
        older.updated_at = BEFORE.to_string();
        cases.push(("updated before enable time", older, YOUR_PR_CLOSED, false));

        let mut mention = facts(PullRequest, Closed, true);
        mention.has_uncleared_mention = true;
        cases.push(("personal mention", mention, YOUR_PR_CLOSED, false));

        let mut queued = facts(PullRequest, Closed, true);
        queued.already_done_or_queued = true;
        cases.push(("already done or queued", queued, YOUR_PR_CLOSED, false));

        for (name, facts, rule, expected) in cases {
            let decided = should_mark_done(&facts, &on(rule), Trigger::Sync);
            assert_eq!(decided, expected, "{name}");
        }
    }

    #[test]
    fn should_mark_opened_threads_done_only_when_every_condition_holds() {
        use SubjectState::{Closed, Open};
        use SubjectType::{Issue, PullRequest};

        let bot_facts = |subject_type, subject_state| {
            let mut bot = facts(subject_type, subject_state, false);
            bot.bot_login = Some("dependabot".to_string());
            bot
        };
        let all_opened = [
            OTHER_PR_OPENED,
            OTHER_ISSUE_OPENED,
            BOT_PR_OPENED,
            BOT_ISSUE_OPENED,
        ];
        let mut cases: Vec<(&str, AutoDoneFacts, AutoDoneRules, bool)> = vec![
            (
                "other PR opened",
                facts(PullRequest, Open, false),
                on(OTHER_PR_OPENED),
                true,
            ),
            (
                "other issue opened",
                facts(Issue, Open, false),
                on(OTHER_ISSUE_OPENED),
                true,
            ),
            (
                "bot PR opened",
                bot_facts(PullRequest, Open),
                on(BOT_PR_OPENED),
                true,
            ),
            (
                "bot issue opened",
                bot_facts(Issue, Open),
                on(BOT_ISSUE_OPENED),
                true,
            ),
            (
                "your PR opened has no switch",
                facts(PullRequest, Open, true),
                simple_rules(&all_opened, &[]),
                false,
            ),
            (
                "your issue opened has no switch",
                facts(Issue, Open, true),
                simple_rules(&all_opened, &[]),
                false,
            ),
            (
                "other PR opened, only issue switch on",
                facts(PullRequest, Open, false),
                on(OTHER_ISSUE_OPENED),
                false,
            ),
            (
                "bot PR opened, only Other switch on",
                bot_facts(PullRequest, Open),
                on(OTHER_PR_OPENED),
                false,
            ),
            (
                "listed bot Off while Bots On",
                bot_facts(PullRequest, Open),
                simple_rules(&[BOT_PR_OPENED], &[("dependabot", &[])]),
                false,
            ),
            (
                "listed bot On while Bots Off",
                bot_facts(PullRequest, Open),
                simple_rules(&[], &[("dependabot", &[BOT_PR_OPENED])]),
                true,
            ),
            (
                "listed bot's other switch does not cover this outcome",
                bot_facts(PullRequest, Open),
                simple_rules(&[BOT_PR_OPENED], &[("dependabot", &[BOT_ISSUE_OPENED])]),
                false,
            ),
            (
                "unlisted bot follows Bots",
                bot_facts(PullRequest, Open),
                simple_rules(&[BOT_PR_OPENED], &[("renovate", &[])]),
                true,
            ),
            (
                "listed bot replaces Bots for closed too",
                bot_facts(PullRequest, Closed),
                simple_rules(&[BOT_PR_CLOSED], &[("dependabot", &[])]),
                false,
            ),
            (
                "listed bot closed switch On while Bots Off",
                bot_facts(PullRequest, Closed),
                simple_rules(&[], &[("dependabot", &[BOT_PR_CLOSED])]),
                true,
            ),
        ];

        let mut draft = facts(PullRequest, Open, false);
        draft.is_draft = true;
        cases.push(("draft PR opened", draft, on(OTHER_PR_OPENED), false));

        let mut before = facts(PullRequest, Open, false);
        before.opened_at = Some(BEFORE.to_string());
        cases.push((
            "opened before switch turned on",
            before,
            on(OTHER_PR_OPENED),
            false,
        ));

        let mut unknown = facts(PullRequest, Open, false);
        unknown.opened_at = None;
        cases.push(("opening time unknown", unknown, on(OTHER_PR_OPENED), false));

        let mut replied = facts(PullRequest, Open, false);
        replied.has_person_reply = true;
        cases.push(("person replied", replied, on(OTHER_PR_OPENED), false));

        let mut requested = facts(PullRequest, Open, false);
        requested.has_uncleared_personal_request = true;
        cases.push((
            "personal review request",
            requested,
            on(OTHER_PR_OPENED),
            false,
        ));

        let mut mention = facts(PullRequest, Open, false);
        mention.has_uncleared_mention = true;
        cases.push(("personal mention", mention, on(OTHER_PR_OPENED), false));

        let mut queued = facts(PullRequest, Open, false);
        queued.already_done_or_queued = true;
        cases.push(("already done or queued", queued, on(OTHER_PR_OPENED), false));

        for (name, facts, rules, expected) in cases {
            let decided = should_mark_done(&facts, &rules, Trigger::Sync);
            assert_eq!(decided, expected, "{name}");
        }
    }

    #[test]
    fn should_cover_open_threads_by_whether_a_person_replied() {
        // (name, opened at, draft, replied, Done by `new`, by `open`, by both)
        let cases = [
            ("no reply", Some(AFTER), false, false, true, false, true),
            ("replied", Some(AFTER), false, true, false, true, true),
            (
                "old, no reply",
                Some(BEFORE),
                false,
                false,
                false,
                false,
                true,
            ),
            ("workflow run only", None, false, false, false, false, true),
            (
                "draft, no reply",
                Some(AFTER),
                true,
                false,
                false,
                false,
                false,
            ),
            (
                "draft, replied",
                Some(AFTER),
                true,
                true,
                false,
                false,
                false,
            ),
        ];
        for (name, opened_at, is_draft, has_person_reply, new, open, both) in cases {
            let mut facts = facts(SubjectType::PullRequest, SubjectState::Open, false);
            facts.opened_at = opened_at.map(str::to_string);
            facts.is_draft = is_draft;
            facts.has_person_reply = has_person_reply;
            for (statuses, expected) in [
                (json!(["new"]), new),
                (json!(["open"]), open),
                (json!(["new", "open"]), both),
            ] {
                let rules = rules([json!([
                    {"field": "author", "op": "any", "values": [{"group": "people"}]},
                    {"field": "type", "op": "any", "values": ["pull-request"]},
                    {"field": "status", "op": "any", "values": statuses},
                ])]);
                let decided = should_mark_done(&facts, &rules, Trigger::Sync);
                assert_eq!(decided, expected, "{name}, {statuses}");
            }
        }
    }

    #[test]
    fn should_not_mark_opened_threads_done_for_a_user_action() {
        let opened = facts(SubjectType::PullRequest, SubjectState::Open, false);
        assert!(should_mark_done(
            &opened,
            &on(OTHER_PR_OPENED),
            Trigger::Sync
        ));
        assert!(!should_mark_done(
            &opened,
            &on(OTHER_PR_OPENED),
            Trigger::UserAction
        ));
    }

    #[test]
    fn should_report_empty_only_when_no_rule_is_on() {
        assert!(simple_rules(&[], &[]).is_empty());
        assert!(simple_rules(&[], &[("dependabot", &[])]).is_empty());
        assert!(!simple_rules(&[YOUR_PR_MERGED], &[]).is_empty());
        assert!(!simple_rules(&[], &[("dependabot", &[BOT_PR_OPENED])]).is_empty());
    }

    #[test]
    fn should_block_on_personal_requests_but_not_team_requests_when_applying() {
        let (_dir, conn) = temp_db();
        let now = AFTER.parse::<Timestamp>().unwrap();
        let rules = on(OTHER_PR_OPENED);
        for (id, category, expected) in [
            ("none", None, true),
            ("team", Some("team-review-requested"), true),
            ("review", Some("review-requested"), false),
            ("assign", Some("assign"), false),
        ] {
            conn.execute(
                "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                    repo_html_url, subject_type, subject_title, reason, unread_remote,
                    updated_at, activity_at, subject_state, opened_at)
                 VALUES (?1, 'o/r', 'o', 'r', 0, 'https://g/o/r', 'PullRequest', 'T',
                    'review_requested', 0, ?2, ?2, 'open', ?2)",
                params![id, AFTER],
            )
            .unwrap();
            if let Some(category) = category {
                conn.execute(
                    "INSERT INTO attention_event (thread_id, event_id, category, created_at)
                     VALUES (?1, 'e1', ?2, ?3)",
                    params![id, category, AFTER],
                )
                .unwrap();
            }
            let queued = apply(&conn, id, &rules, Trigger::Sync, now).unwrap();
            assert_eq!(queued, expected, "{id}");
        }
    }

    #[test]
    fn should_match_team_requests_by_any_for_include_and_uncleared_for_exclude() {
        use AttentionCategory::{TeamMention, TeamReviewRequested};
        // (name, stored request and whether it is cleared, matched by include, by exclude)
        let cases = [
            ("none", None, false, true),
            (
                "review request",
                Some((TeamReviewRequested, false)),
                true,
                false,
            ),
            (
                "cleared review request",
                Some((TeamReviewRequested, true)),
                true,
                true,
            ),
            ("another kind", Some((TeamMention, false)), false, true),
        ];
        let rule = |op: &str| {
            conditions(json!([
                {"field": "activity", "op": op, "values": ["team-review-requested"]},
            ]))
        };
        for (name, stored, include, exclude) in cases {
            let (_dir, conn) = temp_db();
            insert_of_pull_request(&conn, "own");
            if let Some((category, cleared)) = stored {
                conn.execute(
                    "INSERT INTO attention_event (thread_id, event_id, category, created_at, cleared)
                     VALUES ('own', 'e1', ?1, ?2, ?3)",
                    params![category.as_str(), AFTER, cleared],
                )
                .unwrap();
            }
            let facts = live_row(&conn, "own").unwrap().unwrap().facts;
            assert_eq!(matches(&rule("any"), &facts), include, "{name}, any");
            assert_eq!(matches(&rule("none"), &facts), exclude, "{name}, none");
        }
    }

    #[test]
    fn should_need_a_full_check_only_when_an_unstored_team_request_could_decide() {
        // (name, operator, stored uncleared request, result)
        let cases = [
            (
                "include, none stored",
                "any",
                false,
                AfterStateCheck::NeedsFullCheck,
            ),
            (
                "exclude, none stored",
                "none",
                false,
                AfterStateCheck::NeedsFullCheck,
            ),
            ("exclude, one stored", "none", true, AfterStateCheck::Kept),
        ];
        for (name, op, stored, expected) in cases {
            let (_dir, conn) = temp_db();
            insert_of_pull_request(&conn, "own");
            conn.execute(
                "UPDATE thread SET subject_state = 'open', is_author = 0",
                [],
            )
            .unwrap();
            if stored {
                conn.execute(
                    "INSERT INTO attention_event (thread_id, event_id, category, created_at)
                     VALUES ('own', 'e1', 'team-review-requested', ?1)",
                    params![AFTER],
                )
                .unwrap();
            }
            let mut all = simple(json!({"group": "people"}), OTHER_PR_OPENED);
            all.push(json!({"field": "activity", "op": op, "values": ["team-review-requested"]}));

            let now = AFTER.parse::<Timestamp>().unwrap();
            let decided = apply_after_state_check(&conn, "own", &rules([json!(all)]), now).unwrap();

            assert_eq!(decided, expected, "{name}");
        }
    }

    #[test]
    fn should_count_a_user_action_as_new_activity() {
        let mut older = facts(SubjectType::PullRequest, SubjectState::Merged, true);
        older.updated_at = BEFORE.to_string();
        let enabled = on(YOUR_PR_MERGED);
        assert!(should_mark_done(&older, &enabled, Trigger::UserAction));
        assert!(!should_mark_done(&older, &enabled, Trigger::Sync));

        older.has_uncleared_mention = true;
        assert!(!should_mark_done(&older, &enabled, Trigger::UserAction));
    }

    /// Stores the user's closed pull request's own notification (`own`) or one of its runs.
    fn insert_of_pull_request(conn: &Connection, id: &str) {
        let is_own = id == "own";
        conn.execute(
            "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, subject_type, subject_title, subject_number, ci_pr_number,
                ci_pr_checked_for, reason, unread_remote, updated_at, activity_at, is_author,
                subject_state)
             VALUES (?1, 'o/r', 'o', 'r', 0, 'https://g/o/r', ?2, 'T', ?3, ?4, ?5, 'author',
                0, ?5, ?5, 1, 'closed')",
            params![
                id,
                if is_own { "PullRequest" } else { "CheckSuite" },
                is_own.then_some(7),
                (!is_own).then_some(7),
                AFTER,
            ],
        )
        .unwrap();
    }

    #[test]
    fn should_queue_every_notification_of_a_row_by_what_the_row_says() {
        const ALL: &[&str] = &["own", "r1", "r2"];
        const RUNS: &[&str] = &["r1", "r2"];
        // With the runs newer than the own notification.
        let mention = "INSERT INTO attention_event (thread_id, event_id, category, created_at)
                       VALUES ('own', 'e1', 'mention', '2026-01-02T00:00:00Z');
                       UPDATE thread SET updated_at = '2026-01-03T00:00:00Z' WHERE id <> 'own'";
        let merged = "UPDATE thread SET subject_state = 'merged'";
        // (name, stored, change, the id given, the rule On, queued)
        type Case<'a> = (
            &'a str,
            &'a [&'a str],
            String,
            &'a str,
            Simple,
            &'a [&'a str],
        );
        let cases: [Case; 10] = [
            (
                "own takes its runs",
                ALL,
                String::new(),
                "own",
                YOUR_PR_CLOSED,
                ALL,
            ),
            ("given a run", ALL, String::new(), "r1", YOUR_PR_CLOSED, ALL),
            (
                "mention on own",
                ALL,
                mention.to_owned(),
                "r1",
                YOUR_PR_CLOSED,
                &[],
            ),
            ("runs only", RUNS, String::new(), "r1", YOUR_PR_CLOSED, RUNS),
            (
                "the newest run is after the switch",
                RUNS,
                format!("UPDATE thread SET updated_at = '{BEFORE}' WHERE id = 'r1'"),
                "r1",
                YOUR_PR_CLOSED,
                RUNS,
            ),
            (
                "the newest run is before the switch",
                RUNS,
                format!("UPDATE thread SET updated_at = '{BEFORE}'"),
                "r1",
                YOUR_PR_CLOSED,
                &[],
            ),
            (
                "a run waiting for its lookup",
                RUNS,
                "UPDATE thread SET ci_pr_checked_for = NULL WHERE id = 'r2'".to_owned(),
                "r1",
                YOUR_PR_CLOSED,
                &["r1"],
            ),
            (
                "an opened switch and runs only",
                RUNS,
                "UPDATE thread SET subject_state = 'open', is_author = 0".to_owned(),
                "r1",
                OTHER_PR_OPENED,
                &[],
            ),
            (
                "only an older run knows the branch is gone",
                RUNS,
                format!("{merged}; UPDATE thread SET head_branch_exists = 0 WHERE id = 'r1'"),
                "r2",
                YOUR_PR_MERGED,
                RUNS,
            ),
            (
                "only a run knows the branch is gone",
                ALL,
                format!("{merged}; UPDATE thread SET head_branch_exists = 0 WHERE id = 'r1'"),
                "own",
                YOUR_PR_MERGED,
                ALL,
            ),
        ];
        for (name, stored, change, given, rule, expected) in cases {
            let (_dir, conn) = temp_db();
            for id in stored {
                insert_of_pull_request(&conn, id);
            }
            conn.execute_batch(&change).unwrap();

            let now = AFTER.parse::<Timestamp>().unwrap();
            let queued = apply(&conn, given, &on(rule), Trigger::Sync, now).unwrap();

            let ids: Vec<String> = conn
                .prepare("SELECT thread_id FROM action_queue WHERE want_done = 1 ORDER BY 1")
                .unwrap()
                .query_map([], |row| row.get(0))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap();
            assert_eq!(ids, expected, "{name}");
            assert_eq!(queued, !expected.is_empty(), "{name}");
        }
    }

    #[test]
    fn should_keep_an_open_pull_request_that_waits_for_workflow_approval() {
        const OPEN: Simple = ("you", "pull-request", "open");
        let rules = simple_rules(&[OPEN, YOUR_PR_MERGED], &[]);
        // (name, stored, whether `r1` is a workflow wait, state, queued, Done at once)
        type Case<'a> = (&'a str, &'a [&'a str], bool, &'a str, &'a [&'a str], bool);
        let cases: [Case; 4] = [
            (
                "no wait",
                &["own", "r1"],
                false,
                "open",
                &["own", "r1"],
                false,
            ),
            ("open with a wait", &["own", "r1"], true, "open", &[], false),
            ("open with a wait alone", &["r1"], true, "open", &[], false),
            (
                "merged with a wait",
                &["own", "r1"],
                true,
                "merged",
                &["own"],
                true,
            ),
        ];
        for (name, stored, wait, state, queued, wait_done) in cases {
            let (_dir, conn) = temp_db();
            for id in stored {
                insert_of_pull_request(&conn, id);
            }
            conn.execute(
                "UPDATE thread SET subject_state = ?1, has_person_reply = 1,
                     head_branch_exists = 0",
                [state],
            )
            .unwrap();
            conn.execute(
                "UPDATE thread SET workflow_wait = ?1 WHERE id = 'r1'",
                [wait],
            )
            .unwrap();

            let now = AFTER.parse::<Timestamp>().unwrap();
            apply(&conn, "r1", &rules, Trigger::Sync, now).unwrap();

            let ids: Vec<String> = conn
                .prepare("SELECT thread_id FROM action_queue WHERE want_done = 1 ORDER BY 1")
                .unwrap()
                .query_map([], |row| row.get(0))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap();
            assert_eq!(ids, queued, "{name}");
            let done: bool = conn
                .query_row("SELECT is_done FROM thread WHERE id = 'r1'", [], |row| {
                    row.get(0)
                })
                .unwrap();
            assert_eq!(done, wait_done, "{name}");
        }
    }

    #[test]
    fn should_leave_a_row_with_a_reminder_in_the_inbox() {
        // (name, stored, the reminder's notification, a Done one, queued without the reminder)
        type Case<'a> = (
            &'a str,
            &'a [&'a str],
            &'a str,
            Option<&'a str>,
            &'a [&'a str],
        );
        let cases: [Case; 4] = [
            ("its own", &["own"], "own", None, &["own"]),
            (
                "on the run that is not judged",
                &["own", "r1"],
                "r1",
                None,
                &["own", "r1"],
            ),
            (
                "on a Done run",
                &["own", "r1", "r2"],
                "r1",
                Some("r1"),
                &["own", "r2"],
            ),
            (
                "on the Done own notification",
                &["own", "r1"],
                "own",
                Some("own"),
                &["r1"],
            ),
        ];
        for (name, stored, reminded, done, without) in cases {
            for trigger in [Trigger::Sync, Trigger::UserAction] {
                for has_reminder in [true, false] {
                    let (_dir, conn) = temp_db();
                    for id in stored {
                        insert_of_pull_request(&conn, id);
                    }
                    if let Some(id) = done {
                        // A failed run stays Live beside a Done notification.
                        conn.execute_batch(
                            "UPDATE thread SET ci_outcome = 'failure'
                             WHERE subject_type = 'CheckSuite'",
                        )
                        .unwrap();
                        threads::mark_done_local(&conn, &[id.to_string()]).unwrap();
                    }
                    let now = AFTER.parse::<Timestamp>().unwrap();
                    if has_reminder {
                        threads::set_reminder(&conn, &[reminded.to_string()], now).unwrap();
                    }
                    let given = if done == Some("own") { "r1" } else { "own" };

                    apply(&conn, given, &on(YOUR_PR_CLOSED), trigger, now).unwrap();

                    let ids: Vec<String> = conn
                        .prepare(
                            "SELECT thread_id FROM action_queue WHERE want_done = 1 ORDER BY 1",
                        )
                        .unwrap()
                        .query_map([], |row| row.get(0))
                        .unwrap()
                        .collect::<rusqlite::Result<_>>()
                        .unwrap();
                    let expected = if has_reminder { &[][..] } else { without };
                    assert_eq!(ids, expected, "{name}, {trigger:?}, {has_reminder}");
                }
            }
        }
    }

    #[test]
    fn should_match_only_the_threads_the_conditions_describe() {
        use SubjectState::{Closed, Merged, Open};
        use SubjectType::{CheckSuite, Discussion, Issue, PullRequest};

        let pr = |state| facts(PullRequest, state, false);
        let by = |login: &str| AutoDoneFacts {
            author_login: Some(login.to_string()),
            ..pr(Open)
        };
        let bot = |login: &str| AutoDoneFacts {
            bot_login: Some(login.to_string()),
            ..by(login)
        };
        let own = |login: &str| AutoDoneFacts {
            is_author: true,
            ..by(login)
        };
        let own_bot = || AutoDoneFacts {
            is_author: true,
            ..bot("renovate")
        };
        let labeled = |labels: &[&str]| AutoDoneFacts {
            labels: Some(labels.iter().map(ToString::to_string).collect()),
            ..pr(Open)
        };
        let unlabeled = || AutoDoneFacts {
            labels: None,
            ..pr(Open)
        };
        let in_repo = || AutoDoneFacts {
            repo_full_name: "Acme/Widgets".to_string(),
            repo_owner: "Acme".to_string(),
            ..pr(Open)
        };
        let draft = |state| AutoDoneFacts {
            is_draft: true,
            ..pr(state)
        };
        let draft_issue = || AutoDoneFacts {
            is_draft: true,
            ..facts(Issue, Open, false)
        };
        let replied = || AutoDoneFacts {
            has_person_reply: true,
            ..pr(Open)
        };
        let not_opened = || AutoDoneFacts {
            opened_at: None,
            ..pr(Open)
        };
        let no_state = || AutoDoneFacts {
            subject_state: None,
            ..pr(Open)
        };

        let author =
            |op: &str, value: Value| json!({"field": "author", "op": op, "values": [value]});
        let label = |op: &str| json!({"field": "label", "op": op, "values": ["bug", "wontfix"]});
        let repo =
            |op: &str, value: Value| json!({"field": "repository", "op": op, "values": [value]});
        let kind = |value: &str| json!({"field": "type", "op": "any", "values": [value]});
        let status = |value: &str| json!({"field": "status", "op": "any", "values": [value]});
        let person = || json!({"person": "octocat"});
        let named_bot = || json!({"bot": "renovate"});
        let widgets = || json!({"repo": "acme/widgets"});
        let acme = || json!({"owner": "acme"});

        let cases: Vec<(&str, Value, AutoDoneFacts, bool)> = vec![
            ("person", author("any", person()), by("OctoCat"), true),
            (
                "another person",
                author("any", person()),
                by("hubot"),
                false,
            ),
            ("person, no login", author("any", person()), pr(Open), false),
            (
                "person, user's own",
                author("any", person()),
                own("octocat"),
                false,
            ),
            (
                "person, a bot of that name",
                author("any", person()),
                bot("octocat"),
                false,
            ),
            (
                "people, no login",
                author("any", json!({"group": "people"})),
                pr(Open),
                true,
            ),
            (
                "people, user's own",
                author("any", json!({"group": "people"})),
                own("o"),
                false,
            ),
            (
                "bots, user's own",
                author("any", json!({"group": "bots"})),
                own_bot(),
                false,
            ),
            (
                "named bot",
                author("any", named_bot()),
                bot("renovate"),
                true,
            ),
            (
                "another bot",
                author("any", named_bot()),
                bot("dependabot"),
                false,
            ),
            (
                "named bot, a person",
                author("any", named_bot()),
                by("renovate"),
                false,
            ),
            (
                "named bot, user's own",
                author("any", named_bot()),
                own_bot(),
                false,
            ),
            (
                "except person, that one",
                author("none", person()),
                by("OctoCat"),
                false,
            ),
            (
                "except person, another",
                author("none", person()),
                by("hubot"),
                true,
            ),
            (
                "except person, user's own",
                author("none", person()),
                own("octocat"),
                true,
            ),
            (
                "except bot, that one",
                author("none", named_bot()),
                bot("renovate"),
                false,
            ),
            (
                "except bot, a person",
                author("none", named_bot()),
                by("renovate"),
                true,
            ),
            (
                "except bot, user's own",
                author("none", named_bot()),
                own_bot(),
                true,
            ),
            (
                "label any, one listed",
                label("any"),
                labeled(&["docs", "Bug"]),
                true,
            ),
            (
                "label any, none listed",
                label("any"),
                labeled(&["docs"]),
                false,
            ),
            ("label any, no labels", label("any"), labeled(&[]), false),
            ("label any, unknown", label("any"), unlabeled(), false),
            (
                "label none, one listed",
                label("none"),
                labeled(&["docs", "WontFix"]),
                false,
            ),
            (
                "label none, none listed",
                label("none"),
                labeled(&["docs"]),
                true,
            ),
            ("label none, no labels", label("none"), labeled(&[]), true),
            ("label none, unknown", label("none"), unlabeled(), false),
            (
                "repo any, that one",
                repo("any", widgets()),
                in_repo(),
                true,
            ),
            ("repo any, another", repo("any", widgets()), pr(Open), false),
            (
                "repo none, that one",
                repo("none", widgets()),
                in_repo(),
                false,
            ),
            (
                "repo none, another",
                repo("none", widgets()),
                pr(Open),
                true,
            ),
            ("owner any, that one", repo("any", acme()), in_repo(), true),
            ("owner any, another", repo("any", acme()), pr(Open), false),
            (
                "owner none, that one",
                repo("none", acme()),
                in_repo(),
                false,
            ),
            ("owner none, another", repo("none", acme()), pr(Open), true),
            ("type issue", kind("issue"), facts(Issue, Open, false), true),
            ("type issue, a PR", kind("issue"), pr(Open), false),
            ("type PR", kind("pull-request"), pr(Open), true),
            (
                "type PR, an issue",
                kind("pull-request"),
                facts(Issue, Open, false),
                false,
            ),
            ("open, replied to", status("open"), replied(), true),
            ("open, no reply", status("open"), pr(Open), false),
            ("open, a draft", status("open"), draft(Open), false),
            ("open, closed", status("open"), pr(Closed), false),
            ("draft", status("draft"), draft(Open), true),
            ("draft, ready", status("draft"), pr(Open), false),
            ("draft, closed", status("draft"), pr(Closed), false),
            ("draft, an issue", status("draft"), draft_issue(), true),
            ("merged, closed", status("merged"), pr(Closed), false),
            ("closed, merged", status("closed"), pr(Merged), false),
            ("new", status("new"), pr(Open), true),
            ("new, a draft", status("new"), draft(Open), false),
            ("new, replied to", status("new"), replied(), false),
            ("new, opening unknown", status("new"), not_opened(), false),
            ("new, closed", status("new"), pr(Closed), false),
            ("no status, no state", label("none"), no_state(), false),
            (
                "no type, discussion",
                label("none"),
                facts(Discussion, Open, false),
                false,
            ),
            (
                "no type, unresolved run",
                label("none"),
                facts(CheckSuite, Open, false),
                false,
            ),
        ];
        for (name, condition, facts, expected) in cases {
            assert_eq!(
                matches(&conditions(json!([condition])), &facts),
                expected,
                "{name}"
            );
        }

        let both = conditions(json!([label("any"), kind("issue")]));
        assert!(
            !matches(&both, &labeled(&["bug"])),
            "every condition must hold"
        );

        let docs = |op: &str| json!({"field": "label", "op": op, "values": ["docs"]});
        let either_author = json!({"field": "author", "op": "any",
                                   "values": [{"group": "people"}, {"bot": "renovate"}]});
        let either_place = json!({"field": "repository", "op": "any",
                                  "values": [{"repo": "x/y"}, {"owner": "acme"}]});
        let combined: Vec<(&str, Value, AutoDoneFacts, bool)> = vec![
            (
                "two labels, both there",
                json!([label("any"), docs("any")]),
                labeled(&["bug", "docs"]),
                true,
            ),
            (
                "two labels, one there",
                json!([label("any"), docs("any")]),
                labeled(&["bug"]),
                false,
            ),
            (
                "a label without another, only the first there",
                json!([label("any"), docs("none")]),
                labeled(&["bug"]),
                true,
            ),
            (
                "a label without another, both there",
                json!([label("any"), docs("none")]),
                labeled(&["bug", "docs"]),
                false,
            ),
            (
                "people or a bot, a person",
                json!([either_author]),
                by("hubot"),
                true,
            ),
            (
                "people or a bot, that bot",
                json!([either_author]),
                bot("renovate"),
                true,
            ),
            (
                "people or a bot, another bot",
                json!([either_author]),
                bot("dependabot"),
                false,
            ),
            (
                "a repo or an owner, the owner",
                json!([either_place]),
                in_repo(),
                true,
            ),
            (
                "a repo or an owner, neither",
                json!([either_place]),
                pr(Open),
                false,
            ),
        ];
        for (name, all, facts, expected) in combined {
            assert_eq!(matches(&conditions(all), &facts), expected, "{name}");
        }
    }

    #[test]
    fn should_hold_a_matching_thread_back_for_its_exceptions_and_time() {
        use SubjectState::{Closed, Merged, Open};

        // A rule for anyone's pull requests, with these statuses when any are given.
        let rule = |statuses: &[&str]| {
            let mut all = vec![
                json!({"field": "author", "op": "any",
                       "values": [{"group": "you"}, {"group": "people"}]}),
                json!({"field": "type", "op": "any", "values": ["pull-request"]}),
            ];
            if !statuses.is_empty() {
                all.push(json!({"field": "status", "op": "any", "values": statuses}));
            }
            rules([json!(all)])
        };
        let pr = |state| facts(SubjectType::PullRequest, state, false);
        let old_opening = |updated_at: &str| AutoDoneFacts {
            opened_at: Some(BEFORE.to_string()),
            updated_at: updated_at.to_string(),
            ..pr(Open)
        };
        let requested = |state| AutoDoneFacts {
            has_uncleared_personal_request: true,
            ..pr(state)
        };
        let own_with_branch = AutoDoneFacts {
            head_branch_exists: Some(true),
            ..facts(SubjectType::PullRequest, Merged, true)
        };
        let stale = AutoDoneFacts {
            updated_at: BEFORE.to_string(),
            ..pr(Closed)
        };

        use Trigger::{Sync, UserAction};
        let cases: [(&str, &[&str], AutoDoneFacts, Trigger, bool); 12] = [
            (
                "open with a request",
                &["open"],
                requested(Open),
                Sync,
                false,
            ),
            ("request, no status", &[], requested(Open), Sync, false),
            (
                "closed with a request",
                &["closed"],
                requested(Closed),
                Sync,
                true,
            ),
            (
                "own branch there, no status",
                &[],
                own_with_branch,
                Sync,
                false,
            ),
            (
                "no status, new activity",
                &[],
                old_opening(AFTER),
                Sync,
                true,
            ),
            ("no status, no new activity", &[], stale, Sync, false),
            (
                "old opening, new only",
                &["new"],
                old_opening(AFTER),
                Sync,
                false,
            ),
            (
                "old opening, new or open",
                &["new", "open"],
                old_opening(AFTER),
                Sync,
                true,
            ),
            (
                "old opening, new or draft",
                &["new", "draft"],
                old_opening(AFTER),
                Sync,
                false,
            ),
            (
                "old activity, new or open",
                &["new", "open"],
                old_opening(BEFORE),
                Sync,
                false,
            ),
            ("user action, open", &["open"], pr(Open), UserAction, false),
            (
                "user action, open, no status",
                &[],
                pr(Open),
                UserAction,
                false,
            ),
        ];
        for (name, statuses, facts, trigger, expected) in cases {
            let decided = should_mark_done(&facts, &rule(statuses), trigger);
            assert_eq!(decided, expected, "{name}");
        }
    }

    #[test]
    fn should_judge_a_stored_thread_by_its_labels_repository_and_author() {
        let author = json!({"field": "author", "op": "any", "values": [{"person": "octocat"}]});
        let label = json!({"field": "label", "op": "any", "values": ["bug"]});
        let kind = json!({"field": "type", "op": "any", "values": ["issue"]});
        let repo = |value: Value| json!({"field": "repository", "op": "any", "values": [value]});
        let cases = [
            (
                "all match",
                json!([author, kind, label, repo(json!({"repo": "acme/widgets"}))]),
                true,
                true,
            ),
            (
                "owner matches",
                json!([author, kind, repo(json!({"owner": "acme"}))]),
                true,
                true,
            ),
            ("rule Off", json!([author, kind, label]), false, false),
        ];
        for (name, all, enabled, expected) in cases {
            let (_dir, conn) = temp_db();
            conn.execute(
                "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                    repo_html_url, subject_type, subject_title, reason, unread_remote,
                    updated_at, activity_at, subject_state, author_login, labels)
                 VALUES ('t', 'Acme/Widgets', 'Acme', 'Widgets', 0, 'https://g/a/w', 'Issue', 'T',
                    'subscribed', 0, ?1, ?1, 'open', 'OctoCat', '[\"Bug\"]')",
                params![AFTER],
            )
            .unwrap();
            let filter = CanonicalAutoDoneFilter::new(conditions(all)).unwrap();
            auto_done_filters::add(&conn, &filter, ENABLED_AT.parse().unwrap()).unwrap();
            let id = auto_done_filters::list(&conn).unwrap()[0].id;
            let now = AFTER.parse::<Timestamp>().unwrap();
            auto_done_filters::set_enabled(&conn, id, enabled, now).unwrap();

            let rules = AutoDoneRules::load(&conn).unwrap();
            let queued = apply(&conn, "t", &rules, Trigger::Sync, now).unwrap();

            assert_eq!(queued, expected, "{name}");
        }
    }
}
