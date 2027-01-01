use std::str::FromStr;

use jiff::Timestamp;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::error::AppError;
use crate::github_status::GithubStatus;
use crate::links::is_safe_segment;
use crate::news::Source;
use crate::timestamp::rfc3339_secs;

/// A bot's login as the app stores and compares it: lowercase, without the `[bot]` suffix REST
/// adds (`Dependabot[bot]` becomes `dependabot`).
pub fn normalize_bot_login(login: &str) -> String {
    let lower = login.to_lowercase();
    lower.strip_suffix("[bot]").unwrap_or(&lower).to_owned()
}

/// The normalized login of a bot the user typed, which must follow GitHub's account name rule.
pub fn validate_bot_login(input: &str) -> Result<String, AppError> {
    let login = normalize_bot_login(input.trim());
    let valid = !login.is_empty() && login.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    if valid {
        Ok(login)
    } else {
        Err(AppError::InvalidBotLogin)
    }
}

/// HTML that an ammonia policy has cleaned, so the webview can draw it as markup. `clean` runs the
/// policy, so no caller can wrap HTML that skipped one. The other ways in read back HTML cleaned
/// before it was saved: `Deserialize` for conversations, and `from_stored_news_body` for news.
/// Never make it a field of a struct that parses a GitHub response, because deserializing does not
/// clean.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct SanitizedHtml(String);

impl SanitizedHtml {
    pub fn clean(policy: &ammonia::Builder<'_>, raw: &str) -> Self {
        Self(policy.clean(raw).to_string())
    }

    /// For reading `news_post.body_html`, which is written only from a `SanitizedHtml`.
    pub fn from_stored_news_body(body: String) -> Self {
        Self(body)
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// One Need attention category. Variants are in nav display order. The ids follow GitHub's
/// notification reasons and inbox filters.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum AttentionCategory {
    Mention,
    TeamMention,
    ReviewRequested,
    TeamReviewRequested,
    Assign,
    ApprovalRequested,
    SecurityAlert,
}

impl AttentionCategory {
    pub const ALL: [AttentionCategory; 7] = [
        AttentionCategory::Mention,
        AttentionCategory::TeamMention,
        AttentionCategory::ReviewRequested,
        AttentionCategory::TeamReviewRequested,
        AttentionCategory::Assign,
        AttentionCategory::ApprovalRequested,
        AttentionCategory::SecurityAlert,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            AttentionCategory::Mention => "mention",
            AttentionCategory::TeamMention => "team-mention",
            AttentionCategory::ReviewRequested => "review-requested",
            AttentionCategory::TeamReviewRequested => "team-review-requested",
            AttentionCategory::Assign => "assign",
            AttentionCategory::ApprovalRequested => "approval-requested",
            AttentionCategory::SecurityAlert => "security-alert",
        }
    }

    /// Whether the item is the whole thread (its Done is GitHub's Done) and not a set of events in it.
    pub fn is_whole_thread(self) -> bool {
        matches!(
            self,
            AttentionCategory::ApprovalRequested | AttentionCategory::SecurityAlert
        )
    }

    /// Whether an unread item of this category counts toward unread and can raise an alert. A team
    /// review request is shown in its own list but never asks for the user's attention.
    pub fn is_alertable(self) -> bool {
        self != AttentionCategory::TeamReviewRequested
    }
}

/// One stored attention event: the GitHub node id of its comment, review, or timeline event (`post` for the
/// opening post), and when GitHub created it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct AttentionEventRef {
    pub id: String,
    pub created_at: String,
}

/// One stored GitHub news post, without its body.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct NewsPost {
    pub guid: String,
    pub source: Source,
    pub title: String,
    pub url: String,
    /// RFC 3339, in UTC.
    pub published_at: String,
    /// The changelog post type, or the blog section.
    pub kind: Option<String>,
    pub labels: Vec<String>,
    pub read: bool,
    pub bookmarked: bool,
    /// A done post is sent only while it is bookmarked.
    pub done: bool,
}

/// One thread's uncleared attention events of one category.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct ThreadAttention {
    pub category: AttentionCategory,
    /// Oldest first.
    pub events: Vec<AttentionEventRef>,
    pub latest_event_at: String,
    /// True when any of the events is unread.
    pub unread: bool,
    /// The user's teams the events name (`org/slug`), in order of first mention. Empty for a category
    /// other than a team mention or team review request, and when the events' teams are unknown.
    pub teams: Vec<String>,
}

impl FromStr for AttentionCategory {
    type Err = ParseEnumError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        AttentionCategory::ALL
            .into_iter()
            .find(|category| category.as_str() == value)
            .ok_or(ParseEnumError)
    }
}

/// What kind of real update one event of a thread was. Housekeeping (labels, edits, cross-references,
/// review requests for someone else) has no kind. `WorkflowFailed` is no event's kind: it is derived
/// for a CI thread when rows are read.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum UpdateKind {
    Opened,
    Commented,
    Reviewed,
    Approved,
    ChangesRequested,
    Pushed,
    Merged,
    Closed,
    Reopened,
    ReviewRequested,
    Assigned,
    WorkflowFailed,
}

impl UpdateKind {
    pub const ALL: [UpdateKind; 12] = [
        UpdateKind::Opened,
        UpdateKind::Commented,
        UpdateKind::Reviewed,
        UpdateKind::Approved,
        UpdateKind::ChangesRequested,
        UpdateKind::Pushed,
        UpdateKind::Merged,
        UpdateKind::Closed,
        UpdateKind::Reopened,
        UpdateKind::ReviewRequested,
        UpdateKind::Assigned,
        UpdateKind::WorkflowFailed,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            UpdateKind::Opened => "opened",
            UpdateKind::Commented => "commented",
            UpdateKind::Reviewed => "reviewed",
            UpdateKind::Approved => "approved",
            UpdateKind::ChangesRequested => "changes-requested",
            UpdateKind::Pushed => "pushed",
            UpdateKind::Merged => "merged",
            UpdateKind::Closed => "closed",
            UpdateKind::Reopened => "reopened",
            UpdateKind::ReviewRequested => "review-requested",
            UpdateKind::Assigned => "assigned",
            UpdateKind::WorkflowFailed => "workflow-failed",
        }
    }
}

impl FromStr for UpdateKind {
    type Err = ParseEnumError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        UpdateKind::ALL
            .into_iter()
            .find(|kind| kind.as_str() == value)
            .ok_or(ParseEnumError)
    }
}

/// The level of the nav tree an alert rule applies to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum AlertScope {
    Group,
    Category,
    Owner,
    Repo,
}

impl AlertScope {
    pub fn as_str(self) -> &'static str {
        match self {
            AlertScope::Group => "group",
            AlertScope::Category => "category",
            AlertScope::Owner => "owner",
            AlertScope::Repo => "repo",
        }
    }
}

impl FromStr for AlertScope {
    type Err = ParseEnumError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        match value {
            "group" => Ok(AlertScope::Group),
            "category" => Ok(AlertScope::Category),
            "owner" => Ok(AlertScope::Owner),
            "repo" => Ok(AlertScope::Repo),
            _ => Err(ParseEnumError),
        }
    }
}

/// Whether one nav tree node raises desktop alerts. A node alerts only when its parents are On too.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct AlertRule {
    pub scope: AlertScope,
    pub key: String,
    pub enabled: bool,
}

/// What GitHub says about a login the user typed in the custom rule box. `Unavailable` covers every
/// failure to ask, so the box can say it could not check.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum BotLookup {
    Found { login: String, avatar_url: String },
    NotFound,
    Unavailable,
}

/// One of the user's Auto-done rules.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct AutoDoneFilter {
    #[ts(type = "number")]
    pub id: i64,
    pub conditions: AutoDoneFilterConditions,
    pub enabled: bool,
}

/// The outcome of saving an Auto-done rule.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum AutoDoneFilterSave {
    Saved {
        rule: AutoDoneFilter,
    },
    /// Another rule has these conditions, and nothing changed.
    AlreadyExists,
    /// An On rule already matches everything these conditions match, and nothing changed.
    #[serde(rename_all = "camelCase")]
    CoveredBy {
        #[ts(type = "number")]
        rule_id: i64,
    },
}

/// What the stored threads offer to pick from when building an Auto-done rule. Each list is sorted
/// ignoring case.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct AutoDoneFilterChoices {
    pub labels: Vec<String>,
    /// `owner/name`.
    pub repositories: Vec<String>,
    /// The owners of `repositories`.
    pub owners: Vec<AutoDoneFilterOwnerChoice>,
    /// Who opened the threads, other than the user.
    pub authors: Vec<AutoDoneFilterAuthorChoice>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct AutoDoneFilterOwnerChoice {
    pub login: String,
    /// Empty until a sync stores it.
    pub avatar_url: String,
    pub is_organization: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct AutoDoneFilterAuthorChoice {
    pub kind: AutoDoneFilterAuthorKind,
    pub login: String,
    /// Empty when none is stored yet.
    pub avatar_url: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum AutoDoneFilterAuthorKind {
    Person,
    Bot,
}

/// What a thread must be for an Auto-done rule to mark it Done.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct AutoDoneFilterConditions {
    #[serde(rename = "match")]
    pub matching: AutoDoneFilterMatch,
    pub conditions: Vec<AutoDoneFilterCondition>,
}

/// How a rule's conditions combine.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum AutoDoneFilterMatch {
    All,
}

/// One condition of an Auto-done rule. The declaration order here and in the types below is the
/// canonical sort order.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(tag = "field", rename_all = "kebab-case", deny_unknown_fields)]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum AutoDoneFilterCondition {
    Author(AutoDoneFilterAuthor),
    Label {
        op: AutoDoneFilterOp,
        values: Vec<String>,
    },
    Repository {
        op: AutoDoneFilterOp,
        values: Vec<AutoDoneFilterRepository>,
    },
    Type {
        op: AutoDoneFilterAnyOp,
        values: Vec<AutoDoneFilterType>,
    },
    Status {
        op: AutoDoneFilterAnyOp,
        values: Vec<AutoDoneFilterStatus>,
    },
    Activity {
        op: AutoDoneFilterOp,
        values: Vec<AutoDoneFilterActivity>,
    },
}

