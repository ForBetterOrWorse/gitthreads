use std::collections::HashMap;

use jiff::Timestamp;
use rusqlite::types::Type;
use rusqlite::{Connection, params};

use crate::alerts::is_strictly_newer;
use crate::db::action_queue::{self, Origin, Wanted};
use crate::db::{auto_done_bots, auto_done_rules, threads};
use crate::dto::{AttentionCategory, AutoDoneRule, SubjectState, SubjectType};

/// What the sync knows about one thread when deciding whether to mark it Done.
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
    pub already_done_or_queued: bool,
}

/// The On switches: the group switches and each listed bot's own switches.
#[derive(Default)]
pub struct AutoDoneSwitches {
    groups: HashMap<AutoDoneRule, String>,
    bots: HashMap<String, HashMap<AutoDoneRule, String>>,
}

impl AutoDoneSwitches {
    pub fn load(conn: &Connection) -> rusqlite::Result<Self> {
        let groups = auto_done_rules::list(conn)?
            .into_iter()
            .map(|row| (row.rule, row.enabled_at))
            .collect();
        let bots = auto_done_bots::list(conn)?
            .into_iter()
            .map(|bot| (bot.login, bot.rules.into_iter().collect()))
            .collect();
        Ok(Self { groups, bots })
    }

    /// True when no switch is On, so no thread can be marked Done.
    pub fn is_empty(&self) -> bool {
        self.groups.is_empty() && self.bots.values().all(HashMap::is_empty)
    }

