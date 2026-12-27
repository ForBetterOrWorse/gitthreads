use jiff::Timestamp;
use regex::Regex;

use crate::dto::{AttentionCategory, CloseReason, SubjectState, SubjectType, UpdateKind};
use crate::github::graphql::{BotAuthor, ThreadAuthor};
use crate::links::event_fragment;

pub fn is_checkable(subject_type: SubjectType) -> bool {
    matches!(
        subject_type,
        SubjectType::Issue | SubjectType::PullRequest | SubjectType::Discussion
    )
}

pub struct Mentions {
    login: String,
    me: Option<Regex>,
    teams: Option<Regex>,
    /// The team handles as GitHub lists them (`org/slug`).
    team_handles: Vec<String>,
}

impl Mentions {
    pub fn new(login: &str, team_handles: &[String]) -> Self {
        let me = (!login.is_empty()).then(|| handle_regex(&regex::escape(login)));
        let teams = (!team_handles.is_empty()).then(|| {
            let alternatives: Vec<String> = team_handles
                .iter()
                .map(|handle| regex::escape(handle))
                .collect();
            handle_regex(&format!("(?:{})", alternatives.join("|")))
        });
        Self {
            login: login.to_owned(),
            me,
            teams,
            team_handles: team_handles.to_vec(),
        }
    }

    fn mentions_me(&self, body: &str) -> bool {
        self.me.as_ref().is_some_and(|re| re.is_match(body))
    }

    fn mentions_team(&self, body: &str) -> bool {
        self.teams.as_ref().is_some_and(|re| re.is_match(body))
    }

    fn is_my_team(&self, handle: &str) -> bool {
        self.my_team(handle).is_some()
    }

    /// The listed handle that `handle` names, ignoring case.
    fn my_team(&self, handle: &str) -> Option<&String> {
        self.team_handles
            .iter()
            .find(|listed| listed.eq_ignore_ascii_case(handle))
    }

    /// The user's teams a comment body mentions, as listed and in order of first mention.
    fn teams_in(&self, body: &str) -> Vec<String> {
        let Some(re) = &self.teams else {
            return Vec::new();
        };
        let mut teams: Vec<String> = Vec::new();
        for captures in re.captures_iter(body) {
            let team = self
                .my_team(&captures[1])
                .expect("the team pattern matches only listed handles");
            if !teams.contains(team) {
                teams.push(team.clone());
            }
        }
        teams
    }

    pub(crate) fn is_me(&self, login: Option<&str>) -> bool {
        !self.login.is_empty() && login.is_some_and(|login| login.eq_ignore_ascii_case(&self.login))
    }
}

fn handle_regex(escaped_handle: &str) -> Regex {
    Regex::new(&format!("(?i)@({escaped_handle})(?:$|[^A-Za-z0-9_-])"))
        .expect("escaped handles always form a valid pattern")
}

/// Something that happened in an issue, pull request, or discussion, as the activity check read it.
/// `id` is the GitHub node id, or `post` for the opening post, which counts as a `Comment` created
/// with the subject. `actor` is the login of who did it, `None` for a deleted account.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ActivityEvent {
    /// `url` is the GitHub URL of the comment, or `None` for the opening post and when GitHub sent none.
    Comment {
        id: String,
        actor: Option<String>,
        body: String,
        created_at: String,
        url: Option<String>,
        /// Whether a bot wrote it.
        by_bot: bool,
        /// Whether it is an inline comment of a review that is an event of its own. A reply sent on its
        /// own is not: GitHub shows no review for it.
        in_review: bool,
    },
    /// A pull request review. Its `body` is empty when the reviewer wrote none, and its `url` anchors a
    /// link at the review. Its inline comments follow as `Comment` events.
    Review {
        id: String,
        actor: Option<String>,
        url: Option<String>,
        created_at: String,
        by_bot: bool,
        state: ReviewState,
        body: String,
    },
    /// The subject was merged, closed, or reopened.
    StateChanged {
        id: String,
        actor: Option<String>,
        created_at: String,
        to: StateChange,
    },
    /// `user_login` is set when a user was requested and `team` (as `org/slug`) when a team was; both
    /// are `None` for a bot or other reviewer.
    ReviewRequested {
        id: String,
        actor: Option<String>,
        user_login: Option<String>,
        team: Option<String>,
        created_at: String,
    },
    /// `user_login` is `None` when the assignee is not a user.
    Assigned {
        id: String,
        actor: Option<String>,
        user_login: Option<String>,
        created_at: String,
    },
}