/// Who opened the thread. Only `any` takes a group of authors.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(tag = "op", rename_all = "kebab-case", deny_unknown_fields)]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum AutoDoneFilterAuthor {
    Any {
        values: Vec<AutoDoneFilterAuthorValue>,
    },
    None {
        values: Vec<AutoDoneFilterAuthorName>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum AutoDoneFilterAuthorValue {
    Group(AutoDoneFilterGroup),
    Person(String),
    Bot(String),
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum AutoDoneFilterAuthorName {
    Person(String),
    Bot(String),
}

/// `People` is every person other than the user. `Bots` is every GitHub App account.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum AutoDoneFilterGroup {
    You,
    People,
    Bots,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum AutoDoneFilterRepository {
    /// `owner/name`.
    Repo(String),
    Owner(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum AutoDoneFilterOp {
    Any,
    None,
}

/// The operator of a field that has no `none`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum AutoDoneFilterAnyOp {
    Any,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum AutoDoneFilterType {
    Issue,
    PullRequest,
}

/// Every thread has exactly one. `New` is an open thread that no person has commented on or reviewed,
/// `Open` is one that a person has, and `Draft` is an open draft with or without either.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum AutoDoneFilterStatus {
    New,
    Open,
    Draft,
    Merged,
    Closed,
}

impl AutoDoneFilterStatus {
    pub const ALL: [Self; 5] = [
        Self::New,
        Self::Open,
        Self::Draft,
        Self::Merged,
        Self::Closed,
    ];
}

/// A request to one of the user's teams on a thread.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum AutoDoneFilterActivity {
    TeamReviewRequested,
    TeamMention,
}

/// A rule's conditions, checked and in canonical form, so equal rules have identical JSON.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CanonicalAutoDoneFilter(AutoDoneFilterConditions);

impl CanonicalAutoDoneFilter {
    /// Fails for a rule that names no type or no author, that nothing narrows, that has an empty
    /// condition or a repeated one other than labels, or that holds a malformed name.
    pub fn new(mut document: AutoDoneFilterConditions) -> Result<Self, AppError> {
        for condition in &mut document.conditions {
            canonicalize_condition(condition)?;
        }
        let conditions = &mut document.conditions;
        conditions.sort();

        let mut types_included = false;
        let mut authors_included = false;
        let mut narrowed = false;
        for (index, condition) in conditions.iter().enumerate() {
            let repeated = conditions[..index]
                .iter()
                .any(|earlier| is_same_slot(earlier, condition));
            if repeated {
                return Err(AppError::InvalidAutoDoneFilter);
            }
            match condition {
                AutoDoneFilterCondition::Author(AutoDoneFilterAuthor::Any { .. }) => {
                    authors_included = true;
                }
                AutoDoneFilterCondition::Author(AutoDoneFilterAuthor::None { .. }) => {}
                AutoDoneFilterCondition::Label { op, .. }
                | AutoDoneFilterCondition::Repository { op, .. }
                | AutoDoneFilterCondition::Activity { op, .. } => {
                    narrowed |= *op == AutoDoneFilterOp::Any;
                }
                AutoDoneFilterCondition::Type { values, .. } => {
                    types_included = true;
                    narrowed |= values.len() == 1;
                }
                AutoDoneFilterCondition::Status { values, .. } => {
                    narrowed |= AutoDoneFilterStatus::ALL
                        .iter()
                        .any(|status| !values.contains(status));
                }
            }
        }
        if !types_included || !authors_included || !narrowed {
            return Err(AppError::InvalidAutoDoneFilter);
        }
        conditions.dedup();
        Ok(Self(document))
    }

    /// The checked conditions, with every name lowercase.
    pub fn conditions(&self) -> &AutoDoneFilterConditions {
        &self.0
    }

    pub fn to_json(&self) -> String {
        serde_json::to_string(&self.0).expect("rule conditions always serialize")
    }
}

/// Whether a rule may hold only one of these two conditions. Any number of label conditions can
/// apply together.
fn is_same_slot(a: &AutoDoneFilterCondition, b: &AutoDoneFilterCondition) -> bool {
    use AutoDoneFilterCondition as Condition;
    match (a, b) {
        (Condition::Author(a), Condition::Author(b)) => {
            std::mem::discriminant(a) == std::mem::discriminant(b)
        }
        (Condition::Repository { .. }, Condition::Repository { .. })
        | (Condition::Type { .. }, Condition::Type { .. })
        | (Condition::Status { .. }, Condition::Status { .. })
        | (Condition::Activity { .. }, Condition::Activity { .. }) => true,
        _ => false,
    }
}

/// Normalizes a condition's names, then sorts and deduplicates its values.
fn canonicalize_condition(condition: &mut AutoDoneFilterCondition) -> Result<(), AppError> {
    match condition {
        AutoDoneFilterCondition::Author(AutoDoneFilterAuthor::Any { values }) => {
            for value in values.iter_mut() {
                match value {
                    AutoDoneFilterAuthorValue::Group(_) => {}
                    AutoDoneFilterAuthorValue::Person(login) => {
                        *login = validate_person_login(login)?;
                    }
                    AutoDoneFilterAuthorValue::Bot(login) => {
                        *login = validate_filter_bot_login(login)?;
                    }
                }
            }
            sort_values(values)
        }
        AutoDoneFilterCondition::Author(AutoDoneFilterAuthor::None { values }) => {
            for value in values.iter_mut() {
                match value {
                    AutoDoneFilterAuthorName::Person(login) => {
                        *login = validate_person_login(login)?;
                    }
                    AutoDoneFilterAuthorName::Bot(login) => {
                        *login = validate_filter_bot_login(login)?;
                    }
                }
            }
            sort_values(values)
        }
        AutoDoneFilterCondition::Label { values, .. } => {
            for label in values.iter_mut() {
                *label = label.trim().to_lowercase();
                if label.is_empty() {
                    return Err(AppError::InvalidAutoDoneFilter);
                }
            }
            sort_values(values)
        }
        AutoDoneFilterCondition::Repository { values, .. } => {
            for value in values.iter_mut() {
                let (name, valid) = match value {
                    AutoDoneFilterRepository::Repo(name) => {
                        let valid = name.split_once('/').is_some_and(|(owner, repo)| {
                            is_safe_segment(owner) && is_safe_segment(repo)
                        });
                        (name, valid)
                    }
                    AutoDoneFilterRepository::Owner(name) => {
                        let valid = is_safe_segment(name);
                        (name, valid)
                    }
                };
                if !valid {
                    return Err(AppError::InvalidAutoDoneFilter);
                }
                name.make_ascii_lowercase();
            }
            sort_values(values)
        }
        AutoDoneFilterCondition::Type { values, .. } => sort_values(values),
        AutoDoneFilterCondition::Status { values, .. } => sort_values(values),
        AutoDoneFilterCondition::Activity { values, .. } => sort_values(values),
    }
}

fn sort_values<T: Ord>(values: &mut Vec<T>) -> Result<(), AppError> {
    if values.is_empty() {
        return Err(AppError::InvalidAutoDoneFilter);
    }
    values.sort();
    values.dedup();
    Ok(())
}

/// A person's login, lowercase. Managed user logins contain underscores.
fn validate_person_login(input: &str) -> Result<String, AppError> {
    let login = input.trim().to_ascii_lowercase();
    let valid = !login.is_empty()
        && login
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'));
    if valid {
        Ok(login)
    } else {
        Err(AppError::InvalidAutoDoneFilter)
    }
}

fn validate_filter_bot_login(input: &str) -> Result<String, AppError> {
    validate_bot_login(input).map_err(|_| AppError::InvalidAutoDoneFilter)
}

/// Who owns a thread's repository. The database stores GitHub's `owner.type` value (`as_str`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum OwnerType {
    User,
    Organization,
}

impl OwnerType {
    /// GitHub's `owner.type`. Repositories belong to a `User` or an `Organization`.
    pub fn from_api(value: &str) -> Self {
        if value == "User" {
            OwnerType::User
        } else {
            OwnerType::Organization
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            OwnerType::User => "User",
            OwnerType::Organization => "Organization",
        }
    }

    pub fn from_db(value: &str) -> Result<Self, ParseEnumError> {
        match value {
            "User" => Ok(OwnerType::User),
            "Organization" => Ok(OwnerType::Organization),
            _ => Err(ParseEnumError),
        }
    }
}

/// The state of an issue or pull request, as the last activity check read it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum SubjectState {
    Open,
    Closed,
    Merged,
}

impl SubjectState {
    pub fn as_str(self) -> &'static str {
        match self {
            SubjectState::Open => "open",
            SubjectState::Closed => "closed",
            SubjectState::Merged => "merged",
        }
    }

    pub fn from_db(value: &str) -> Result<Self, ParseEnumError> {
        match value {
            "open" => Ok(SubjectState::Open),
            "closed" => Ok(SubjectState::Closed),
            "merged" => Ok(SubjectState::Merged),
            _ => Err(ParseEnumError),
        }
    }
}

/// Why a closed issue was closed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum CloseReason {
    Completed,
    NotPlanned,
    Duplicate,
}

impl CloseReason {
    pub fn as_str(self) -> &'static str {
        match self {
            CloseReason::Completed => "completed",
            CloseReason::NotPlanned => "not-planned",
            CloseReason::Duplicate => "duplicate",
        }
    }

    pub fn from_db(value: &str) -> Result<Self, ParseEnumError> {
        match value {
            "completed" => Ok(CloseReason::Completed),
            "not-planned" => Ok(CloseReason::NotPlanned),
            "duplicate" => Ok(CloseReason::Duplicate),
            _ => Err(ParseEnumError),
        }
    }
}

/// How the author of an issue, pull request, discussion, comment, or review relates to its repository.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum AuthorAssociation {
    Owner,
    Member,
    Collaborator,
    Contributor,
}

impl AuthorAssociation {
    /// GitHub's `CommentAuthorAssociation`. The values without a variant get no tag.
    pub fn from_api(value: &str) -> Option<Self> {
        match value {
            "OWNER" => Some(AuthorAssociation::Owner),
            "MEMBER" => Some(AuthorAssociation::Member),
            "COLLABORATOR" => Some(AuthorAssociation::Collaborator),
            "CONTRIBUTOR" => Some(AuthorAssociation::Contributor),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            AuthorAssociation::Owner => "owner",
            AuthorAssociation::Member => "member",
            AuthorAssociation::Collaborator => "collaborator",
            AuthorAssociation::Contributor => "contributor",
        }
    }

    pub fn from_db(value: &str) -> Result<Self, ParseEnumError> {
        match value {
            "owner" => Ok(AuthorAssociation::Owner),
            "member" => Ok(AuthorAssociation::Member),
            "collaborator" => Ok(AuthorAssociation::Collaborator),
            "contributor" => Ok(AuthorAssociation::Contributor),
            _ => Err(ParseEnumError),
        }
    }
}