    /// When `rule` was turned On for a thread. A bot-group rule reads the thread's own bot's
    /// switches when that bot is listed, and the Bots group otherwise.
    fn enabled_at(&self, rule: AutoDoneRule, bot_login: Option<&str>) -> Option<&str> {
        let switches = match bot_login.and_then(|login| self.bots.get(login)) {
            Some(own) if rule.is_bot_rule() => own,
            _ => &self.groups,
        };
        switches.get(&rule).map(String::as_str)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Outcome {
    PrOpened,
    PrMerged,
    PrClosed,
    IssueOpened,
    IssueClosed,
}

impl Outcome {
    fn of(subject_type: SubjectType, subject_state: Option<SubjectState>) -> Option<Self> {
        match (subject_type, subject_state?) {
            (SubjectType::PullRequest, SubjectState::Open) => Some(Self::PrOpened),
            (SubjectType::PullRequest, SubjectState::Merged) => Some(Self::PrMerged),
            (SubjectType::PullRequest, SubjectState::Closed) => Some(Self::PrClosed),
            (SubjectType::Issue, SubjectState::Open) => Some(Self::IssueOpened),
            (SubjectType::Issue, SubjectState::Closed) => Some(Self::IssueClosed),
            _ => None,
        }
    }

    fn is_opened(self) -> bool {
        matches!(self, Self::PrOpened | Self::IssueOpened)
    }
}

/// The switch that covers a thread's group and outcome. Yours has no opened switches. For a bot
/// thread this is the Bots switch, which a listed bot's own switch of the same name stands in for.
fn rule_for(facts: &AutoDoneFacts, outcome: Outcome) -> Option<AutoDoneRule> {
    use AutoDoneRule::*;
    use Outcome::*;
    if facts.is_author {
        return match outcome {
            PrMerged => Some(YourPrMerged),
            PrClosed => Some(YourPrClosed),
            IssueClosed => Some(YourIssueClosed),
            PrOpened | IssueOpened => None,
        };
    }
    let rules = if facts.bot_login.is_some() {
        [
            BotPrOpened,
            BotPrMerged,
            BotPrClosed,
            BotIssueOpened,
            BotIssueClosed,
        ]
    } else {
        [
            OtherPrOpened,
            OtherPrMerged,
            OtherPrClosed,
            OtherIssueOpened,
            OtherIssueClosed,
        ]
    };
    let [pr_opened, pr_merged, pr_closed, issue_opened, issue_closed] = rules;
    Some(match outcome {
        PrOpened => pr_opened,
        PrMerged => pr_merged,
        PrClosed => pr_closed,
        IssueOpened => issue_opened,
        IssueClosed => issue_closed,
    })
}

/// What prompted an auto-done decision.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Trigger {
    /// A sync or periodic check. New activity means the thread's `updated_at` moved past the
    /// switch's turn-on time.
    Sync,
    /// The user's own action in the app, such as deleting the head branch. GitHub does not
    /// update the thread for it, so the action itself counts as new activity. It applies to
    /// merged and closed threads only.
    UserAction,
}

/// Whether a thread should be marked Done now.
pub fn should_mark_done(
    facts: &AutoDoneFacts,
    switches: &AutoDoneSwitches,
    trigger: Trigger,
) -> bool {
    let Some(outcome) = Outcome::of(facts.subject_type, facts.subject_state) else {
        return false;
    };
    let Some(rule) = rule_for(facts, outcome) else {
        return false;
    };
    let Some(enabled_at) = switches.enabled_at(rule, facts.bot_login.as_deref()) else {
        return false;
    };
    if facts.has_uncleared_mention || facts.already_done_or_queued {
        return false;
    }
    if outcome.is_opened() {
        // Only threads opened after the switch was turned on, so turning it on never hides
        // existing ones. A thread a person has engaged with or asked something of stays.
        return trigger == Trigger::Sync
            && facts
                .opened_at
                .as_deref()
                .is_some_and(|opened_at| is_strictly_newer(opened_at, enabled_at))
            && !facts.has_person_reply
            && !facts.has_uncleared_personal_request;
    }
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
    trigger == Trigger::UserAction || is_strictly_newer(&facts.updated_at, enabled_at)
}

/// Queues every Live notification of the row `thread_id` belongs to as Done when `should_mark_done`
/// says so for the row. The pull request's own notification is judged while it is Live, so its
/// mention keeps the whole row. Without it, the newest Live notification of a workflow run is judged
/// as the pull request. Returns whether it queued any.
pub fn apply(
    conn: &Connection,
    thread_id: &str,
    switches: &AutoDoneSwitches,
    trigger: Trigger,
    now: Timestamp,
) -> rusqlite::Result<bool> {
    // Newest first.
    let mut live = Vec::new();
    for id in threads::live_row_ids(conn, thread_id)? {
        let facts = load_facts(conn, &id)?;
        live.push((id, facts));
    }
    if live.is_empty() {
        return Ok(false);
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
    let facts = &mut live[judged].1;
    facts.head_branch_exists = head_branch_exists;
    // A run has no opening time, so no opened switch matches it.
    if facts.subject_type == SubjectType::CheckSuite {
        facts.subject_type = SubjectType::PullRequest;
    }
    if !should_mark_done(facts, switches, trigger) {
        return Ok(false);
    }
    // One that is queued already keeps its retry state.
    for (id, _) in live
        .iter()
        .filter(|(_, facts)| !facts.already_done_or_queued)
    {
        action_queue::set_wanted(conn, id, Wanted::Done, Origin::AutoDone, now)?;
    }
    Ok(true)
}

fn load_facts(conn: &Connection, thread_id: &str) -> rusqlite::Result<AutoDoneFacts> {
    conn.query_row(
        "SELECT t.subject_type, t.subject_state, t.is_draft, t.is_author, t.bot_login,
                    t.head_branch_exists, t.updated_at, t.opened_at, t.has_person_reply,
                    EXISTS (SELECT 1 FROM attention_event e
                            WHERE e.thread_id = t.id AND e.category = ?2 AND NOT e.cleared),
                    EXISTS (SELECT 1 FROM attention_event e
                            WHERE e.thread_id = t.id AND e.category IN (?3, ?4)
                              AND NOT e.cleared),
                    t.is_done OR EXISTS (SELECT 1 FROM action_queue q
                                         WHERE q.thread_id = t.id AND q.want_done = 1)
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
                already_done_or_queued: row.get(11)?,
            })
        },
    )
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
            bot_login: None,
            head_branch_exists: Some(false),
            updated_at: AFTER.to_string(),
            opened_at: Some(AFTER.to_string()),
            has_person_reply: false,
            has_uncleared_mention: false,
            has_uncleared_personal_request: false,
            already_done_or_queued: false,
        }
    }

    fn switches(groups: &[AutoDoneRule], bots: &[(&str, &[AutoDoneRule])]) -> AutoDoneSwitches {
        let on = |rules: &[AutoDoneRule]| {
            rules
                .iter()
                .map(|rule| (*rule, ENABLED_AT.to_string()))
                .collect::<HashMap<_, _>>()
        };
        AutoDoneSwitches {
            groups: on(groups),
            bots: bots
                .iter()
                .map(|(login, rules)| (login.to_string(), on(rules)))
                .collect(),
        }
    }

    fn on(rule: AutoDoneRule) -> AutoDoneSwitches {
        switches(&[rule], &[])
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
            bot.bot_login = Some("dependabot".to_string());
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
    fn should_mark_opened_threads_done_only_when_every_condition_holds() {
        use SubjectState::{Closed, Open};
        use SubjectType::{Issue, PullRequest};

        let bot_facts = |subject_type, subject_state| {
            let mut bot = facts(subject_type, subject_state, false);
            bot.bot_login = Some("dependabot".to_string());
            bot
        };
        let all_opened = [OtherPrOpened, OtherIssueOpened, BotPrOpened, BotIssueOpened];
        let mut cases: Vec<(&str, AutoDoneFacts, AutoDoneSwitches, bool)> = vec![
            (
                "other PR opened",
                facts(PullRequest, Open, false),
                on(OtherPrOpened),
                true,
            ),
            (
                "other issue opened",
                facts(Issue, Open, false),
                on(OtherIssueOpened),
                true,
            ),
            (
                "bot PR opened",
                bot_facts(PullRequest, Open),
                on(BotPrOpened),
                true,
            ),
            (
                "bot issue opened",
                bot_facts(Issue, Open),
                on(BotIssueOpened),
                true,
            ),
            (
                "your PR opened has no switch",
                facts(PullRequest, Open, true),
                switches(&all_opened, &[]),
                false,
            ),
            (
                "your issue opened has no switch",
                facts(Issue, Open, true),
                switches(&all_opened, &[]),
                false,
            ),
            (
                "other PR opened, only issue switch on",
                facts(PullRequest, Open, false),
                on(OtherIssueOpened),
                false,
            ),
            (
                "bot PR opened, only Other switch on",
                bot_facts(PullRequest, Open),
                on(OtherPrOpened),
                false,
            ),
            (
                "listed bot Off while Bots On",
                bot_facts(PullRequest, Open),
                switches(&[BotPrOpened], &[("dependabot", &[])]),
                false,
            ),
            (
                "listed bot On while Bots Off",
                bot_facts(PullRequest, Open),
                switches(&[], &[("dependabot", &[BotPrOpened])]),
                true,
            ),
            (
                "listed bot's other switch does not cover this outcome",
                bot_facts(PullRequest, Open),
                switches(&[BotPrOpened], &[("dependabot", &[BotIssueOpened])]),
                false,
            ),
            (
                "unlisted bot follows Bots",
                bot_facts(PullRequest, Open),
                switches(&[BotPrOpened], &[("renovate", &[])]),
                true,
            ),
            (
                "listed bot replaces Bots for closed too",
                bot_facts(PullRequest, Closed),
                switches(&[BotPrClosed], &[("dependabot", &[])]),
                false,
            ),
            (
                "listed bot closed switch On while Bots Off",
                bot_facts(PullRequest, Closed),
                switches(&[], &[("dependabot", &[BotPrClosed])]),
                true,
            ),
        ];

        let mut draft = facts(PullRequest, Open, false);
        draft.is_draft = true;
        cases.push(("draft PR opened", draft, on(OtherPrOpened), true));

        let mut before = facts(PullRequest, Open, false);
        before.opened_at = Some(BEFORE.to_string());
        cases.push((
            "opened before switch turned on",
            before,
            on(OtherPrOpened),
            false,
        ));

        let mut unknown = facts(PullRequest, Open, false);
        unknown.opened_at = None;
        cases.push(("opening time unknown", unknown, on(OtherPrOpened), false));

        let mut replied = facts(PullRequest, Open, false);
        replied.has_person_reply = true;
        cases.push(("person replied", replied, on(OtherPrOpened), false));

        let mut requested = facts(PullRequest, Open, false);
        requested.has_uncleared_personal_request = true;
        cases.push((
            "personal review request",
            requested,
            on(OtherPrOpened),
            false,
        ));

        let mut mention = facts(PullRequest, Open, false);
        mention.has_uncleared_mention = true;
        cases.push(("personal mention", mention, on(OtherPrOpened), false));

        let mut queued = facts(PullRequest, Open, false);
        queued.already_done_or_queued = true;
        cases.push(("already done or queued", queued, on(OtherPrOpened), false));

        for (name, facts, switches, expected) in cases {
            let decided = should_mark_done(&facts, &switches, Trigger::Sync);
            assert_eq!(decided, expected, "{name}");
        }
    }

    #[test]
    fn should_not_mark_opened_threads_done_for_a_user_action() {
        let opened = facts(SubjectType::PullRequest, SubjectState::Open, false);
        assert!(should_mark_done(&opened, &on(OtherPrOpened), Trigger::Sync));
        assert!(!should_mark_done(
            &opened,
            &on(OtherPrOpened),
            Trigger::UserAction
        ));
    }

    #[test]
    fn should_report_empty_only_when_no_switch_is_on() {
        assert!(switches(&[], &[]).is_empty());
        assert!(switches(&[], &[("dependabot", &[])]).is_empty());
        assert!(!switches(&[YourPrMerged], &[]).is_empty());
        assert!(!switches(&[], &[("dependabot", &[BotPrOpened])]).is_empty());
    }

    #[test]
    fn should_block_on_personal_requests_but_not_team_requests_when_applying() {
        use crate::db::test_support::temp_db;

        let (_dir, conn) = temp_db();
        let now = AFTER.parse::<Timestamp>().unwrap();
        let switches = on(OtherPrOpened);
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
            let queued = apply(&conn, id, &switches, Trigger::Sync, now).unwrap();
            assert_eq!(queued, expected, "{id}");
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

    #[test]
    fn should_queue_every_notification_of_a_row_by_what_the_row_says() {
        use crate::db::test_support::temp_db;

        /// The pull request's own notification (`own`) or one of its runs.
        fn insert(conn: &Connection, id: &str) {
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

        const ALL: &[&str] = &["own", "r1", "r2"];
        const RUNS: &[&str] = &["r1", "r2"];
        // With the runs newer than the own notification.
        let mention = "INSERT INTO attention_event (thread_id, event_id, category, created_at)
                       VALUES ('own', 'e1', 'mention', '2026-01-02T00:00:00Z');
                       UPDATE thread SET updated_at = '2026-01-03T00:00:00Z' WHERE id <> 'own'";
        let merged = "UPDATE thread SET subject_state = 'merged'";
        // (name, stored, change, the id given, the switch On, queued)
        type Case<'a> = (
            &'a str,
            &'a [&'a str],
            String,
            &'a str,
            AutoDoneRule,
            &'a [&'a str],
        );
        let cases: [Case; 10] = [
            (
                "own takes its runs",
                ALL,
                String::new(),
                "own",
                YourPrClosed,
                ALL,
            ),
            ("given a run", ALL, String::new(), "r1", YourPrClosed, ALL),
            (
                "mention on own",
                ALL,
                mention.to_owned(),
                "r1",
                YourPrClosed,
                &[],
            ),
            ("runs only", RUNS, String::new(), "r1", YourPrClosed, RUNS),
            (
                "the newest run is after the switch",
                RUNS,
                format!("UPDATE thread SET updated_at = '{BEFORE}' WHERE id = 'r1'"),
                "r1",
                YourPrClosed,
                RUNS,
            ),
            (
                "the newest run is before the switch",
                RUNS,
                format!("UPDATE thread SET updated_at = '{BEFORE}'"),
                "r1",
                YourPrClosed,
                &[],
            ),
            (
                "a run waiting for its lookup",
                RUNS,
                "UPDATE thread SET ci_pr_checked_for = NULL WHERE id = 'r2'".to_owned(),
                "r1",
                YourPrClosed,
                &["r1"],
            ),
            (
                "an opened switch and runs only",
                RUNS,
                "UPDATE thread SET subject_state = 'open', is_author = 0".to_owned(),
                "r1",
                OtherPrOpened,
                &[],
            ),
            (
                "only an older run knows the branch is gone",
                RUNS,
                format!("{merged}; UPDATE thread SET head_branch_exists = 0 WHERE id = 'r1'"),
                "r2",
                YourPrMerged,
                RUNS,
            ),
            (
                "only a run knows the branch is gone",
                ALL,
                format!("{merged}; UPDATE thread SET head_branch_exists = 0 WHERE id = 'r1'"),
                "own",
                YourPrMerged,
                ALL,
            ),
        ];
        for (name, stored, change, given, rule, expected) in cases {
            let (_dir, conn) = temp_db();
            for id in stored {
                insert(&conn, id);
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
}