/// The state a pull request review was submitted in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReviewState {
    Commented,
    Approved,
    ChangesRequested,
    Dismissed,
    /// The viewer's own review, not submitted yet.
    Pending,
}

/// What a state event changed the subject to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StateChange {
    Merged,
    Closed,
    Reopened,
}

impl ActivityEvent {
    pub fn id(&self) -> &str {
        match self {
            ActivityEvent::Comment { id, .. }
            | ActivityEvent::Review { id, .. }
            | ActivityEvent::ReviewRequested { id, .. }
            | ActivityEvent::Assigned { id, .. }
            | ActivityEvent::StateChanged { id, .. } => id,
        }
    }

    pub fn created_at(&self) -> &str {
        match self {
            ActivityEvent::Comment { created_at, .. }
            | ActivityEvent::Review { created_at, .. }
            | ActivityEvent::ReviewRequested { created_at, .. }
            | ActivityEvent::Assigned { created_at, .. }
            | ActivityEvent::StateChanged { created_at, .. } => created_at,
        }
    }

    fn actor(&self) -> Option<&str> {
        match self {
            ActivityEvent::Comment { actor, .. }
            | ActivityEvent::Review { actor, .. }
            | ActivityEvent::ReviewRequested { actor, .. }
            | ActivityEvent::Assigned { actor, .. }
            | ActivityEvent::StateChanged { actor, .. } => actor.as_deref(),
        }
    }

    /// The GitHub URL of a comment or review, when it has one.
    pub fn url(&self) -> Option<&str> {
        match self {
            ActivityEvent::Comment { url, .. } | ActivityEvent::Review { url, .. } => {
                url.as_deref()
            }
            ActivityEvent::ReviewRequested { .. }
            | ActivityEvent::Assigned { .. }
            | ActivityEvent::StateChanged { .. } => None,
        }
    }
}

/// The newest commit of a pull request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HeadCommit {
    pub committed_at: String,
    /// The GitHub login of the commit's author, `None` when the author has no GitHub account.
    pub author_login: Option<String>,
}

/// What one activity check read from GitHub.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActivityFacts {
    pub is_author: bool,
    /// The bot that opened it.
    pub bot: Option<BotAuthor>,
    /// The account that opened it, `None` for a deleted account.
    pub author: Option<ThreadAuthor>,
    /// Whether the user can write to a pull request's base repository.
    pub can_write_base: bool,
    /// `None` for a discussion.
    pub state: Option<SubjectState>,
    /// An open pull request or issue marked as a draft. False for everything else.
    pub is_draft: bool,
    pub close_reason: Option<CloseReason>,
    /// Whether a merged pull request's head branch still exists. `None` for everything else.
    pub head_branch_exists: Option<bool>,
    /// Whether a merged pull request's head branch may be deleted. `None` for everything else.
    pub head_branch_deletable: Option<bool>,
    /// The pull request's head commit id (`headRefOid`). `None` for an issue or a discussion.
    pub head_oid: Option<String>,
    /// The pull request's newest commit. `None` for an issue or a discussion.
    pub head_commit: Option<HeadCommit>,
    /// The label names. `None` for a discussion.
    pub labels: Option<Vec<String>>,
    pub events: Vec<ActivityEvent>,
    /// Set only when GitHub has top-level items older than the ones fetched: the `created_at` of the
    /// oldest top-level item fetched. Events before it are unknown.
    pub window_start: Option<String>,
    /// The body of the newest comment, or of the opening post when there is none.
    pub latest_comment_body: Option<String>,
}

impl ActivityFacts {
    /// When the opening post was created. The opening post is always the first event.
    pub fn opened_at(&self) -> &str {
        self.events
            .first()
            .expect("a check always reads the opening post")
            .created_at()
    }

    /// Whether a person commented or reviewed after the opening post. Items older than the check's
    /// window are unknown, so a person may have replied there.
    pub fn has_person_reply(&self) -> bool {
        self.window_start.is_some()
            || self.events.iter().skip(1).any(|event| {
                matches!(
                    event,
                    ActivityEvent::Comment { by_bot: false, .. }
                        | ActivityEvent::Review { by_bot: false, .. }
                )
            })
    }
}