/// The combined result of the checks on a pull request's head commit.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum ThreadCheckStatus {
    Passing,
    Failing,
    Running,
}

impl ThreadCheckStatus {
    pub fn from_db(value: &str) -> Result<Self, ParseEnumError> {
        match value {
            "passing" => Ok(ThreadCheckStatus::Passing),
            "failing" => Ok(ThreadCheckStatus::Failing),
            "running" => Ok(ThreadCheckStatus::Running),
            _ => Err(ParseEnumError),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum SubjectType {
    Issue,
    PullRequest,
    Discussion,
    Release,
    Commit,
    CheckSuite,
    WorkflowRun,
    RepositoryVulnerabilityAlert,
    RepositoryDependabotAlertsThread,
    /// A security advisory, such as a privately reported vulnerability.
    RepositoryAdvisory,
    RepositoryInvitation,
    Other,
}

impl SubjectType {
    pub fn from_api(value: &str) -> Self {
        match value {
            "Issue" => SubjectType::Issue,
            "PullRequest" => SubjectType::PullRequest,
            "Discussion" => SubjectType::Discussion,
            "Release" => SubjectType::Release,
            "Commit" => SubjectType::Commit,
            "CheckSuite" => SubjectType::CheckSuite,
            "WorkflowRun" => SubjectType::WorkflowRun,
            "RepositoryVulnerabilityAlert" => SubjectType::RepositoryVulnerabilityAlert,
            "RepositoryDependabotAlertsThread" => SubjectType::RepositoryDependabotAlertsThread,
            "RepositoryAdvisory" => SubjectType::RepositoryAdvisory,
            "RepositoryInvitation" => SubjectType::RepositoryInvitation,
            _ => SubjectType::Other,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            SubjectType::Issue => "Issue",
            SubjectType::PullRequest => "PullRequest",
            SubjectType::Discussion => "Discussion",
            SubjectType::Release => "Release",
            SubjectType::Commit => "Commit",
            SubjectType::CheckSuite => "CheckSuite",
            SubjectType::WorkflowRun => "WorkflowRun",
            SubjectType::RepositoryVulnerabilityAlert => "RepositoryVulnerabilityAlert",
            SubjectType::RepositoryDependabotAlertsThread => "RepositoryDependabotAlertsThread",
            SubjectType::RepositoryAdvisory => "RepositoryAdvisory",
            SubjectType::RepositoryInvitation => "RepositoryInvitation",
            SubjectType::Other => "Other",
        }
    }
}

/// What the user had seen of a thread when they last read it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct NewSince {
    /// Items created after this time are new.
    pub time: String,
    /// The pull request's head commit id before the first push after `time`. Every commit after it in
    /// the timeline is new, because a commit made before `time` can be pushed later. `None` without
    /// such a push.
    pub head_oid: Option<String>,
}

/// A time the user asked to have a thread brought up again.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct ThreadReminder {
    pub due_at: String,
    /// The time has passed and the user has not opened the thread since.
    pub is_due: bool,
    /// When the app removes a reminder the user has seen. `None` until then.
    pub leaves_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct Thread {
    /// The notification that stands for the row: a pull request's own, else its oldest CI one.
    pub id: String,
    /// What stays the same while the row's notifications change: `owner/repo#number` for a pull
    /// request, else `id`.
    pub row_key: String,
    /// The notifications the row is made of: each one in the inbox, each bookmarked Done one, and
    /// each with a reminder. A search result that no list shows is made of all its stored ones.
    pub notification_ids: Vec<String>,
    /// Whether the row has a notification whose subscription can change. A pull request row has one
    /// only while its own notification is in the inbox.
    pub can_unsubscribe: bool,
    /// The workflows with a failure that still needs attention, newest first. Only a pull request
    /// row has any.
    pub failed_workflows: Vec<String>,
    /// GitHub holds the pull request's workflows until a maintainer approves them. Only an open pull
    /// request row that is not Done can have it.
    pub workflows_need_approval: bool,
    pub repo_full_name: String,
    pub org_login: String,
    /// Empty when no sync has seen the thread since the avatar column was added.
    pub org_avatar_url: String,
    pub repo_name: String,
    pub is_private: bool,
    pub subject_type: SubjectType,
    pub title: String,
    #[ts(type = "number | null")]
    pub number: Option<i64>,
    /// The `GHSA-...` id of a security advisory. `None` until the sync finds it, and for everything
    /// else.
    pub advisory_id: Option<String>,
    /// The workflow run a deployment review request is about, such as `Deploy #12`. `None` until the
    /// sync finds it, and for everything else.
    pub deployment_run: Option<String>,
    pub reason: String,
    pub owner_type: OwnerType,
    /// Uncleared attention items, in category order.
    pub attention: Vec<ThreadAttention>,
    /// Whether the signed-in user opened the issue, pull request, or discussion.
    pub is_author: bool,
    /// Whether this is a CI notification for a pull request the signed-in user opened, or, when the
    /// pull request is unknown, for one they are working on.
    pub is_from_viewer_pr: bool,
    /// How the workflow run of a CI notification with no pull request ended. `None` for every other
    /// row, and for a title the app can't read.
    pub ci_outcome: Option<CiRunOutcome>,
    /// Whether a bot (a GitHub App account) opened it.
    pub opened_by_bot: bool,
    /// `None` until an activity check reads it, and always for subject types other than issues and pull requests.
    pub subject_state: Option<SubjectState>,
    /// A pull request not yet ready for review, or an issue not yet ready to work on. Only an open one is a draft.
    pub is_draft: bool,
    /// Set only for a closed issue.
    pub close_reason: Option<CloseReason>,
    pub unread: bool,
    pub updated_at: String,
    /// GitHub's `updated_at` of the last notification that carried a real update. Lists sort by it.
    pub activity_at: String,
    /// The kinds of the real updates since the user last read the thread, newest first. Empty when the
    /// thread is read.
    pub updates: Vec<UpdateKind>,
    pub bookmarked: bool,
    /// The reminder that comes first among the row's notifications.
    pub reminder: Option<ThreadReminder>,
    /// GitHub's `ignored` for the thread, stored from the last subscription response.
    pub unsubscribed: bool,
    pub is_done: bool,
    /// Where the "New since you last read" divider belongs. `None` when the thread is read or was never read before.
    pub new_since: Option<NewSince>,
    /// A merged pull request whose head branch the app may offer to delete.
    pub branch_deletable: bool,
    /// Who opened it. `None` for a deleted account, a subject without an author, and until an
    /// activity check reads it.
    pub author_login: Option<String>,
    pub author_avatar_url: Option<String>,
    /// `None` when the author has no tie to the repository that earns a tag.
    pub author_association: Option<AuthorAssociation>,
    /// `None` when the pull request has no known check result, and for everything else.
    pub check_status: Option<ThreadCheckStatus>,
}

/// What a search of the stored threads answers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct ThreadSearch {
    /// The matching rows, the ones not Done first, then newest first.
    pub threads: Vec<Thread>,
    pub github: GithubSearch,
    /// The owners and repositories the typed text starts to name, to search inside one of them.
    pub suggestions: Vec<SearchLevel>,
}

/// An owner, or one of its repositories, that a search stays inside.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct SearchLevel {
    pub owner: String,
    /// `None` for all of the owner's repositories.
    pub repo: Option<String>,
}

/// Where the same search goes on GitHub.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct GithubSearch {
    pub url: String,
    /// `owner/repo#123` when the query names one item, which `url` opens. `None` for a text
    /// search.
    pub item: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct Account {
    #[ts(type = "number")]
    pub id: i64,
    pub login: String,
    pub avatar_url: String,
}

/// How the app started. `OutOfDate`: a newer GitThreads saved the data file, so the database stays closed and
/// the window asks for the latest version.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum LaunchState {
    Ready,
    OutOfDate,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum SessionStatus {
    SignedOut,
    SignedIn,
    TokenInvalid,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum AuthMethod {
    Pat,
    OAuth,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct Session {
    pub status: SessionStatus,
    pub account: Option<Account>,
    pub auth_method: Option<AuthMethod>,
    pub token_expires_at: Option<String>,
    pub mock_mode: bool,
}

impl Session {
    pub fn signed_out(mock_mode: bool) -> Self {
        Self {
            status: SessionStatus::SignedOut,
            account: None,
            auth_method: None,
            token_expires_at: None,
            mock_mode,
        }
    }
}

/// What `open_on_github` opens: a thread page placed at its first new comment, or
/// one attention item's page placed at that item's first event.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum LinkTarget {
    #[serde(rename_all = "camelCase")]
    Thread {
        new_since: Option<String>,
    },
    Item {
        category: AttentionCategory,
    },
}

/// What the user picked in the menu of a control that opens a page.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum LinkMenuChoice {
    Open,
    Copy,
}

/// The poller's state. A rate limit carries the time checking resumes, and Failing the time of
/// the next sync.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(tag = "state", rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum SyncState {
    Idle,
    Syncing,
    Offline,
    RateLimited {
        #[serde(rename = "resumeAt")]
        resume_at: String,
    },
    /// Syncs keep failing for a reason other than offline, a rate limit, or the saved sign-in.
    Failing {
        #[serde(rename = "retryAt")]
        retry_at: String,
    },
    /// The sign-in saved on the computer could not be read. No sync runs until the user asks.
    SignInUnreadable,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct SyncStatus {
    pub last_updated_at: Option<String>,
    /// Present while the first sync since sign-in is still loading the inbox: how many threads still
    /// wait for their first activity check before they show. `0` before the first listing arrives.
    pub first_sync_left: Option<u32>,
    #[serde(flatten)]
    pub state: SyncState,
}

impl SyncStatus {
    pub fn idle(last_updated_at: Option<String>, first_sync_left: Option<u32>) -> Self {
        Self {
            last_updated_at,
            first_sync_left,
            state: SyncState::Idle,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct Inbox {
    pub threads: Vec<Thread>,
    pub sync: SyncStatus,
    pub rate_limit_hold: Option<RateLimitHold>,
    pub queue_failing: QueueFailing,
}

/// GitHub is rate limiting the app: no request goes out until `resume_at`. It is the latest resume
/// time across the REST and GraphQL APIs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct RateLimitHold {
    pub resume_at: String,
}

impl RateLimitHold {
    pub fn new(resume_at: Timestamp) -> Self {
        Self {
            resume_at: rfc3339_secs(resume_at),
        }
    }
}

/// The app hid the main window (`visible: false`, a close to the tray) or showed it again. A
/// minimize or restore by the user is not reported here.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct WindowVisibility {
    pub visible: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct InboxChanged {
    pub source: InboxChangeSource,
}

impl InboxChanged {
    pub fn from_sync(source: InboxChangeSource) -> Self {
        Self { source }
    }

    pub fn from_import() -> Self {
        Self {
            source: InboxChangeSource::Import,
        }
    }

    pub fn from_user_action() -> Self {
        Self {
            source: InboxChangeSource::UserAction,
        }
    }
}

/// What changed the stored threads outside any triage command. `FirstSync` is a sync of an account
/// whose first sync since sign-in has not finished, which lasts until every thread had its first
/// activity check, and `Refresh` is the sync a Refresh press started;
/// the UI applies both at once instead of holding them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum InboxChangeSource {
    Sync,
    FirstSync,
    Refresh,
    Import,
    /// The user did something outside the triage commands that changed a thread, such as
    /// deleting a branch that made auto-done queue the pull request.
    UserAction,
}

/// A triage action, as the UI names it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum TriageKind {
    Done,
    Read,
    Unread,
    Unsubscribe,
    Subscribe,
    Bookmark,
    Unbookmark,
}

/// What a triage command returns: the rows of the ids it was given as they list now, with the
/// queued changes applied. A row that no longer lists (queued as done, or removed by a sync) is
/// named by its key in `removed_row_keys` instead, or by the given id when its thread is no longer
/// stored.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct ActionOutcome {
    pub threads: Vec<Thread>,
    pub removed_row_keys: Vec<String>,
}

/// What a clicked desktop alert pointed at. A thread alert names its thread; every other click
/// (summary alert, alert of another account, unreadable payload) is the summary.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum AlertTarget {
    Thread {
        thread_id: String,
        category: Option<AttentionCategory>,
    },
    /// A reminder alert. `thread_id` is `None` for the summary of several.
    Reminder {
        thread_id: Option<String>,
    },
    Summary,
}

/// The `alert-clicked` event: the user clicked a desktop alert.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct AlertClicked {
    pub target: AlertTarget,
}

/// The `queue-failing` event, and the state `get_inbox` starts from: the queued changes GitHub keeps
/// failing to apply. The queue keeps them and sends them again after each good sync. `kinds` names
/// the user's actions among them, and `auto_done` whether auto-done's Done is one. Both empty means
/// nothing is failing. `retry_at` is the next sync, when they are sent again; it is `None` when
/// nothing is failing or before the first good sync of the session.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct QueueFailing {
    pub kinds: Vec<TriageKind>,
    pub auto_done: bool,
    pub retry_at: Option<String>,
}

/// Why queued changes were not sent when `send_queued_actions` returned.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum UnsentCause {
    Offline,
    RateLimited,
    /// The saved sign-in could not be read. A rejected token ends the session instead.
    SignIn,
    /// GitHub refused the changes or did not answer in time, the worker stopped, or a local write
    /// failed.
    GithubTrouble,
}

/// The result of `send_queued_actions`: the entries still queued, and why they were not sent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct SendQueuedResult {
    pub remaining: u32,
    /// `None` when nothing is left.
    pub cause: Option<UnsentCause>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct TokenCheck {
    pub account: Account,
    pub same_account: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, thiserror::Error, TS)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum SignInError {
    #[error("the token is invalid")]
    Invalid,
    #[error("the token is not a classic personal access token")]
    NotClassic,
    /// Replace token was given the token the account already signs in with.
    #[error("the token is the one already saved")]
    SameToken,
    #[error("the token is missing scopes: {}", .missing.join(", "))]
    MissingScopes { missing: Vec<String> },
    #[error("the token has scopes the app does not use: {}", .extra.join(", "))]
    ExtraScopes { extra: Vec<String> },
    #[error("offline")]
    Offline,
    /// GitHub's rate limit stopped the request. `resume_at` (RFC 3339) is when GitHub accepts
    /// requests again.
    #[error("rate limited until {resume_at}")]
    RateLimited {
        #[serde(rename = "resumeAt")]
        resume_at: String,
    },
    /// GitHub answered with a `5xx` or with anything else the app does not expect. GitHub's
    /// message stays in Rust.
    #[error("GitHub had a problem")]
    ServerError,
    #[error("the session could not be saved")]
    Storage { cause: StorageCause },
    /// Another account is signed in. The user signs out first to switch. Both are logins.
    #[error("the credential is for {attempted}, and {signed_in} is signed in")]
    OtherAccount {
        signed_in: String,
        attempted: String,
    },
}

/// Why saving a signed-in session failed, as far as the app can tell.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum StorageCause {
    DiskFull,
    CredentialStore,
    Other,
}

/// Why `sign_out` or `erase_account_data` failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, thiserror::Error, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum SignOutError {
    /// The credential store refused to delete the saved sign-in, for example because the user
    /// denied the operating system's access prompt. Nothing changed.
    #[error("the saved sign-in could not be removed")]
    CredentialAccess,
    #[error("signing out failed")]
    Other,
}

/// What the user needs to approve a device sign-in. The `device_code` stays in Rust.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct DeviceCode {
    pub user_code: String,
    pub verification_uri: String,
}

/// What the app knows about its own updates: the running version, and a newer version that is
/// downloaded, verified, and waiting to be installed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct AppUpdate {
    pub current_version: String,
    pub ready: Option<ReadyUpdate>,
}

/// The stored news posts, newest first, with the last check of the running loop. `last_check`
/// is empty before the first check and when signed out.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct News {
    pub posts: Vec<NewsPost>,
    pub has_unseen: bool,
    pub last_check: Option<NewsCheck>,
}

/// The payload of `news-changed`, sent after every news check and after a backup import.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct NewsChanged {
    pub source: NewsChangeSource,
}

/// What changed the news posts. `Refresh` is a change the user asked for, with a Refresh press or a
/// backup import, which the UI applies at once instead of holding.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum NewsChangeSource {
    Schedule,
    Refresh,
}

/// The last news check, as RFC 3339 strings. `next_at` is when the next one runs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct NewsCheck {
    pub at: String,
    pub ok: bool,
    pub next_at: String,
}

/// The last good check of GitHub's status page. A failed check leaves it as it was.
/// `checked_at` is RFC 3339, the start of that check. `stale` is true once it is 15 minutes old,
/// when it no longer says what GitHub's state is now.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct GithubStatusCheck {
    pub status: GithubStatus,
    pub checked_at: String,
    pub stale: bool,
}

/// A downloaded version. `installs_on_quit` is false where installing would ask for a password
/// (a `.deb` install, a macOS app folder the user cannot write), so the UI offers
/// **Restart to update** only.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct ReadyUpdate {
    pub version: String,
    pub installs_on_quit: bool,
    /// RFC 3339. When a new version first waited to be installed; it does not restart when a
    /// newer version replaces the ready one, or when the app relaunches before installing.
    pub waiting_since: String,
}

/// Why `download_app_update` or `restart_to_update` failed. The reason goes to the log, never to the UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, thiserror::Error, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum AppUpdateError {
    /// Nothing is ready, or an install is already running.
    #[error("no new version is ready to install")]
    NotReady,
    /// The install did not finish: the user cancelled the administrator prompt, the disk is full,
    /// or the app runs from a read-only location.
    #[error("the new version could not be installed")]
    InstallFailed,
    /// The computer could not reach the server, so the download did not start.
    #[error("the computer is offline")]
    Offline,
    /// GitHub has no version newer than this one, or the app never looks for one.
    #[error("no newer version is available")]
    NoNewerVersion,
    /// The check or the download failed for a reason other than being offline.
    #[error("the new version could not be downloaded")]
    DownloadFailed,
}

/// Why a device sign-in ended without a session.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum DeviceSignInFailure {
    Denied,
    Expired,
    Disabled,
    Offline,
    /// GitHub's rate limit stopped the request. `resume_at` is RFC 3339.
    RateLimited {
        resume_at: String,
    },
    /// GitHub answered with a `5xx` or with anything else the app does not expect.
    ServerError,
    Storage {
        cause: StorageCause,
    },
    /// Another account is signed in. Both are logins.
    OtherAccount {
        signed_in: String,
        attempted: String,
    },
    /// GitHub granted scopes other than the ones requested. Revoking the app on GitHub clears them.
    ScopeMismatch,
    Other,
}

/// Payload of the `device-sign-in-failed` event.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct DeviceSignInFailed {
    pub reason: DeviceSignInFailure,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum ConversationKind {
    Issue,
    PullRequest,
    Discussion,
    Release,
    Commit,
    CiRun,
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum ConversationState {
    Open,
    Closed,
    Merged,
    Draft,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct ConversationAuthor {
    pub login: String,
    pub avatar_url: String,
    pub is_bot: bool,
    /// The author's tag on this entry. `None` when there is no tag to show, or the entry's source reports no association.
    pub association: Option<AuthorAssociation>,
}

/// The head branch of a merged or closed pull request, while the user can delete it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct ConversationBranch {
    pub name: String,
    pub ref_id: String,
    pub repo_name_with_owner: String,
}

/// Whether the current credential grants optional project access.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum ProjectScopeStatus {
    Unknown,
    Missing,
    Granted,
    WriteAccess,
}

impl ProjectScopeStatus {
    pub fn as_db(self) -> &'static str {
        match self {
            Self::Unknown => "unknown",
            Self::Missing => "missing",
            Self::Granted => "granted",
            Self::WriteAccess => "write_access",
        }
    }

    pub fn from_db(value: &str) -> Self {
        match value {
            "missing" => Self::Missing,
            "granted" => Self::Granted,
            "write_access" => Self::WriteAccess,
            "unknown" => Self::Unknown,
            other => panic!("unknown project scope status in database: {other}"),
        }
    }
}

/// Settings shown in the Permissions section.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct ReadProjectChangesSettings {
    pub enabled: bool,
    pub turned_off_by_app: bool,
    pub scope_status: ProjectScopeStatus,
}