pub(crate) fn is_after(candidate: &str, anchor: &str) -> bool {
    match (candidate.parse::<Timestamp>(), anchor.parse::<Timestamp>()) {
        (Ok(candidate), Ok(anchor)) => candidate > anchor,
        _ => candidate > anchor,
    }
}

/// Whether a thread can have events after its anchor: it was never read (`None`), or GitHub
/// updated it after the anchor. Only such a thread gets a full activity check.
pub(crate) fn needs_events(updated_at: &str, anchor: Option<&str>) -> bool {
    anchor.is_none_or(|anchor| is_after(updated_at, anchor))
}

/// Whether the user caused the event.
pub fn is_own(event: &ActivityEvent, mentions: &Mentions) -> bool {
    mentions.is_me(event.actor())
}

/// Keeps what is new to the user: the events by someone else created after `anchor`. A `None` anchor
/// (never read) keeps every event by someone else.
pub fn keep_new<'a>(
    events: &'a [ActivityEvent],
    mentions: &Mentions,
    anchor: Option<&str>,
) -> Vec<&'a ActivityEvent> {
    events
        .iter()
        .filter(|event| !is_own(event, mentions))
        .filter(|event| anchor.is_none_or(|anchor| is_after(event.created_at(), anchor)))
        .collect()
}

/// The URL fragment of the earliest comment or review by someone else created after `anchor`, so GitHub can open at
/// the first new comment. `None` when `anchor` is `None` (never read, so the top of the page is right),
/// when no new event has a recognized fragment, and when the fetched window may have cut off older new
/// events: `window_start` is `Some` (see `ActivityFacts::window_start`) and is after the anchor.
pub fn first_new_fragment(
    events: &[ActivityEvent],
    mentions: &Mentions,
    anchor: Option<&str>,
    window_start: Option<&str>,
) -> Option<String> {
    let anchor = anchor?;
    if window_start.is_some_and(|start| is_after(start, anchor)) {
        return None;
    }
    let mut earliest: Option<(&str, String)> = None;
    for event in keep_new(events, mentions, Some(anchor)) {
        let Some(fragment) = event.url().and_then(event_fragment) else {
            continue;
        };
        let created_at = event.created_at();
        if earliest
            .as_ref()
            .is_none_or(|(at, _)| is_after(at, created_at))
        {
            earliest = Some((created_at, fragment));
        }
    }
    earliest.map(|(_, fragment)| fragment)
}

/// The category of one event. A comment that mentions the login is `Mention`, else one that mentions a
/// team handle is `TeamMention`. A review request naming the user is `ReviewRequested`; one naming one
/// of the user's teams is `TeamReviewRequested`. An assignment naming the user is `Assign`. Any other
/// review request or assignment (another team, a bot, someone else) gives `None`.
pub fn categorize(event: &ActivityEvent, mentions: &Mentions) -> Option<AttentionCategory> {
    match event {
        ActivityEvent::Comment { body, .. } | ActivityEvent::Review { body, .. } => {
            if mentions.mentions_me(body) {
                Some(AttentionCategory::Mention)
            } else if mentions.mentions_team(body) {
                Some(AttentionCategory::TeamMention)
            } else {
                None
            }
        }
        ActivityEvent::StateChanged { .. } => None,
        ActivityEvent::ReviewRequested {
            user_login, team, ..
        } => {
            if mentions.is_me(user_login.as_deref()) {
                Some(AttentionCategory::ReviewRequested)
            } else if team
                .as_deref()
                .is_some_and(|team| mentions.is_my_team(team))
            {
                Some(AttentionCategory::TeamReviewRequested)
            } else {
                None
            }
        }
        ActivityEvent::Assigned { user_login, .. } => mentions
            .is_me(user_login.as_deref())
            .then_some(AttentionCategory::Assign),
    }
}