/// Whether project events were included in a conversation query, or hidden with their count.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum ProjectEvents {
    Included,
    Hidden {
        #[ts(type = "number")]
        count: i64,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum EntryKind {
    Post,
    Comment,
    Review,
}

/// An issue or pull request a timeline event links to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct LinkedSubject {
    pub kind: LinkedSubjectKind,
    #[ts(type = "number")]
    pub number: i64,
    pub title: String,
    /// `owner/name`, set only when the subject lives in another repository.
    pub repository: Option<String>,
    pub url: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum LinkedSubjectKind {
    Issue,
    PullRequest,
}

/// A commit named by a timeline event.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct LinkedCommit {
    /// `owner/name`, set only when the commit lives in another repository.
    pub repository: Option<String>,
    pub abbreviated_oid: String,
    pub headline: String,
    pub url: String,
}

/// A Projects (v2) board named by a timeline event.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct LinkedProject {
    pub title: String,
    pub url: String,
}

/// A discussion a timeline event links to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct LinkedDiscussion {
    #[ts(type = "number")]
    pub number: i64,
    pub title: String,
    pub url: String,
}

/// How long a user was blocked, as GitHub's `UserBlockDuration`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum BlockDuration {
    OneDay,
    ThreeDays,
    OneWeek,
    OneMonth,
    Permanent,
}

/// Why a conversation was locked, as GitHub's `LockReason`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum LockReason {
    OffTopic,
    Resolved,
    Spam,
    TooHeated,
}

/// What closed an issue or pull request, as GitHub's `Closer` union. A closer GitHub does not name (a project, or a type added later) is `None` on the event.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum Closer {
    Commit { commit: LinkedCommit },
    PullRequest { pull_request: LinkedSubject },
}

/// Which side of a duplicate mark this conversation is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum DuplicateSide {
    /// This conversation was marked as a duplicate of `other`.
    Duplicate,
    /// `other` was marked as a duplicate of this conversation.
    Canonical,
}

/// How auto-merge will merge the pull request.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum AutoMergeMethod {
    Merge,
    Squash,
    Rebase,
}

/// What a timeline event records, with the data its line shows. The `event` key names the kind.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "event",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum EventKind {
    /// `commit` is the merge commit; `None` when GitHub returns none (the commit is gone). `ref_name` is the branch merged into; `None` when GitHub returns no name.
    Merged {
        commit: Option<LinkedCommit>,
        ref_name: Option<String>,
    },
    /// `close_reason` is set only on an issue's closed event. `closer` is `None` when nothing is named as the closer: a plain close, or a closer GitHub does not name. `duplicate_of` is `None` unless the issue was closed as a duplicate of a conversation GitHub returns.
    Closed {
        close_reason: Option<CloseReason>,
        closer: Option<Closer>,
        duplicate_of: Option<LinkedSubject>,
    },
    Reopened,
    /// `subject` is the requested reviewer's login or `org/team`; `None` when GitHub no longer returns the reviewer.
    ReviewRequested {
        subject: Option<String>,
    },
    /// `subject` is the assignee's login; `None` when GitHub no longer returns the assignee.
    Assigned {
        subject: Option<String>,
    },
    /// The head branch was force-pushed from `before_oid` to `after_oid` (abbreviated). Either is `None` when the commit is gone.
    HeadRefForcePushed {
        ref_name: Option<String>,
        before_oid: Option<String>,
        after_oid: Option<String>,
    },
    ReadyForReview,
    ConvertToDraft,
    /// Another issue or pull request was linked as closing, or will be closed by, this one.
    Connected {
        linked: LinkedSubject,
    },
    Disconnected {
        linked: LinkedSubject,
    },
    /// Another issue or pull request mentioned this one. `will_close_target` is true when the mention closes this conversation on merge.
    /// `source_state` is `None` while the source is open: its merge or close doesn't update this conversation, so a saved "open" could be wrong. `source_close_reason` is set only on a closed issue.
    CrossReferenced {
        source: LinkedSubject,
        source_state: Option<SubjectState>,
        source_close_reason: Option<CloseReason>,
        will_close_target: bool,
    },
    /// A commit mentioned this conversation.
    Referenced {
        commit: LinkedCommit,
        /// The GitHub account of the commit's author. `None` when the author's email matches no account.
        author: Option<ConversationAuthor>,
        /// The name in the commit's author line, shown when `author` is `None`.
        author_name: Option<String>,
    },
    /// The head branch was deleted.
    HeadRefDeleted {
        ref_name: String,
    },
    /// The deleted head branch was restored.
    HeadRefRestored {
        ref_name: String,
    },
    /// The conversation was locked to collaborators. `reason` is `None` when the locker gave none, or gave one GitHub added after this app was built.
    Locked {
        reason: Option<LockReason>,
    },
    Unlocked,
    /// The pull request was archived.
    Archived,
    Unarchived,
    /// Auto-merge was turned on. The actor is the user who turned it on.
    AutoMergeEnabled {
        method: AutoMergeMethod,
    },
    /// Auto-merge was turned off. `reason` is `None` when GitHub gives none.
    AutoMergeDisabled {
        reason: Option<String>,
    },
    /// The issue was moved here. `from_repository` is `owner/name`, or `None` when GitHub no longer returns the old repository.
    Transferred {
        from_repository: Option<String>,
    },
    Pinned,
    Unpinned,
    /// The item was added to a project.
    AddedToProject {
        project: LinkedProject,
    },
    /// The item was removed from a project.
    RemovedFromProject {
        project: LinkedProject,
    },
    /// The item's status field changed in a project.
    ProjectStatusChanged {
        project: LinkedProject,
        previous_status: String,
        status: String,
    },
    /// The issue was created from a draft item in a project.
    ConvertedFromDraft {
        project: LinkedProject,
    },
    /// `parent` was set as this issue's parent issue.
    ParentIssueAdded {
        parent: LinkedSubject,
    },
    /// `parent` stopped being this issue's parent issue.
    ParentIssueRemoved {
        parent: LinkedSubject,
    },
    /// `sub_issue` was added as a sub-issue of this issue.
    SubIssueAdded {
        sub_issue: LinkedSubject,
    },
    /// `sub_issue` stopped being a sub-issue of this issue.
    SubIssueRemoved {
        sub_issue: LinkedSubject,
    },
    /// The issue got an issue type.
    IssueTypeAdded {
        issue_type: String,
    },
    /// The issue lost its issue type.
    IssueTypeRemoved {
        issue_type: String,
    },
    /// The issue's type changed from `previous_issue_type` to `issue_type`.
    IssueTypeChanged {
        issue_type: String,
        previous_issue_type: String,
    },
    /// An issue field got a value. `value` is the date, number, or text, or the chosen options joined with a comma.
    IssueFieldAdded {
        field: String,
        value: String,
    },
    /// An issue field changed value. Each value reads as in `IssueFieldAdded`.
    IssueFieldChanged {
        field: String,
        /// `None` when the field had no value before.
        previous_value: Option<String>,
        /// `None` when the field has no value now.
        value: Option<String>,
    },
    /// An issue field lost its value.
    IssueFieldRemoved {
        field: String,
        /// The value the field held, read as in `IssueFieldAdded`. `None` when GitHub names none.
        value: Option<String>,
    },
    /// `blocking_issue` was marked as blocking this item.
    BlockedByAdded {
        blocking_issue: LinkedSubject,
    },
    /// `blocking_issue` stopped blocking this item.
    BlockedByRemoved {
        blocking_issue: LinkedSubject,
    },
    /// This item was marked as blocking `blocked_issue`.
    BlockingAdded {
        blocked_issue: LinkedSubject,
    },
    /// This item stopped blocking `blocked_issue`.
    BlockingRemoved {
        blocked_issue: LinkedSubject,
    },
    /// The issue was turned into a discussion.
    ConvertedToDiscussion {
        discussion: LinkedDiscussion,
    },
    /// A comment was deleted. `author` is the login of the comment's author; `None` when GitHub no longer returns the account.
    CommentDeleted {
        author: Option<String>,
    },
    /// The actor blocked `user` from the owner's repositories for `duration`.
    UserBlocked {
        user: String,
        duration: BlockDuration,
    },
    /// The pull request was deployed to `environment`, such as `Preview`.
    Deployed {
        environment: String,
    },
    /// A deployment of the pull request moved to `environment`.
    DeploymentEnvironmentChanged {
        environment: String,
    },
    /// The actor pinned the comment at `comment_url`.
    CommentPinned {
        comment_url: String,
    },
    /// The actor unpinned the comment at `comment_url`.
    CommentUnpinned {
        comment_url: String,
    },
    /// The pull request joined the merge queue. The actor is the user who queued it.
    AddedToMergeQueue,
    /// The pull request left the merge queue. `reason` is GitHub's text, such as the failed checks; `None` when GitHub gives none.
    RemovedFromMergeQueue {
        reason: Option<String>,
    },
    /// The pull request joined a stack. `stack_number` is `None` when GitHub gives none.
    AddedToStack {
        #[ts(type = "number | null")]
        stack_number: Option<i64>,
    },
    /// The pull request left a stack. `stack_number` is `None` when GitHub gives none.
    RemovedFromStack {
        #[ts(type = "number | null")]
        stack_number: Option<i64>,
    },
    /// The base branch was deleted. `ref_name` is `None` when GitHub gives no name.
    BaseRefDeleted {
        ref_name: Option<String>,
    },
    /// The base branch was force-pushed from `before_oid` to `after_oid` (abbreviated). Each is `None` when GitHub no longer returns it.
    BaseRefForcePushed {
        ref_name: Option<String>,
        before_oid: Option<String>,
        after_oid: Option<String>,
    },
    /// GitHub moved the pull request from `old_base` to `new_base`, for example after the old base was merged.
    AutomaticBaseChangeSucceeded {
        old_base: String,
        new_base: String,
    },
    /// GitHub could not move the pull request from `old_base` to `new_base`.
    AutomaticBaseChangeFailed {
        old_base: String,
        new_base: String,
    },
    /// Names the other conversation: this one is the duplicate of `other`, or `other` is a duplicate of this one (see `side`).
    MarkedAsDuplicate {
        side: DuplicateSide,
        other: LinkedSubject,
    },
    UnmarkedAsDuplicate {
        side: DuplicateSide,
        other: LinkedSubject,
    },
    Labeled {
        label: ConversationLabel,
    },
    Unlabeled {
        label: ConversationLabel,
    },
    Milestoned {
        title: String,
    },
    Demilestoned {
        title: String,
    },
    RenamedTitle {
        previous_title: String,
        current_title: String,
    },
    BaseRefChanged {
        previous_ref: String,
        current_ref: String,
    },
    /// `subject` is the former assignee's login; `None` when GitHub no longer returns the assignee.
    Unassigned {
        subject: Option<String>,
    },
    /// `subject` is the reviewer's login or `org/team`; `None` when GitHub no longer returns the reviewer.
    ReviewRequestRemoved {
        subject: Option<String>,
    },
    /// `review_author` is the login of the dismissed review's author, `review_url` links to that review, and `message` is the reason given. `stale_commit` is the commit whose push made the review stale; GitHub words that dismissal "stale review via <hash>".
    ReviewDismissed {
        review_author: Option<String>,
        review_url: Option<String>,
        stale_commit: Option<LinkedCommit>,
        message: Option<String>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum EventTag {
    Event,
}

/// How GitHub describes a minimized comment.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct Minimized {
    /// GitHub's `minimizedReason` string (for example `off-topic` or `low-quality`), kept as given so a reason GitHub adds later still shows. `None` when GitHub gives no reason.
    pub reason: Option<String>,
}