/// The kind of real update an event is. `None` for an inline review comment (its review counts), the
/// user's own pending review, and a review request or assignment that names someone else or a team.
pub fn update_kind(event: &ActivityEvent, mentions: &Mentions) -> Option<UpdateKind> {
    match event {
        ActivityEvent::Comment { id, .. } if id == "post" => Some(UpdateKind::Opened),
        ActivityEvent::Comment { in_review, .. } => (!in_review).then_some(UpdateKind::Commented),
        ActivityEvent::Review { state, .. } => match state {
            ReviewState::Commented | ReviewState::Dismissed => Some(UpdateKind::Reviewed),
            ReviewState::Approved => Some(UpdateKind::Approved),
            ReviewState::ChangesRequested => Some(UpdateKind::ChangesRequested),
            ReviewState::Pending => None,
        },
        ActivityEvent::StateChanged { to, .. } => Some(match to {
            StateChange::Merged => UpdateKind::Merged,
            StateChange::Closed => UpdateKind::Closed,
            StateChange::Reopened => UpdateKind::Reopened,
        }),
        ActivityEvent::ReviewRequested { user_login, .. } => mentions
            .is_me(user_login.as_deref())
            .then_some(UpdateKind::ReviewRequested),
        ActivityEvent::Assigned { user_login, .. } => mentions
            .is_me(user_login.as_deref())
            .then_some(UpdateKind::Assigned),
    }
}

/// The user's teams that an event of `category` names, as `org/slug`. Empty unless `category` is a team
/// mention or a team review request, so a comment that mentions the user and a team names none.
pub fn teams_named(
    event: &ActivityEvent,
    category: AttentionCategory,
    mentions: &Mentions,
) -> Vec<String> {
    if !matches!(
        category,
        AttentionCategory::TeamMention | AttentionCategory::TeamReviewRequested
    ) {
        return Vec::new();
    }
    match event {
        ActivityEvent::Comment { body, .. } | ActivityEvent::Review { body, .. } => {
            mentions.teams_in(body)
        }
        ActivityEvent::ReviewRequested {
            team: Some(team), ..
        } => mentions.my_team(team).cloned().into_iter().collect(),
        _ => Vec::new(),
    }
}