/// The last edit of a post, comment, or review.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct Edited {
    /// GitHub's node id of the post, comment, or review, which its past versions are fetched by.
    pub comment_id: String,
    pub at: String,
    /// The editor's login. `None` when GitHub no longer returns that account.
    pub by: Option<String>,
}

/// A post, comment, or review. `children` holds a review's comments (or a discussion comment's replies).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct ConversationEntry {
    #[serde(rename = "type")]
    #[ts(rename = "type")]
    pub kind: EntryKind,
    pub id: String,
    pub author: Option<ConversationAuthor>,
    pub created_at: String,
    #[ts(type = "string")]
    pub body_html: SanitizedHtml,
    pub review_state: Option<String>,
    /// The teams (`org/team`) a review was submitted on behalf of. Empty for every other entry.
    pub on_behalf_of: Vec<String>,
    /// The file a review comment is attached to.
    pub path: Option<String>,
    /// The diff hunk attached to a review comment.
    pub diff_hunk: Option<String>,
    /// The state a dismissed review had before it was dismissed, as GitHub's `PullRequestReviewState` (for example `CHANGES_REQUESTED`). `None` for every entry that is not a dismissed review, and for a dismissed review whose dismissal event is not in the fetched timeline.
    pub previous_review_state: Option<String>,
    /// Set when a maintainer minimized the comment or review on GitHub. `None` for an entry that is not minimized.
    pub minimized: Option<Minimized>,
    /// `None` for an entry whose text was never edited, and for a release or a commit message.
    pub edited: Option<Edited>,
    /// True when GitHub held more nested items than the query fetched.
    pub truncated: bool,
    pub children: Vec<ConversationItem>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct ConversationEvent {
    #[serde(rename = "type")]
    #[ts(rename = "type")]
    pub tag: EventTag,
    pub id: String,
    #[serde(flatten)]
    #[ts(flatten)]
    pub kind: EventKind,
    /// The login of who caused the event. `None` when GitHub no longer returns that account, or, for an auto-merge event, when neither the user who turned it on or off nor the actor is returned (GitHub turned auto-merge off itself).
    pub actor: Option<String>,
    pub actor_avatar_url: Option<String>,
    pub actor_is_bot: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum CommitTag {
    Commit,
}

/// A commit pushed to a pull request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct ConversationCommit {
    #[serde(rename = "type")]
    #[ts(rename = "type")]
    pub tag: CommitTag,
    pub id: String,
    /// The GitHub account of the commit's author. `None` when the author's email matches no account.
    pub author: Option<ConversationAuthor>,
    /// The name in the commit's author line, shown when `author` is `None`.
    pub author_name: Option<String>,
    pub abbreviated_oid: String,
    pub headline: String,
    pub url: String,
    /// The commit's committed date. GitHub does not expose when it was pushed.
    pub created_at: String,
    /// The combined check result of this commit. `None` when the commit has no checks.
    pub check_state: Option<CheckRollupState>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(untagged)]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum ConversationItem {
    Entry(ConversationEntry),
    Event(ConversationEvent),
    Commit(ConversationCommit),
}

impl ConversationItem {
    pub fn id(&self) -> &str {
        match self {
            Self::Entry(entry) => &entry.id,
            Self::Event(event) => &event.id,
            Self::Commit(commit) => &commit.id,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct ConversationLabel {
    pub name: String,
    /// The color the repository chose: six hex digits without `#`.
    pub color: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct Conversation {
    pub thread_id: String,
    pub kind: ConversationKind,
    pub title: String,
    #[ts(type = "number | null")]
    pub number: Option<i64>,
    pub state: Option<ConversationState>,
    /// Set only for a closed issue.
    pub close_reason: Option<CloseReason>,
    pub html_url: String,
    /// Empty for a kind that has no labels on GitHub, such as a release.
    pub labels: Vec<ConversationLabel>,
    pub items: Vec<ConversationItem>,
    pub branch: Option<ConversationBranch>,
    /// Set only when `kind` is `ciRun`.
    pub ci_run: Option<CiRun>,
    /// Present only on issue and pull request conversations.
    pub project_events: Option<ProjectEvents>,
    /// The replies that GitHub's timeline leaves out could not be loaded. Such a copy is never stored.
    pub replies_missing: bool,
    pub fetched_for_updated_at: String,
}

/// What `fetch_conversation` answers. `Unchanged` says the copy the webview holds is the current
/// one, so the conversation is not sent again.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum ConversationAnswer {
    Unchanged,
    Full { conversation: Box<Conversation> },
}

/// A job's outcome in GitHub's Actions API: the values of `conclusion` in GitHub's job schema.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum CiConclusion {
    Success,
    Failure,
    Neutral,
    Cancelled,
    Skipped,
    TimedOut,
    ActionRequired,
}

impl CiConclusion {
    const ALL: [Self; 7] = [
        Self::Success,
        Self::Failure,
        Self::Neutral,
        Self::Cancelled,
        Self::Skipped,
        Self::TimedOut,
        Self::ActionRequired,
    ];

    /// The `conclusion` value GitHub's Actions API uses.
    pub fn github_value(self) -> &'static str {
        match self {
            Self::Success => "success",
            Self::Failure => "failure",
            Self::Neutral => "neutral",
            Self::Cancelled => "cancelled",
            Self::Skipped => "skipped",
            Self::TimedOut => "timed_out",
            Self::ActionRequired => "action_required",
        }
    }

    /// The conclusion for a value from GitHub, or `None` for a value this app does not know.
    pub fn from_github_value(value: &str) -> Option<Self> {
        Self::ALL
            .into_iter()
            .find(|conclusion| conclusion.github_value() == value)
    }
}

/// A workflow run's outcome as a CI notification title names it. Each maps to one value of the
/// run's `conclusion`. It is apart from `CiConclusion` because a run can fail at startup, which a
/// job cannot.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum CiRunOutcome {
    Success,
    Failure,
    StartupFailure,
    Cancelled,
    Skipped,
}

impl CiRunOutcome {
    /// The run `conclusion` value GitHub's Actions API uses.
    pub fn github_value(self) -> &'static str {
        match self {
            Self::Success => "success",
            Self::Failure => "failure",
            Self::StartupFailure => "startup_failure",
            Self::Cancelled => "cancelled",
            Self::Skipped => "skipped",
        }
    }
}

/// What a CI notification resolves to: the workflow and branch from its title, and the run it
/// matched, when exactly one did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct CiRun {
    pub workflow_name: String,
    pub branch: String,
    pub outcome: CiRunOutcome,
    /// A github.com link to the repo's runs on this branch with this outcome, for when no run is
    /// shown.
    pub runs_url: String,
    pub result: CiRunResult,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum CiRunResult {
    Found(CiRunDetails),
    NoMatch,
    Ambiguous,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct CiRunDetails {
    #[ts(type = "number")]
    pub run_number: i64,
    pub html_url: String,
    pub head_sha: String,
    pub commit_headline: String,
    pub started_at: Option<String>,
    pub jobs: Vec<CiJob>,
    /// The job count GitHub reports. It exceeds `jobs.len()` when the run has more than one page.
    #[ts(type = "number")]
    pub total_jobs: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct CiJob {
    pub name: String,
    pub conclusion: Option<CiConclusion>,
    pub started_at: Option<String>,
    pub completed_at: Option<String>,
    pub html_url: String,
    /// The name of the first step that failed.
    pub failed_step: Option<String>,
}

/// The combined state of a pull request's head commit: GitHub's `StatusState`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum CheckRollupState {
    Error,
    Expected,
    Failure,
    Pending,
    Success,
    Unknown,
}

/// Where a check is in its run: GitHub's `CheckStatusState`, plus `Expected` for a check that the
/// base branch requires and nothing has reported yet.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum CheckStatus {
    Completed,
    Expected,
    InProgress,
    Pending,
    Queued,
    Requested,
    Waiting,
    Unknown,
}

/// How a finished check ended: GitHub's `CheckConclusionState`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum CheckConclusion {
    ActionRequired,
    Cancelled,
    Failure,
    Neutral,
    Skipped,
    Stale,
    StartupFailure,
    Success,
    TimedOut,
    Unknown,
}

/// One check on a pull request's head commit. A commit status maps `context` to `name` and
/// `createdAt` to `started_at`; `SUCCESS` is completed with a success, `FAILURE` and `ERROR` are
/// completed with a failure, and `PENDING` and `EXPECTED` have no conclusion. A required check that
/// has not reported has only a name.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct Check {
    pub name: String,
    /// The workflow of a GitHub Actions check. `None` for a third-party app or a commit status.
    pub workflow_name: Option<String>,
    /// The event that triggered the workflow run, such as `pull_request`.
    pub event: Option<String>,
    pub status: CheckStatus,
    /// `None` until the check completes.
    pub conclusion: Option<CheckConclusion>,
    pub started_at: Option<String>,
    pub completed_at: Option<String>,
    /// A github.com link to the check's details. `None` when GitHub gave none or it points
    /// elsewhere.
    pub url: Option<String>,
    pub is_required: bool,
}

/// An issue's or pull request's details, fetched on every call and never stored.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct ThreadDetails {
    /// One per reviewer, those who have reviewed first. Empty for an issue.
    pub reviewers: Vec<Reviewer>,
    pub assignees: Vec<Assignee>,
    /// `None` when the app didn't ask GitHub for them: Read project changes is off.
    pub projects: Option<Vec<ThreadProject>>,
    pub milestone: Option<ThreadMilestone>,
    /// The pull requests that close an issue, or the issues that a pull request closes.
    pub linked_items: Vec<LinkedItem>,
    /// `None` for an issue.
    pub branches: Option<ThreadBranches>,
}