/// The category of a notification that has no event to read: approval requests, security alerts, and
/// mentions on subjects the activity check cannot read (commits, releases). A security advisory is a
/// security alert whatever its reason, because GitHub gives it the reason of an ordinary thread, such
/// as `comment` or `state_change`.
pub fn notification_category(reason: &str, subject_type: SubjectType) -> Option<AttentionCategory> {
    if subject_type == SubjectType::RepositoryAdvisory {
        return Some(AttentionCategory::SecurityAlert);
    }
    match reason {
        "approval_requested" => Some(AttentionCategory::ApprovalRequested),
        "security_alert" => Some(AttentionCategory::SecurityAlert),
        "mention" if !is_checkable(subject_type) => Some(AttentionCategory::Mention),
        "team_mention" if !is_checkable(subject_type) => Some(AttentionCategory::TeamMention),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const AT: &str = "2026-11-16T06:00:00Z";

    fn mentions() -> Mentions {
        Mentions::new(
            "mockuser",
            &[
                "mock-org/frontend".to_string(),
                "mock-org/platform".to_string(),
            ],
        )
    }

    fn comment(body: &str) -> ActivityEvent {
        comment_at(body, AT)
    }

    fn comment_at(body: &str, created_at: &str) -> ActivityEvent {
        ActivityEvent::Comment {
            actor: None,
            id: format!("c-{created_at}"),
            body: body.to_owned(),
            created_at: created_at.to_owned(),
            url: None,
            by_bot: false,
            in_review: false,
        }
    }

    fn linked_comment(created_at: &str, fragment: &str) -> ActivityEvent {
        ActivityEvent::Comment {
            actor: None,
            id: format!("c-{created_at}"),
            body: String::new(),
            created_at: created_at.to_owned(),
            url: Some(format!("https://github.com/o/r/issues/7#{fragment}")),
            by_bot: false,
            in_review: false,
        }
    }

    const ANCHOR: &str = "2026-11-16T06:00:00Z";

    fn bare_review(created_at: &str, fragment: &str) -> ActivityEvent {
        ActivityEvent::Review {
            actor: None,
            id: format!("id-{fragment}"),
            url: Some(format!("https://github.com/o/r/pull/7#{fragment}")),
            created_at: created_at.to_owned(),
            by_bot: false,
            state: ReviewState::Commented,
            body: String::new(),
        }
    }

    fn review_requested(user_login: Option<&str>) -> ActivityEvent {
        ActivityEvent::ReviewRequested {
            actor: None,
            id: "rr".to_owned(),
            user_login: user_login.map(str::to_owned),
            team: None,
            created_at: AT.to_owned(),
        }
    }

    fn team_review_requested(team: Option<&str>) -> ActivityEvent {
        ActivityEvent::ReviewRequested {
            actor: None,
            id: "rr".to_owned(),
            user_login: None,
            team: team.map(str::to_owned),
            created_at: AT.to_owned(),
        }
    }

    fn assigned(user_login: Option<&str>) -> ActivityEvent {
        ActivityEvent::Assigned {
            actor: None,
            id: "as".to_owned(),
            user_login: user_login.map(str::to_owned),
            created_at: AT.to_owned(),
        }
    }

    fn category_of(event: &ActivityEvent) -> Option<AttentionCategory> {
        categorize(event, &mentions())
    }

    #[test]
    fn should_match_login_mention_with_boundary_rule() {
        let cases = [
            ("hey @mockuser can you review this?", true),
            ("@mockuser", true),
            ("ping @mockuser", true),
            ("@mockuser, thoughts?", true),
            ("@mockuser.", true),
            ("(@mockuser)", true),
            ("@MockUser", true),
            ("@MOCKUSER hi", true),
            ("hey @someone else", false),
            ("@mockuser-x", false),
            ("@mockuserx", false),
            ("@mockuser_x", false),
            ("@mockuser1", false),
            ("mockuser without at sign", false),
            ("", false),
        ];
        for (body, expected) in cases {
            let expected = expected.then_some(AttentionCategory::Mention);
            assert_eq!(category_of(&comment(body)), expected, "{body:?}");
        }
    }

    #[test]
    fn should_escape_regex_metacharacters_in_login() {
        let mentions = Mentions::new("a.b", &[]);
        assert_eq!(
            categorize(&comment("hi @a.b"), &mentions),
            Some(AttentionCategory::Mention)
        );
        assert_eq!(categorize(&comment("hi @axb"), &mentions), None);
    }

    #[test]
    fn should_match_team_mention_only_for_listed_teams() {
        let cases = [
            ("cc @mock-org/frontend please review", true),
            ("cc @mock-org/platform", true),
            ("cc @Mock-Org/Frontend", true),
            ("@mock-org/frontend", true),
            ("cc @mock-org/frontend, thanks", true),
            ("cc @mock-org/other", false),
            ("cc @mock-org/frontend-x", false),
            ("cc @mock-org/frontendx", false),
            ("cc @other-org/frontend", false),
        ];
        for (body, expected) in cases {
            let expected = expected.then_some(AttentionCategory::TeamMention);
            assert_eq!(category_of(&comment(body)), expected, "{body:?}");
        }
    }

    #[test]
    fn should_not_match_a_team_mention_when_no_teams_are_listed() {
        let mentions = Mentions::new("mockuser", &[]);
        assert_eq!(
            categorize(&comment("cc @mock-org/frontend"), &mentions),
            None
        );
    }

    fn teams_of(event: &ActivityEvent) -> Vec<String> {
        category_of(event).map_or_else(Vec::new, |category| {
            teams_named(event, category, &mentions())
        })
    }

    #[test]
    fn should_name_each_mentioned_team_once_as_listed() {
        let cases: [(&str, &[&str]); 6] = [
            ("cc @mock-org/frontend", &["mock-org/frontend"]),
            ("cc @Mock-Org/Frontend", &["mock-org/frontend"]),
            (
                "cc @mock-org/platform @mock-org/frontend",
                &["mock-org/platform", "mock-org/frontend"],
            ),
            (
                "@mock-org/frontend then @mock-org/frontend again",
                &["mock-org/frontend"],
            ),
            ("cc @mock-org/other", &[]),
            ("@mockuser and @mock-org/frontend", &[]),
        ];
        for (body, expected) in cases {
            assert_eq!(teams_of(&comment(body)), expected, "{body:?}");
        }
    }

    #[test]
    fn should_name_the_team_of_a_team_review_request() {
        assert_eq!(
            teams_of(&team_review_requested(Some("Mock-Org/Frontend"))),
            ["mock-org/frontend"]
        );
        assert!(teams_of(&team_review_requested(Some("mock-org/other"))).is_empty());
    }

    #[test]
    fn should_give_mention_when_one_comment_mentions_the_user_and_a_team() {
        assert_eq!(
            category_of(&comment("@mockuser and @mock-org/frontend")),
            Some(AttentionCategory::Mention)
        );
    }

    #[test]
    fn should_give_review_requested_only_for_a_personal_request() {
        let cases = [
            (Some("mockuser"), Some(AttentionCategory::ReviewRequested)),
            (Some("MockUser"), Some(AttentionCategory::ReviewRequested)),
            (None, None),
            (Some("someone"), None),
        ];
        for (login, expected) in cases {
            assert_eq!(category_of(&review_requested(login)), expected, "{login:?}");
        }
    }

    #[test]
    fn should_give_team_review_requested_only_for_one_of_the_users_teams() {
        let cases = [
            (
                Some("mock-org/frontend"),
                Some(AttentionCategory::TeamReviewRequested),
            ),
            (
                Some("Mock-Org/Platform"),
                Some(AttentionCategory::TeamReviewRequested),
            ),
            (Some("mock-org/backend"), None),
            (Some("other-org/frontend"), None),
            (None, None),
        ];
        for (team, expected) in cases {
            assert_eq!(
                category_of(&team_review_requested(team)),
                expected,
                "{team:?}"
            );
        }
    }

    #[test]
    fn should_give_assign_only_when_the_user_is_assigned() {
        assert_eq!(
            category_of(&assigned(Some("mockuser"))),
            Some(AttentionCategory::Assign)
        );
        assert_eq!(category_of(&assigned(Some("someone"))), None);
        assert_eq!(category_of(&assigned(None)), None);
    }

    #[test]
    fn should_give_notification_categories_for_reasons_and_uncheckable_mentions() {
        assert_eq!(
            notification_category("approval_requested", SubjectType::WorkflowRun),
            Some(AttentionCategory::ApprovalRequested)
        );
        assert_eq!(
            notification_category("security_alert", SubjectType::RepositoryVulnerabilityAlert),
            Some(AttentionCategory::SecurityAlert)
        );
        for reason in ["comment", "state_change", "subscribed"] {
            assert_eq!(
                notification_category(reason, SubjectType::RepositoryAdvisory),
                Some(AttentionCategory::SecurityAlert),
                "{reason}"
            );
        }
        for subject_type in [SubjectType::Commit, SubjectType::Release] {
            assert_eq!(
                notification_category("mention", subject_type),
                Some(AttentionCategory::Mention)
            );
            assert_eq!(
                notification_category("team_mention", subject_type),
                Some(AttentionCategory::TeamMention)
            );
            assert_eq!(notification_category("author", subject_type), None);
        }
    }

    #[test]
    fn should_leave_mentions_on_checkable_subjects_to_the_activity_check() {
        for subject_type in [
            SubjectType::Issue,
            SubjectType::PullRequest,
            SubjectType::Discussion,
        ] {
            for reason in ["mention", "team_mention", "author", "review_requested"] {
                assert_eq!(notification_category(reason, subject_type), None);
            }
        }
    }

    #[test]
    fn should_keep_only_events_after_the_anchor_and_all_events_without_one() {
        let events = [
            comment_at("old @mockuser", "2026-11-16T05:00:00Z"),
            comment_at("new", "2026-11-16T07:00:00Z"),
        ];
        let kept = keep_new(&events, &mentions(), Some("2026-11-16T06:00:00Z"));
        assert_eq!(kept, vec![&events[1]]);
        assert_eq!(keep_new(&events, &mentions(), None).len(), 2);
        assert!(keep_new(&events, &mentions(), Some("2026-11-16T07:00:00+00:00")).is_empty());
    }

    #[test]
    fn should_pick_the_earliest_new_comment_fragment() {
        let events = [
            linked_comment("2026-11-16T05:00:00Z", "issuecomment-1"),
            linked_comment("2026-11-16T09:00:00Z", "issuecomment-3"),
            linked_comment("2026-11-16T07:00:00Z", "pullrequestreview-2"),
            linked_comment("2026-11-16T08:00:00Z", "discussion_r4"),
        ];
        assert_eq!(
            first_new_fragment(&events, &mentions(), Some(ANCHOR), None),
            Some("pullrequestreview-2".to_owned())
        );
    }

    #[test]
    fn should_skip_a_new_review_request_without_a_url_and_pick_the_next_comment() {
        let events = [
            ActivityEvent::ReviewRequested {
                actor: None,
                id: "rr".to_owned(),
                user_login: Some("mockuser".to_owned()),
                team: None,
                created_at: "2026-11-16T06:10:00Z".to_owned(),
            },
            ActivityEvent::Assigned {
                actor: None,
                id: "as".to_owned(),
                user_login: None,
                created_at: "2026-11-16T06:30:00Z".to_owned(),
            },
            linked_comment("2026-11-16T08:00:00Z", "issuecomment-5"),
        ];
        assert_eq!(
            first_new_fragment(&events, &mentions(), Some(ANCHOR), None),
            Some("issuecomment-5".to_owned())
        );
    }

    #[test]
    fn should_pick_a_bare_review_as_the_first_new_fragment() {
        let events = [
            linked_comment("2026-11-16T08:00:00Z", "issuecomment-5"),
            bare_review("2026-11-16T07:00:00Z", "pullrequestreview-9"),
            bare_review("2026-11-16T05:00:00Z", "pullrequestreview-1"),
        ];
        assert_eq!(
            first_new_fragment(&events, &mentions(), Some(ANCHOR), None),
            Some("pullrequestreview-9".to_owned())
        );
    }

    #[test]
    fn should_give_no_category_to_a_bare_review() {
        let review = bare_review("2026-11-16T07:00:00Z", "pullrequestreview-9");
        assert_eq!(category_of(&review), None);
    }

    #[test]
    fn should_return_none_when_the_thread_was_never_read() {
        let events = [linked_comment("2026-11-16T07:00:00Z", "issuecomment-1")];
        assert_eq!(first_new_fragment(&events, &mentions(), None, None), None);
    }

    #[test]
    fn should_return_none_when_no_new_event_has_a_url() {
        let events = [
            linked_comment("2026-11-16T05:00:00Z", "issuecomment-1"),
            comment_at("new, no url", "2026-11-16T07:00:00Z"),
            ActivityEvent::Comment {
                actor: None,
                id: "x".to_owned(),
                body: String::new(),
                created_at: "2026-11-16T08:00:00Z".to_owned(),
                url: Some("https://github.com/o/r/issues/7#top".to_owned()),
                by_bot: false,
                in_review: false,
            },
        ];
        assert_eq!(
            first_new_fragment(&events, &mentions(), Some(ANCHOR), None),
            None
        );
    }

    #[test]
    fn should_return_none_when_the_window_may_have_cut_off_older_new_events() {
        let events = [linked_comment("2026-11-16T07:00:00Z", "issuecomment-1")];
        assert_eq!(
            first_new_fragment(
                &events,
                &mentions(),
                Some(ANCHOR),
                Some("2026-11-16T07:00:00Z")
            ),
            None
        );
    }

    #[test]
    fn should_keep_the_fragment_when_the_window_reaches_back_to_the_anchor() {
        let events = [linked_comment("2026-11-16T07:00:00Z", "issuecomment-1")];
        for start in ["2026-11-16T05:00:00Z", ANCHOR] {
            assert_eq!(
                first_new_fragment(&events, &mentions(), Some(ANCHOR), Some(start)),
                Some("issuecomment-1".to_owned()),
                "{start}"
            );
        }
    }

    fn facts_with(events: Vec<ActivityEvent>, window_start: Option<&str>) -> ActivityFacts {
        ActivityFacts {
            is_author: false,
            bot: None,
            author: None,
            can_write_base: false,
            state: None,
            is_draft: false,
            close_reason: None,
            head_branch_exists: None,
            head_branch_deletable: None,
            head_oid: None,
            labels: None,
            head_commit: None,
            events,
            window_start: window_start.map(str::to_owned),
            latest_comment_body: None,
        }
    }

    #[test]
    fn should_report_a_person_reply_after_the_opening_post() {
        let by_bot = |event: ActivityEvent| match event {
            ActivityEvent::Comment {
                id,
                body,
                created_at,
                url,
                ..
            } => ActivityEvent::Comment {
                actor: None,
                id,
                body,
                created_at,
                url,
                by_bot: true,
                in_review: false,
            },
            ActivityEvent::Review {
                id,
                url,
                created_at,
                state,
                body,
                ..
            } => ActivityEvent::Review {
                actor: None,
                id,
                url,
                created_at,
                by_bot: true,
                state,
                body,
            },
            other => other,
        };
        let opening = by_bot(comment_at("opening", "2026-11-16T05:00:00Z"));
        let person = comment_at("thanks", "2026-11-16T06:00:00Z");
        let person_review = bare_review("2026-11-16T07:00:00Z", "pullrequestreview-1");
        let cases = [
            (vec![opening.clone()], None, false),
            (vec![opening.clone(), by_bot(person.clone())], None, false),
            (
                vec![opening.clone(), by_bot(person_review.clone())],
                None,
                false,
            ),
            (vec![opening.clone(), person.clone()], None, true),
            (vec![opening.clone(), person_review], None, true),
            (
                vec![opening.clone(), by_bot(person)],
                Some("2026-11-16T05:30:00Z"),
                true,
            ),
        ];
        for (events, window_start, expected) in cases {
            let facts = facts_with(events, window_start);
            assert_eq!(facts.has_person_reply(), expected, "{facts:?}");
        }
    }

    #[test]
    fn should_not_count_a_person_who_opened_the_thread_as_a_reply() {
        let facts = facts_with(vec![comment_at("opening", "2026-11-16T05:00:00Z")], None);
        assert!(!facts.has_person_reply());
        assert_eq!(facts.opened_at(), "2026-11-16T05:00:00Z");
    }

    #[test]
    fn should_give_an_update_kind_only_to_real_updates() {
        let review = |state, body: &str| ActivityEvent::Review {
            actor: None,
            id: "r".to_owned(),
            url: None,
            created_at: AT.to_owned(),
            by_bot: false,
            state,
            body: body.to_owned(),
        };
        let state_changed = |to| ActivityEvent::StateChanged {
            actor: None,
            id: "s".to_owned(),
            created_at: AT.to_owned(),
            to,
        };
        let requested =
            |user_login: Option<&str>, team: Option<&str>| ActivityEvent::ReviewRequested {
                actor: None,
                id: "rr".to_owned(),
                user_login: user_login.map(str::to_owned),
                team: team.map(str::to_owned),
                created_at: AT.to_owned(),
            };
        let assigned = |user_login: Option<&str>| ActivityEvent::Assigned {
            actor: None,
            id: "a".to_owned(),
            user_login: user_login.map(str::to_owned),
            created_at: AT.to_owned(),
        };
        let opening = ActivityEvent::Comment {
            actor: None,
            id: "post".to_owned(),
            body: "opening".to_owned(),
            created_at: AT.to_owned(),
            url: None,
            by_bot: false,
            in_review: false,
        };
        let comment_by = |by_bot, in_review| ActivityEvent::Comment {
            actor: None,
            id: "c".to_owned(),
            body: "hi".to_owned(),
            created_at: AT.to_owned(),
            url: None,
            by_bot,
            in_review,
        };
        let cases = [
            ("opening post", opening, Some(UpdateKind::Opened)),
            (
                "comment",
                comment_by(false, false),
                Some(UpdateKind::Commented),
            ),
            (
                "bot comment",
                comment_by(true, false),
                Some(UpdateKind::Commented),
            ),
            ("inline review comment", comment_by(false, true), None),
            (
                "review with a body",
                review(ReviewState::Commented, "looks fine"),
                Some(UpdateKind::Reviewed),
            ),
            (
                "bare review",
                review(ReviewState::Commented, ""),
                Some(UpdateKind::Reviewed),
            ),
            (
                "dismissed review",
                review(ReviewState::Dismissed, ""),
                Some(UpdateKind::Reviewed),
            ),
            (
                "approval",
                review(ReviewState::Approved, ""),
                Some(UpdateKind::Approved),
            ),
            (
                "changes requested",
                review(ReviewState::ChangesRequested, "fix"),
                Some(UpdateKind::ChangesRequested),
            ),
            ("pending review", review(ReviewState::Pending, ""), None),
            (
                "merged",
                state_changed(StateChange::Merged),
                Some(UpdateKind::Merged),
            ),
            (
                "closed",
                state_changed(StateChange::Closed),
                Some(UpdateKind::Closed),
            ),
            (
                "reopened",
                state_changed(StateChange::Reopened),
                Some(UpdateKind::Reopened),
            ),
            (
                "review requested from the user",
                requested(Some("MockUser"), None),
                Some(UpdateKind::ReviewRequested),
            ),
            (
                "review requested from someone else",
                requested(Some("other"), None),
                None,
            ),
            (
                "review requested from the user's team",
                requested(None, Some("mock-org/frontend")),
                None,
            ),
            ("review requested from a bot", requested(None, None), None),
            (
                "assigned to the user",
                assigned(Some("mockuser")),
                Some(UpdateKind::Assigned),
            ),
            ("assigned to someone else", assigned(Some("other")), None),
            ("assigned to a non-user", assigned(None), None),
        ];
        for (name, event, expected) in cases {
            assert_eq!(update_kind(&event, &mentions()), expected, "{name}");
        }
    }
}