/// A user, bot, or team asked to review a pull request, or who has reviewed it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct Reviewer {
    /// A user's login, or a team's name.
    pub name: String,
    /// `None` for a team without a picture.
    pub avatar_url: Option<String>,
    pub status: ReviewerStatus,
    /// Whether the awaited review was requested because they own the code.
    pub as_code_owner: bool,
}

/// Where a reviewer stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum ReviewerStatus {
    Awaiting,
    Approved,
    ChangesRequested,
    Commented,
}

/// Someone assigned to an issue or pull request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct Assignee {
    pub login: String,
    pub avatar_url: String,
}

/// A project that holds the issue or pull request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct ThreadProject {
    pub title: String,
    /// The item's value of the project's Status field.
    pub status: Option<String>,
    pub url: String,
}

/// The milestone of an issue or pull request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct ThreadMilestone {
    pub title: String,
    pub url: String,
}

/// An issue or pull request linked so that one closes the other.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct LinkedItem {
    pub state: SubjectState,
    pub is_draft: bool,
    /// Set only for a closed issue.
    pub close_reason: Option<CloseReason>,
    pub title: String,
    #[ts(type = "number")]
    pub number: i64,
    pub url: String,
}

/// One version of a post, comment, or review.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct CommentRevision {
    pub edited_at: String,
    /// The login of who wrote this version. `None` when GitHub no longer returns that account.
    pub editor: Option<String>,
    /// The whole text of this version, as Markdown. `None` when someone deleted the version on GitHub.
    pub text: Option<String>,
}

/// The versions of a post, comment, or review, fetched on every call and never stored.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct CommentRevisions {
    /// Newest first.
    pub revisions: Vec<CommentRevision>,
    /// Whether the last revision is the text as first posted. GitHub may not have kept it, and only the newest 100 versions are read.
    pub has_original: bool,
}

/// The branches of a pull request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct ThreadBranches {
    pub base: String,
    pub head: String,
}

/// A pull request's current check results, fetched on every call and never stored.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct PullRequestChecks {
    /// The rollup state. `None` when nothing has reported on the head commit. It leaves out expected
    /// checks.
    pub state: Option<CheckRollupState>,
    /// The full hash of the head commit, which `state` and `checks` belong to.
    pub head_ref_oid: String,
    /// Whether GitHub reports that the pull request has merge conflicts.
    pub merge_conflicts: bool,
    /// Whether auto-merge was turned on for this open pull request itself. In a stack, each entry
    /// says whether auto-merge covers it.
    pub auto_merge: bool,
    /// The first 100 reported checks, then the required ones that have not reported.
    pub checks: Vec<Check>,
    /// How many checks the pull request has, which exceeds `checks` past 100.
    #[ts(type = "number")]
    pub total_count: i64,
    /// The pull request's checks page on github.com.
    pub checks_url: String,
    /// Whether the pull request changed after its saved conversation was read. The saved copy is
    /// dropped then, so the next conversation fetch asks GitHub.
    pub conversation_outdated: bool,
    /// The stack the pull request belongs to. `None` when it is in no stack or GitHub refused to
    /// show it.
    pub stack: Option<PullRequestStack>,
}

/// A chain of pull requests in one repository, each built on the one below it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct PullRequestStack {
    #[ts(type = "number")]
    pub number: i64,
    /// The stack's page on github.com.
    pub url: String,
    /// The branch the whole stack merges into.
    pub base_ref_name: String,
    /// Top of the stack first.
    pub entries: Vec<StackEntry>,
}

/// One pull request of a stack.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct StackEntry {
    #[ts(type = "number")]
    pub number: i64,
    pub title: String,
    /// The pull request's page on github.com.
    pub url: String,
    pub head_ref_name: String,
    pub state: SubjectState,
    /// Set only while the pull request is open.
    pub is_draft: bool,
    /// The combined result of the head commit's checks. `None` on a merged or closed pull request
    /// and when nothing has reported.
    pub check_status: Option<ThreadCheckStatus>,
    /// Whether this is the pull request whose checks were read.
    pub is_current: bool,
    /// Whether this open pull request is ready for review but can't merge, because one below it in
    /// the stack is a draft. `false` doesn't mean that it can merge.
    pub blocked_by_draft: bool,
    /// Whether auto-merge covers this open pull request, turned on for it or for one above it.
    pub auto_merge: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, thiserror::Error, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum ConversationError {
    #[error("offline")]
    Offline,
    #[error("not found")]
    NotFound,
    /// GitHub answered `403`. GitHub's message stays in Rust.
    #[error("GitHub denied access")]
    Forbidden,
    /// GitHub's rate limit stopped the request. `resume_at` (RFC 3339) is when GitHub accepts
    /// requests again, or a 60-second guess when GitHub gave no time.
    #[error("rate limited until {resume_at}")]
    RateLimited {
        #[serde(rename = "resumeAt")]
        resume_at: String,
    },
    /// An org turned on OAuth App access restrictions and has not approved the app. `org` is the
    /// org's login when GitHub's message names one.
    #[error("the organization has not approved the app")]
    Restricted { org: Option<String> },
    /// The thread, or the account it belongs to, is gone from the local data. The inbox update that
    /// removed it is on its way to the webview, so the UI shows no error for this.
    #[error("the thread is no longer in the inbox")]
    Gone,
    /// The session ended (a rejected token or a sign-out); the app shows the sign-in screen, so the
    /// UI shows no error.
    #[error("the session ended")]
    SessionEnded,
    /// GitHub failed on its side: a `5xx`, or an untyped GraphQL error such as a query that timed
    /// out. It often passes on its own, so the webview fetches again by itself a few times.
    #[error("GitHub had a server error")]
    ServerError,
    /// The sign-in saved on the computer could not be read.
    #[error("the saved sign-in could not be read")]
    SignInUnreadable,
    #[error("{message}")]
    Other { message: String },
}

/// Why a branch could not be deleted. `pull_request_url` backs the "View pull request" link.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, thiserror::Error, TS)]
#[serde(rename_all = "camelCase")]
#[error("{failure}")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct DeleteBranchError {
    pub failure: DeleteBranchFailure,
    pub pull_request_url: String,
}

/// Why a branch stays. Every sentence for it lives in the webview's copy catalog.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum BranchRefusal {
    NotAPullRequest,
    /// The pull request is open, or was reopened after the app showed it as closed.
    StillOpen,
    /// A bulk run met a pull request that wasn't merged.
    NotMerged,
    /// The branch no longer exists.
    BranchGone,
    NewCommits,
    DefaultBranch,
    /// A branch protection rule or ruleset forbids deleting it.
    Protected,
    /// The viewer can't push to the repository the branch is in, such as a contributor's fork.
    NoAccess,
    NoPullRequest,
    /// The organization limits OAuth apps and has not approved this one, and the user signed in
    /// through the app's own sign-in. `org` is the organization's login when GitHub named one.
    OrgBlocked {
        org: Option<String>,
    },
    /// GitHub refused the deletion and said why, in its own words.
    GithubDenied {
        message: String,
    },
}

impl std::fmt::Display for BranchRefusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::GithubDenied { message } => f.write_str(message),
            other => write!(f, "{other:?}"),
        }
    }
}

/// What stopped the deletion. `Request` nests the `ConversationError` under `error`, because that
/// enum is itself tagged on `kind`. `Refused` nests the refusal under `reason` for the same reason.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, thiserror::Error, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum DeleteBranchFailure {
    /// A rule kept the branch, or GitHub refused the deletion.
    #[error("{reason}")]
    Refused { reason: BranchRefusal },
    #[error("{error}")]
    Request { error: ConversationError },
}

/// What a bulk branch deletion did, by thread id. Every id passed in appears in exactly one list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct DeleteBranchesSummary {
    /// Branches this run deleted.
    pub deleted: Vec<String>,
    /// Branches that were already gone, so nothing was deleted.
    pub already_gone: Vec<String>,
    /// Branches that stay, each with why. The run moved on after each.
    pub refused: Vec<RefusedBranch>,
    /// Pull requests whose thread left the inbox during the run. They have no result and are not
    /// part of the run's total.
    pub skipped: Vec<String>,
    /// The error that ended the run early, which every further request would hit too. `None` when
    /// the run went through every id.
    pub stopped: Option<ConversationError>,
    /// Ids with no outcome because the run stopped, including the one that hit the error.
    pub not_tried: Vec<String>,
}

/// A branch a bulk deletion left in place, with where it lives for a results table. `branch` is
/// `None` when the run never learned the name.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct RefusedBranch {
    pub thread_id: String,
    pub owner: String,
    pub repo: String,
    pub branch: Option<String>,
    pub reason: BranchRefusal,
}

/// The `delete-branches-progress` event: one pull request of a bulk run is finished.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum DeleteBranchProgress {
    Deleted {
        thread_id: String,
    },
    AlreadyGone {
        thread_id: String,
    },
    Refused {
        refused: RefusedBranch,
    },
    /// The thread left the inbox during the run.
    Skipped {
        thread_id: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ParseEnumError;

impl std::fmt::Display for ParseEnumError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("unknown enum value")
    }
}

impl std::error::Error for ParseEnumError {}

#[cfg(test)]
mod tests {
    use super::*;

    const SUBJECT_TYPES: [SubjectType; 12] = [
        SubjectType::RepositoryAdvisory,
        SubjectType::Issue,
        SubjectType::PullRequest,
        SubjectType::Discussion,
        SubjectType::Release,
        SubjectType::Commit,
        SubjectType::CheckSuite,
        SubjectType::WorkflowRun,
        SubjectType::RepositoryVulnerabilityAlert,
        SubjectType::RepositoryDependabotAlertsThread,
        SubjectType::RepositoryInvitation,
        SubjectType::Other,
    ];

    #[test]
    fn should_match_serde_values_and_string_helpers() {
        for category in AttentionCategory::ALL {
            let json = serde_json::to_string(&category).unwrap();
            assert_eq!(json, format!("\"{}\"", category.as_str()));
            assert_eq!(category.as_str().parse::<AttentionCategory>(), Ok(category));
        }
        for subject_type in SUBJECT_TYPES {
            let json = serde_json::to_string(&subject_type).unwrap();
            assert_eq!(json, format!("\"{}\"", subject_type.as_str()));
            assert_eq!(SubjectType::from_api(subject_type.as_str()), subject_type);
        }
    }

    #[test]
    fn should_reject_unknown_category_strings() {
        assert_eq!("nope".parse::<AttentionCategory>(), Err(ParseEnumError));
    }

    #[test]
    fn should_round_trip_stored_owner_type_state_and_close_reason() {
        for owner_type in [OwnerType::User, OwnerType::Organization] {
            assert_eq!(OwnerType::from_db(owner_type.as_str()), Ok(owner_type));
            assert_eq!(OwnerType::from_api(owner_type.as_str()), owner_type);
        }
        for state in [
            SubjectState::Open,
            SubjectState::Closed,
            SubjectState::Merged,
        ] {
            let json = serde_json::to_string(&state).unwrap();
            assert_eq!(json, format!("\"{}\"", state.as_str()));
            assert_eq!(SubjectState::from_db(state.as_str()), Ok(state));
        }
        for reason in [
            CloseReason::Completed,
            CloseReason::NotPlanned,
            CloseReason::Duplicate,
        ] {
            let json = serde_json::to_string(&reason).unwrap();
            assert_eq!(json, format!("\"{}\"", reason.as_str()));
            assert_eq!(CloseReason::from_db(reason.as_str()), Ok(reason));
        }
        assert_eq!(OwnerType::from_db("organization"), Err(ParseEnumError));
    }

    #[test]
    fn should_tag_only_an_author_with_a_tie_to_the_repository() {
        let cases = [
            ("OWNER", Some(AuthorAssociation::Owner)),
            ("MEMBER", Some(AuthorAssociation::Member)),
            ("COLLABORATOR", Some(AuthorAssociation::Collaborator)),
            ("CONTRIBUTOR", Some(AuthorAssociation::Contributor)),
            ("FIRST_TIME_CONTRIBUTOR", None),
            ("FIRST_TIMER", None),
            ("MANNEQUIN", None),
            ("NONE", None),
        ];
        for (value, expected) in cases {
            assert_eq!(AuthorAssociation::from_api(value), expected, "{value}");
        }
    }

    #[test]
    fn should_validate_a_bot_login() {
        let cases = [
            (" Dependabot[bot] ", Some("dependabot")),
            ("renovate", Some("renovate")),
            ("github-actions", Some("github-actions")),
            ("", None),
            ("   ", None),
            ("[bot]", None),
            ("my bot", None),
            ("bot_1", None),
            ("a/b", None),
            ("dependabot[bot][bot]", None),
        ];
        for (input, expected) in cases {
            assert_eq!(
                validate_bot_login(input).ok().as_deref(),
                expected,
                "{input:?}"
            );
        }
    }

    #[test]
    fn should_map_unknown_subject_type_to_other() {
        assert_eq!(SubjectType::from_api("Weird"), SubjectType::Other);
    }

    /// The canonical JSON of a rule holding these conditions, or nothing when it is refused.
    fn canonical_rule(conditions: &str) -> Option<String> {
        let json = format!(r#"{{"match":"all","conditions":[{conditions}]}}"#);
        let document = serde_json::from_str(&json).ok()?;
        CanonicalAutoDoneFilter::new(document)
            .ok()
            .map(|filter| filter.to_json())
    }

    const PEOPLE: &str = r#"{"field":"author","op":"any","values":[{"group":"people"}]}"#;
    const BOTH_TYPES: &str = r#"{"field":"type","op":"any","values":["issue","pull-request"]}"#;

    #[test]
    fn should_accept_only_a_well_formed_auto_done_rule_that_names_types_and_authors_and_narrows() {
        let valid = [
            r#"{"field":"label","op":"any","values":["stale"]}"#,
            r#"{"field":"repository","op":"any","values":[{"repo":"o/r.js"},{"owner":"o"}]}"#,
            r#"{"field":"status","op":"any","values":["new"]}"#,
            r#"{"field":"status","op":"any","values":["new","merged","closed"]}"#,
            r#"{"field":"label","op":"any","values":["a"]},{"field":"label","op":"none","values":["b"]}"#,
            r#"{"field":"label","op":"any","values":["a"]},{"field":"author","op":"none","values":[{"person":"mona_corp"},{"bot":"renovate"}]}"#,
        ];
        for narrowing in valid {
            let conditions = format!("{PEOPLE},{BOTH_TYPES},{narrowing}");
            assert!(canonical_rule(&conditions).is_some(), "{conditions}");
        }
        let one_type = r#"{"field":"type","op":"any","values":["issue"]}"#;
        assert!(canonical_rule(&format!("{PEOPLE},{one_type}")).is_some());

        // Each is added to a rule that is otherwise valid.
        let invalid = [
            r#"{"field":"label","op":"any","values":[]}"#,
            r#"{"field":"label","op":"any","values":["  "]}"#,
            r#"{"field":"type","op":"any","values":["issue"]}"#,
            r#"{"field":"status","op":"any","values":["new"]},{"field":"status","op":"any","values":["open"]}"#,
            r#"{"field":"repository","op":"any","values":[{"owner":"a"}]},{"field":"repository","op":"none","values":[{"owner":"b"}]}"#,
            r#"{"field":"author","op":"any","values":[{"group":"you"}]}"#,
            r#"{"field":"author","op":"none","values":[{"group":"bots"}]}"#,
            r#"{"field":"author","op":"none","values":[{"person":"a b"}]}"#,
            r#"{"field":"author","op":"none","values":[{"bot":"my_bot"}]}"#,
            r#"{"field":"repository","op":"any","values":[{"repo":"owner"}]}"#,
            r#"{"field":"repository","op":"any","values":[{"repo":"o/r/x"}]}"#,
            r#"{"field":"repository","op":"any","values":[{"owner":".."}]}"#,
            r#"{"field":"type","op":"none","values":["issue"]}"#,
            r#"{"field":"status","op":"any","values":["reopened"]}"#,
            r#"{"field":"title","op":"any","values":["x"]}"#,
            r#"{"field":"label","op":"any","values":["a"],"extra":1}"#,
            r#"{"field":"author","op":"none","values":[{"bot":"a"}],"extra":1}"#,
            r#"{"field":"author","op":"none","values":[{"bot":"a","person":"b"}]}"#,
        ];
        for extra in invalid {
            let conditions = format!(
                r#"{PEOPLE},{BOTH_TYPES},{{"field":"label","op":"any","values":["x"]}},{extra}"#
            );
            assert_eq!(canonical_rule(&conditions), None, "{extra}");
        }

        let label = r#"{"field":"label","op":"any","values":["x"]}"#;
        assert_eq!(canonical_rule(&format!("{BOTH_TYPES},{label}")), None);
        assert_eq!(canonical_rule(&format!("{PEOPLE},{label}")), None);
        let only_excluded = r#"{"field":"author","op":"none","values":[{"bot":"a"}]}"#;
        assert_eq!(
            canonical_rule(&format!("{only_excluded},{BOTH_TYPES},{label}")),
            None
        );

        let not_narrowing = [
            r#"{"field":"label","op":"none","values":["a"]}"#,
            r#"{"field":"repository","op":"none","values":[{"owner":"o"}]}"#,
            r#"{"field":"author","op":"none","values":[{"bot":"a"}]}"#,
            r#"{"field":"status","op":"any","values":["new","open","draft","merged","closed"]}"#,
        ];
        assert_eq!(canonical_rule(&format!("{PEOPLE},{BOTH_TYPES}")), None);
        for extra in not_narrowing {
            let conditions = format!("{PEOPLE},{BOTH_TYPES},{extra}");
            assert_eq!(canonical_rule(&conditions), None, "{extra}");
        }

        let extra_top_level = format!(
            r#"{{"match":"all","conditions":[{PEOPLE},{{"field":"type","op":"any","values":["issue"]}}],"extra":1}}"#
        );
        assert!(serde_json::from_str::<AutoDoneFilterConditions>(&extra_top_level).is_err());
    }

    #[test]
    fn should_give_equal_auto_done_rules_identical_json() {
        let messy = r#"
            {"field":"status","op":"any","values":["merged","new","merged"]},
            {"field":"label","op":"none","values":["Wontfix"]},
            {"field":"type","op":"any","values":["pull-request","issue"]},
            {"field":"label","op":"any","values":[" Über ","deps","über"]},
            {"field":"repository","op":"any","values":[{"owner":"Zed"},{"repo":"Octo/App"}]},
            {"field":"author","op":"none","values":[{"bot":"Renovate[bot]"},{"person":" Mona_Corp "}]},
            {"field":"author","op":"any","values":[{"bot":"dependabot"},{"person":"Hubot"},{"group":"people"},{"group":"you"}]},
            {"field":"label","op":"any","values":["b"]},
            {"field":"label","op":"any","values":["B"]}
        "#;
        let canonical = concat!(
            r#"{"match":"all","conditions":["#,
            r#"{"field":"author","op":"any","values":[{"group":"you"},{"group":"people"},{"person":"hubot"},{"bot":"dependabot"}]},"#,
            r#"{"field":"author","op":"none","values":[{"person":"mona_corp"},{"bot":"renovate"}]},"#,
            r#"{"field":"label","op":"any","values":["b"]},"#,
            r#"{"field":"label","op":"any","values":["deps","über"]},"#,
            r#"{"field":"label","op":"none","values":["wontfix"]},"#,
            r#"{"field":"repository","op":"any","values":[{"repo":"octo/app"},{"owner":"zed"}]},"#,
            r#"{"field":"type","op":"any","values":["issue","pull-request"]},"#,
            r#"{"field":"status","op":"any","values":["new","merged"]}"#,
            r#"]}"#,
        );
        assert_eq!(canonical_rule(messy).as_deref(), Some(canonical));
        let again = CanonicalAutoDoneFilter::new(serde_json::from_str(canonical).unwrap()).unwrap();
        assert_eq!(again.to_json(), canonical);
    }

    #[test]
    fn should_agree_with_the_form_on_which_auto_done_rules_are_complete() {
        let fixture: serde_json::Value =
            serde_json::from_str(include_str!("../../src/test/auto-done-rules-fixture.json"))
                .unwrap();
        for (list, complete) in [("valid", true), ("refused", false)] {
            for document in fixture[list].as_array().unwrap() {
                let parsed = serde_json::from_value(document.clone()).unwrap();
                assert_eq!(
                    CanonicalAutoDoneFilter::new(parsed).is_ok(),
                    complete,
                    "{document}"
                );
            }
        }
    }
}
