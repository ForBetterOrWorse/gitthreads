use std::sync::Mutex;

use jiff::{SignedDuration, Timestamp};
use secrecy::SecretString;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use super::head_branch::{HeadBranchFields, can_push};
use super::limits::{
    Api, RequestError, classify, explicit_resume_at, fallback_resume_at, headers_signal_rate_limit,
    mentions_rate_limit,
};
use super::{GitHubClient, body_message, decode_text, decode_value, read_response, record_failure};
use crate::classify::attention::is_after;
use crate::classify::{ActivityEvent, ActivityFacts, HeadCommit, ReviewState, StateChange};
use crate::diagnostics::event::{Api as LoggedApi, GqlErrorType};
use crate::dto::{
    AuthorAssociation, CloseReason, SubjectState, ThreadCheckStatus, normalize_bot_login,
};

/// The page fragments of an issue's and a pull request's timeline, shared by the first read and the
/// earlier pages.
const ISSUE_TIMELINE_PAGES: &str = concat!(
    include_str!("queries/IssueTimelinePage.graphql"),
    "\n",
    include_str!("queries/PullRequestTimelinePage.graphql"),
);
const DISCUSSION_COMMENT_PAGE: &str = include_str!("queries/DiscussionCommentPage.graphql");
const ISSUE_ACTIVITY_FIELDS: &str = concat!(
    include_str!("queries/IssueActivityFields.graphql"),
    "\n",
    include_str!("queries/IssueTimelinePage.graphql"),
    "\n",
    include_str!("queries/PullRequestTimelinePage.graphql"),
);
const DISCUSSION_ACTIVITY_FIELDS: &str = concat!(
    include_str!("queries/DiscussionActivityFields.graphql"),
    "\n",
    include_str!("queries/DiscussionCommentPage.graphql"),
);
/// The timeline item types the activity check reads. `IssueActivityFields.graphql` lists the same.
const ISSUE_TIMELINE_TYPES: &str = "ISSUE_COMMENT, ASSIGNED_EVENT, CLOSED_EVENT, REOPENED_EVENT";
const PULL_REQUEST_TIMELINE_TYPES: &str = "ISSUE_COMMENT, PULL_REQUEST_REVIEW, REVIEW_REQUESTED_EVENT, ASSIGNED_EVENT, MERGED_EVENT, CLOSED_EVENT, REOPENED_EVENT";
/// Top-level items per earlier page of a full check.
const EARLIER_PAGE_ITEMS: usize = 50;
/// The most earlier pages a full check reads per thread, after its first window. With the first
/// window, a check reads back at most 225 timeline items or 210 discussion comments.
const MAX_EARLIER_PAGES: usize = 4;
const ISSUE_STATE_FIELDS: &str = include_str!("queries/IssueStateFields.graphql");
const DISCUSSION_STATE_FIELDS: &str = include_str!("queries/DiscussionStateFields.graphql");
const ISSUE_BRANCH_FIELDS: &str = include_str!("queries/IssueBranchFields.graphql");
const PULL_REQUEST_CHECK_STATUS_FIELDS: &str =
    include_str!("queries/PullRequestCheckStatusFields.graphql");
const COMMIT_PULL_REQUEST_FIELDS: &str = include_str!("queries/CommitPullRequestFields.graphql");
const COMMIT_PULL_REQUESTS: &str = concat!(
    include_str!("queries/CommitPullRequests.graphql"),
    "\n",
    include_str!("queries/CommitPullRequestFields.graphql"),
);
/// The most pull requests `BranchPullRequestsBatch` reads per branch.
const BRANCH_PAGE: usize = 10;
const FIND_DISCUSSION: &str = include_str!("queries/FindDiscussion.graphql");
const ISSUE_CONVERSATION: &str = include_str!("queries/IssueConversation.graphql");
const PULL_REQUEST_CONVERSATION: &str = include_str!("queries/PullRequestConversation.graphql");
pub const COMMENT_REVISIONS: &str = include_str!("queries/CommentRevisions.graphql");
pub const PULL_REQUEST_REVIEW_THREADS: &str =
    include_str!("queries/PullRequestReviewThreads.graphql");
const PROJECT_EVENT_FIELDS: &str = include_str!("queries/ProjectEventFields.graphql");
pub const DISCUSSION_CONVERSATION: &str = include_str!("queries/DiscussionConversation.graphql");
pub const COMMIT_CONVERSATION: &str = include_str!("queries/CommitConversation.graphql");
const PULL_REQUEST_CHECKS: &str = include_str!("queries/PullRequestChecks.graphql");
pub const PULL_REQUEST_HEAD: &str = include_str!("queries/PullRequestHead.graphql");
pub const DELETE_REF: &str = include_str!("queries/DeleteRef.graphql");
const ISSUE_DETAILS: &str = include_str!("queries/IssueDetails.graphql");
const PULL_REQUEST_DETAILS: &str = include_str!("queries/PullRequestDetails.graphql");

/// Project timeline types, which `PROJECT_EVENT_FIELDS` reads. Every field on them needs the
/// `read:project` scope, so the conversation queries include them only for the Read project
/// changes setting. Without them, the queries still count them, which needs no extra scope.
const PROJECT_EVENT_TYPES: &str =
    "ADDED_TO_PROJECT_V2_EVENT REMOVED_FROM_PROJECT_V2_EVENT PROJECT_V2_ITEM_STATUS_CHANGED_EVENT";
/// Issues only: a pull request's timeline has no `ConvertedFromDraftEvent`.
const CONVERTED_FROM_DRAFT_TYPE: &str = "CONVERTED_FROM_DRAFT_EVENT";
const CONVERTED_FROM_DRAFT_FIELDS: &str =
    include_str!("queries/ConvertedFromDraftEventFields.graphql");
const TYPES_MARKER: &str = "# PROJECT_EVENT_TYPES";
const FIELDS_MARKER: &str = "# PROJECT_EVENT_FIELDS";

pub fn issue_conversation_query(include_project_events: bool) -> String {
    let types = format!("{PROJECT_EVENT_TYPES} {CONVERTED_FROM_DRAFT_TYPE}");
    let fields = format!("{PROJECT_EVENT_FIELDS}{CONVERTED_FROM_DRAFT_FIELDS}");
    with_project_part(ISSUE_CONVERSATION, include_project_events, &types, &fields)
}

pub fn pull_request_conversation_query(include_project_events: bool) -> String {
    with_project_part(
        PULL_REQUEST_CONVERSATION,
        include_project_events,
        PROJECT_EVENT_TYPES,
        PROJECT_EVENT_FIELDS,
    )
}

/// The query for a pull request's checks. `include_stack` leaves the stack out for a sign-in that
/// may not read it, because GitHub refuses the whole query over one field a scope doesn't cover.
pub(crate) fn pull_request_checks_query(include_stack: bool) -> String {
    if include_stack {
        return PULL_REQUEST_CHECKS.to_owned();
    }
    without_part(PULL_REQUEST_CHECKS, "# STACK_START", "# STACK_END")
}

/// The query for an issue's details. `include_projects` adds the project fields, which need the
/// `read:project` scope.
pub(crate) fn issue_details_query(include_projects: bool) -> String {
    details_query(ISSUE_DETAILS, include_projects)
}

/// Like `issue_details_query`, for a pull request.
pub(crate) fn pull_request_details_query(include_projects: bool) -> String {
    details_query(PULL_REQUEST_DETAILS, include_projects)
}

fn details_query(query: &str, include_projects: bool) -> String {
    if include_projects {
        return query.to_owned();
    }
    without_part(query, "# PROJECTS_START", "# PROJECTS_END")
}

/// The query with everything from the `start` marker through the `end` marker taken out.
fn without_part(query: &str, start: &str, end: &str) -> String {
    let (before, rest) = query
        .split_once(start)
        .expect("the query marks where the optional part starts");
    let (_, after) = rest
        .split_once(end)
        .expect("the query marks where the optional part ends");
    format!("{before}{after}")
}

fn with_project_part(query: &str, include: bool, types: &str, fields: &str) -> String {
    assert!(
        query.contains(TYPES_MARKER) && query.contains(FIELDS_MARKER),
        "a conversation query lost its project event markers"
    );
    if !include {
        return query.to_owned();
    }
    query
        .replace(TYPES_MARKER, types)
        .replace(FIELDS_MARKER, fields)
}

/// GitHub resets the GraphQL budget hourly, so an observation older than this no longer applies.
const BUDGET_WINDOW_MINUTES: i64 = 60;

/// The last `rateLimit.remaining` a GraphQL response reported.
#[derive(Debug, Default)]
pub struct GraphqlBudget {
    observed: Mutex<Option<(i64, Timestamp)>>,
}

impl GraphqlBudget {
    pub fn record(&self, remaining: i64) {
        *self
            .observed
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) =
            Some((remaining, Timestamp::now()));
    }

    pub fn remaining(&self) -> Option<i64> {
        let observed = *self
            .observed
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        observed
            .filter(|(_, at)| {
                Timestamp::now() - *at < SignedDuration::from_mins(BUDGET_WINDOW_MINUTES)
            })
            .map(|(remaining, _)| remaining)
    }
}

#[derive(Deserialize)]
struct Envelope {
    data: Option<Value>,
    errors: Option<Vec<GraphQlError>>,
}

#[derive(Deserialize)]
struct GraphQlError {
    message: String,
    #[serde(rename = "type")]
    kind: Option<String>,
    locations: Option<Vec<GraphQlLocation>>,
    /// Response keys from the root to the failed field. List indices are numbers.
    path: Option<Vec<Value>>,
}

#[derive(Deserialize)]
struct GraphQlLocation {
    line: u32,
}

impl GraphQlError {
    fn root_key(&self) -> Option<&str> {
        self.path.as_ref()?.first()?.as_str()
    }
}

/// A GraphQL response that passed the transport, status, and rate-limit checks.
struct GraphQlResponse {
    data: Option<Value>,
    errors: Vec<GraphQlError>,
}

fn unexpected_body() -> RequestError {
    RequestError::Http {
        status: 200,
        message: "unexpected response body".to_owned(),
    }
}

/// Maps a non-empty list of errors from an answer that is not a rate limit.
fn map_errors(errors: Vec<GraphQlError>) -> RequestError {
    if let Some(error) = errors
        .iter()
        .find(|error| error.kind.as_deref() == Some("FORBIDDEN"))
    {
        return RequestError::Forbidden(error.message.clone());
    }
    if errors
        .iter()
        .all(|error| error.kind.as_deref() == Some("NOT_FOUND"))
    {
        return RequestError::NotFound;
    }
    // A missing scope fails every retry, so it classifies the response whatever comes with it.
    let error_type = |error: &GraphQlError| match error.kind.as_deref() {
        Some("INSUFFICIENT_SCOPES") => GqlErrorType::InsufficientScopes,
        Some(_) => GqlErrorType::Other,
        None => GqlErrorType::Untyped,
    };
    let classifying = errors
        .iter()
        .find(|error| error_type(error) == GqlErrorType::InsufficientScopes)
        .unwrap_or(&errors[0]);
    let line = classifying
        .locations
        .as_ref()
        .and_then(|locations| locations.first())
        .map(|location| location.line);
    RequestError::GraphQl {
        error_type: error_type(classifying),
        line,
        messages: errors.into_iter().map(|error| error.message).collect(),
    }
}

const SUBJECT_FIELDS: [&str; 4] = ["issue", "pullRequest", "discussion", "object"];

/// Whether every error is a `FORBIDDEN` or `NOT_FOUND` on a field below a subject node that
/// the response still holds.
fn errors_are_below_subject(response: &GraphQlResponse) -> bool {
    let Some(data) = response.data.as_ref() else {
        return false;
    };
    response.errors.iter().all(|error| {
        let typed = matches!(error.kind.as_deref(), Some("FORBIDDEN" | "NOT_FOUND"));
        let subject = error.path.as_deref().and_then(|path| match path {
            [repository, subject, _, ..] if repository.as_str() == Some("repository") => {
                subject.as_str().filter(|key| SUBJECT_FIELDS.contains(key))
            }
            _ => None,
        });
        typed
            && subject.is_some_and(|key| {
                data.pointer(&format!("/repository/{key}"))
                    .is_some_and(Value::is_object)
            })
    })
}

/// Whether the response holds data and every error is at or below the pull request's `stack`.
fn errors_are_in_stack(response: &GraphQlResponse) -> bool {
    response.data.is_some()
        && response.errors.iter().all(|error| {
            matches!(
                error.path.as_deref(),
                Some([repository, pull_request, stack, ..])
                    if repository.as_str() == Some("repository")
                        && pull_request.as_str() == Some("pullRequest")
                        && stack.as_str() == Some("stack")
            )
        })
}

/// Whether a batched thread is an issue or pull request, or a discussion.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActivityKind {
    IssueOrPullRequest,
    Discussion,
}

impl ActivityKind {
    const ALL: [Self; 2] = [Self::IssueOrPullRequest, Self::Discussion];

    fn field(self) -> &'static str {
        match self {
            Self::IssueOrPullRequest => "issueOrPullRequest",
            Self::Discussion => "discussion",
        }
    }

    /// What the batch reads under the item's `field` at alias `index`.
    fn selection(self, shape: Shape, index: usize) -> String {
        match (shape, self) {
            (Shape::Activity, Self::IssueOrPullRequest) => "...IssueActivityFields".to_owned(),
            (Shape::Activity, Self::Discussion) => "...DiscussionActivityFields".to_owned(),
            (Shape::State, Self::IssueOrPullRequest) => "...IssueStateFields".to_owned(),
            (Shape::State, Self::Discussion) => "...DiscussionStateFields".to_owned(),
            (Shape::Branch, Self::IssueOrPullRequest) => "...IssueBranchFields".to_owned(),
            (Shape::CheckStatus, Self::IssueOrPullRequest) => {
                "...PullRequestCheckStatusFields".to_owned()
            }
            (Shape::Earlier, Self::IssueOrPullRequest) => format!(
                "__typename \
                 ... on Issue {{ timelineItems(last: {EARLIER_PAGE_ITEMS}, before: $c{index}, itemTypes: [{ISSUE_TIMELINE_TYPES}]) {{ ...IssueTimelinePage }} }} \
                 ... on PullRequest {{ timelineItems(last: {EARLIER_PAGE_ITEMS}, before: $c{index}, itemTypes: [{PULL_REQUEST_TIMELINE_TYPES}]) {{ ...PullRequestTimelinePage }} }}"
            ),
            (Shape::Earlier, Self::Discussion) => format!(
                "comments(last: {EARLIER_PAGE_ITEMS}, before: $c{index}) {{ ...DiscussionCommentPage }}"
            ),
            (Shape::Branch, Self::Discussion) => unreachable!("a branch batch holds no discussion"),
            (Shape::CheckStatus, Self::Discussion) => {
                unreachable!("a check status batch holds no discussion")
            }
        }
    }

    fn fragment(self, shape: Shape) -> &'static str {
        match (shape, self) {
            (Shape::Activity, Self::IssueOrPullRequest) => ISSUE_ACTIVITY_FIELDS,
            (Shape::Activity, Self::Discussion) => DISCUSSION_ACTIVITY_FIELDS,
            (Shape::State, Self::IssueOrPullRequest) => ISSUE_STATE_FIELDS,
            (Shape::State, Self::Discussion) => DISCUSSION_STATE_FIELDS,
            (Shape::Branch, Self::IssueOrPullRequest) => ISSUE_BRANCH_FIELDS,
            (Shape::CheckStatus, Self::IssueOrPullRequest) => PULL_REQUEST_CHECK_STATUS_FIELDS,
            (Shape::Earlier, Self::IssueOrPullRequest) => ISSUE_TIMELINE_PAGES,
            (Shape::Earlier, Self::Discussion) => DISCUSSION_COMMENT_PAGE,
            (Shape::Branch, Self::Discussion) => unreachable!("a branch batch holds no discussion"),
            (Shape::CheckStatus, Self::Discussion) => {
                unreachable!("a check status batch holds no discussion")
            }
        }
    }
}

/// What a batch reads from each thread: the timeline too, authorship and state only, the head
/// branch only, the draft flag and the head commit's check status only, or the page of timeline items before a cursor.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Shape {
    Activity,
    State,
    Branch,
    CheckStatus,
    Earlier,
}

/// One thread of an activity batch.
#[derive(Debug, Clone, Copy)]
pub struct ActivityItem<'a> {
    pub owner: &'a str,
    pub name: &'a str,
    pub number: i64,
    pub kind: ActivityKind,
}

/// One thread of a full check: the thread, and its attention anchor. Only events after the anchor
/// count, and `None` (never read) counts every event.
#[derive(Debug, Clone, Copy)]
pub struct ActivityRead<'a> {
    pub item: ActivityItem<'a>,
    pub anchor: Option<&'a str>,
}

/// One branch of a repository.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct BranchRef<'a> {
    pub owner: &'a str,
    pub name: &'a str,
    pub branch: &'a str,
}

fn alias(index: usize) -> String {
    format!("t{index}")
}

/// The `ActivityBatch` query and its variables.
fn activity_batch_query(items: &[ActivityItem<'_>]) -> (String, Value) {
    batch_query("ActivityBatch", Shape::Activity, items, &[])
}

/// The `ActivityPages` query and its variables: for each item, the page of top-level items before
/// its cursor.
fn earlier_pages_query(items: &[ActivityItem<'_>], cursors: &[&str]) -> (String, Value) {
    assert_eq!(items.len(), cursors.len(), "one cursor per item");
    batch_query("ActivityPages", Shape::Earlier, items, cursors)
}

/// The `StateBatch` query and its variables.
fn state_batch_query(items: &[ActivityItem<'_>]) -> (String, Value) {
    batch_query("StateBatch", Shape::State, items, &[])
}

/// The `BranchBatch` query and its variables. Every item is an issue or pull request.
fn branch_batch_query(items: &[ActivityItem<'_>]) -> (String, Value) {
    batch_query("BranchBatch", Shape::Branch, items, &[])
}

/// The `CheckStatusBatch` query and its variables. Every item is a pull request.
fn check_status_batch_query(items: &[ActivityItem<'_>]) -> (String, Value) {
    batch_query("CheckStatusBatch", Shape::CheckStatus, items, &[])
}

/// A batch query and its variables: one aliased `repository` field per item, then the fragments the
/// items use. Owner, name, number, and the `Earlier` shape's cursors travel only as variables.
fn batch_query(
    operation: &str,
    shape: Shape,
    items: &[ActivityItem<'_>],
    cursors: &[&str],
) -> (String, Value) {
    assert!(!items.is_empty(), "a batch needs at least one item");
    let mut params = Vec::with_capacity(items.len());
    let mut fields = String::new();
    let mut variables = serde_json::Map::new();
    for (index, item) in items.iter().enumerate() {
        params.push(format!(
            "$o{index}: String!, $n{index}: String!, $k{index}: Int!"
        ));
        if shape == Shape::Earlier {
            params.push(format!("$c{index}: String!"));
            variables.insert(format!("c{index}"), json!(cursors[index]));
        }
        fields.push_str(&format!(
            "  {alias}: repository(owner: $o{index}, name: $n{index}) {{ {field}(number: $k{index}) {{ {selection} }} }}\n",
            alias = alias(index),
            field = item.kind.field(),
            selection = item.kind.selection(shape, index),
        ));
        variables.insert(format!("o{index}"), json!(item.owner));
        variables.insert(format!("n{index}"), json!(item.name));
        variables.insert(format!("k{index}"), json!(item.number));
    }
    let fragments = ActivityKind::ALL
        .into_iter()
        .filter(|kind| items.iter().any(|item| item.kind == *kind))
        .map(|kind| kind.fragment(shape));
    let query = batch_document(operation, &params, &fields, fragments);
    (query, Value::Object(variables))
}

/// The text of a batch query: its variables, the aliased fields, and the fragments they use.
fn batch_document(
    operation: &str,
    params: &[String],
    fields: &str,
    fragments: impl IntoIterator<Item = &'static str>,
) -> String {
    let mut query = format!(
        "query {operation}({}) {{\n  rateLimit {{ cost remaining }}\n{fields}}}\n",
        params.join(", ")
    );
    for fragment in fragments {
        query.push('\n');
        query.push_str(fragment);
    }
    query
}

/// The `BranchPullRequestsBatch` query and its variables: one aliased `repository` field per
/// branch. Owner, name, and branch travel only as variables.
fn branch_pull_requests_batch_query(branches: &[BranchRef<'_>]) -> (String, Value) {
    assert!(!branches.is_empty(), "a batch needs at least one branch");
    let mut params = Vec::with_capacity(branches.len());
    let mut fields = String::new();
    let mut variables = serde_json::Map::new();
    for (index, branch) in branches.iter().enumerate() {
        params.push(format!(
            "$o{index}: String!, $n{index}: String!, $b{index}: String!"
        ));
        fields.push_str(&format!(
            "  {alias}: repository(owner: $o{index}, name: $n{index}) {{ pullRequests(headRefName: $b{index}, first: {BRANCH_PAGE}, orderBy: {{field: UPDATED_AT, direction: DESC}}) {{ nodes {{ ...CommitPullRequestFields }} }} }}\n",
            alias = alias(index),
        ));
        variables.insert(format!("o{index}"), json!(branch.owner));
        variables.insert(format!("n{index}"), json!(branch.name));
        variables.insert(format!("b{index}"), json!(branch.branch));
    }
    let query = batch_document(
        "BranchPullRequestsBatch",
        &params,
        &fields,
        [COMMIT_PULL_REQUEST_FIELDS],
    );
    (query, Value::Object(variables))
}

/// The pull requests of one alias's value of a `BranchPullRequestsBatch` answer.
fn alias_branch_pull_requests(
    op: &'static str,
    value: Value,
) -> Result<BranchPullRequests, RequestError> {
    let nodes = read_alias(op, value, |repository: BranchPullRequestsRepository| {
        Some(repository.pull_requests)
    })?;
    let full_page = nodes
        .nodes
        .as_ref()
        .is_some_and(|nodes| nodes.len() >= BRANCH_PAGE);
    Ok(BranchPullRequests {
        pull_requests: nodes
            .into_items()
            .into_iter()
            .map(BranchPullRequest::from)
            .collect(),
        full_page,
    })
}

/// The node of one alias's value, read as the repository `R` holds it. A null repository or node is
/// `NotFound`.
fn read_alias<R: DeserializeOwned, N>(
    op: &'static str,
    value: Value,
    node: impl FnOnce(R) -> Option<N>,
) -> Result<N, RequestError> {
    decode_value::<Option<R>>(op, value)?
        .and_then(node)
        .ok_or(RequestError::NotFound)
}

/// The facts of one alias's value of an `ActivityBatch` answer.
fn alias_facts(
    op: &'static str,
    kind: ActivityKind,
    value: Value,
) -> Result<ReadFacts, RequestError> {
    match kind {
        ActivityKind::IssueOrPullRequest => read_alias(op, value, |repository: IssueRepository| {
            repository.issue_or_pull_request
        })
        .map(IssueOrPullRequest::into_facts),
        ActivityKind::Discussion => read_alias(op, value, |repository: DiscussionRepository| {
            repository.discussion
        })
        .map(DiscussionNode::into_facts),
    }
}

/// The state facts of one alias's value of a `StateBatch` answer.
fn alias_state(
    op: &'static str,
    kind: ActivityKind,
    value: Value,
) -> Result<StateFacts, RequestError> {
    match kind {
        ActivityKind::IssueOrPullRequest => {
            read_alias(op, value, |repository: IssueStateRepository| {
                repository.issue_or_pull_request
            })
            .map(IssueState::into_facts)
        }
        ActivityKind::Discussion => {
            read_alias(op, value, |repository: DiscussionStateRepository| {
                repository.discussion
            })
            .map(|discussion| StateFacts {
                is_author: discussion.viewer_did_author,
                bot: bot_author(discussion.author.as_ref()),
                author: thread_author(
                    discussion.author.as_ref(),
                    discussion.author_association.as_deref(),
                ),
                can_write_base: false,
                state: None,
                close_reason: None,
                is_draft: false,
                head_branch_exists: None,
                head_branch_deletable: None,
                head_oid: None,
                labels: None,
            })
        }
    }
}

/// What a `BranchBatch` answer says about one pull request's head branch.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BranchFacts {
    pub exists: bool,
    /// Whether the app may offer to delete the branch. False when it is gone.
    pub deletable: bool,
}

/// The head branch of one alias's value of a `BranchBatch` answer.
fn alias_branch(
    op: &'static str,
    kind: ActivityKind,
    value: Value,
) -> Result<BranchFacts, RequestError> {
    assert_eq!(
        kind,
        ActivityKind::IssueOrPullRequest,
        "a branch batch holds no discussion"
    );
    read_alias(op, value, |repository: BranchRepository| {
        repository.issue_or_pull_request
    })
    .map(|node| BranchFacts {
        exists: node.head.head_ref.is_some(),
        deletable: node.head.facts().deletable(),
    })
}

/// The state, draft flag, and combined check status of one alias's value of a `CheckStatusBatch` answer.
fn alias_check_status(
    op: &'static str,
    kind: ActivityKind,
    value: Value,
) -> Result<PullRequestStatus, RequestError> {
    assert_eq!(
        kind,
        ActivityKind::IssueOrPullRequest,
        "a check status batch holds no discussion"
    );
    let node = read_alias(op, value, |repository: CheckStatusRepository| {
        repository.issue_or_pull_request
    })?;
    let checks = node
        .commits
        .nodes
        .into_iter()
        .find_map(|node| node.commit.status_check_rollup)
        .map(CheckStatusRollup::status);
    let (state, _, _) = issue_state(&node.state, None, node.is_draft);
    Ok(PullRequestStatus {
        state,
        is_draft: node.is_draft,
        checks,
    })
}

/// Splits a batch response into one result per item, converting each alias's value with `convert`.
/// Errors split as in `split_aliases`.
fn split_batch<T>(
    op: &'static str,
    items: &[ActivityItem<'_>],
    response: GraphQlResponse,
    convert: fn(&'static str, ActivityKind, Value) -> Result<T, RequestError>,
) -> Result<Vec<Result<T, RequestError>>, RequestError> {
    let values = split_aliases(items.len(), response)?;
    Ok(items
        .iter()
        .zip(values)
        .map(|(item, value)| convert(op, item.kind, value?))
        .collect())
}

/// Splits a batch response of `count` aliases into the value of each. Errors under an alias belong
/// to that alias. Errors under no alias end the whole batch only when `data` is null.
fn split_aliases(
    count: usize,
    response: GraphQlResponse,
) -> Result<Vec<Result<Value, RequestError>>, RequestError> {
    let aliases: Vec<String> = (0..count).map(alias).collect();
    let (scoped, unscoped): (Vec<GraphQlError>, Vec<GraphQlError>) =
        response.errors.into_iter().partition(|error| {
            error
                .root_key()
                .is_some_and(|key| aliases.iter().any(|alias| alias == key))
        });
    let mut data = match response.data {
        Some(Value::Object(data)) => data,
        Some(Value::Null) | None => {
            if !unscoped.is_empty() {
                return Err(map_errors(unscoped));
            }
            if scoped.is_empty() {
                return Err(unexpected_body());
            }
            serde_json::Map::new()
        }
        Some(_) => return Err(unexpected_body()),
    };
    let mut scoped: Vec<Option<GraphQlError>> = scoped.into_iter().map(Some).collect();
    Ok(aliases
        .iter()
        .map(|alias| {
            let errors: Vec<GraphQlError> = scoped
                .iter_mut()
                .filter(|error| error.as_ref().and_then(GraphQlError::root_key) == Some(alias))
                .filter_map(Option::take)
                .collect();
            if !errors.is_empty() {
                return Err(map_errors(errors));
            }
            data.remove(alias).ok_or_else(unexpected_body)
        })
        .collect())
}

impl GitHubClient {
    /// Sends one GraphQL request and returns its envelope. Transport, HTTP status, an unreadable
    /// envelope, and a rate limit fail here; other GraphQL errors are left to the caller. A 200 is a
    /// rate limit when an error is typed `RATE_LIMITED` or `RATE_LIMIT`, or when it has errors, no
    /// data, and a rate-limit header or message.
    async fn send_graphql(
        &self,
        operation: &'static str,
        query: &str,
        variables: Value,
        token: &SecretString,
    ) -> Result<GraphQlResponse, RequestError> {
        if let Some(resume_at) = self.gate.blocked_until(Api::GraphQl, self.clock.now()) {
            return Err(RequestError::RateLimited { resume_at });
        }
        let url = self.graphql_url.clone();
        let request = self
            .authorize(self.http.post(url.clone()), &url, token)?
            .json(&json!({
                "query": query,
                "operationName": operation,
                "variables": variables,
            }));

        let failed = |error: &RequestError, status| {
            record_failure(LoggedApi::Graphql, operation, error, status);
        };
        let raw = read_response(request, operation)
            .await
            .inspect_err(|error| failed(error, None))?;
        let now = self.clock.now();
        let message = body_message(&raw.body);
        if let Some(error) = classify(raw.status, &raw.headers, now, &message) {
            let error = self.settle(Api::GraphQl, error, &raw.headers, now);
            failed(&error, Some(raw.status));
            return Err(error);
        }
        if raw.status != 200 {
            let error = RequestError::Http {
                status: raw.status,
                message: "unexpected response".to_owned(),
            };
            failed(&error, Some(raw.status));
            return Err(error);
        }

        let envelope: Envelope = decode_text(operation, &raw.body).inspect_err(|error| {
            failed(error, Some(raw.status));
        })?;
        if let Some(remaining) = envelope
            .data
            .as_ref()
            .and_then(|data| data.pointer("/rateLimit/remaining"))
            .and_then(Value::as_i64)
        {
            self.budget.record(remaining);
        }
        let errors = envelope.errors.unwrap_or_default();
        let typed_limit = errors
            .iter()
            .any(|error| matches!(error.kind.as_deref(), Some("RATE_LIMITED" | "RATE_LIMIT")));
        // Data means the request was served, even when it spent the last point.
        let refused_for_limit = envelope.data.is_none()
            && !errors.is_empty()
            && (headers_signal_rate_limit(&raw.headers)
                || errors
                    .iter()
                    .any(|error| mentions_rate_limit(&error.message)));
        if typed_limit || refused_for_limit {
            let resume_at =
                explicit_resume_at(&raw.headers, now).unwrap_or_else(|| fallback_resume_at(now));
            let error = RequestError::RateLimited { resume_at };
            let error = self.settle(Api::GraphQl, error, &raw.headers, now);
            failed(&error, Some(raw.status));
            return Err(error);
        }
        self.gate.note_answer(Api::GraphQl);
        Ok(GraphQlResponse {
            data: envelope.data,
            errors,
        })
    }

    pub async fn graphql<T: DeserializeOwned>(
        &self,
        operation: &'static str,
        query: &'static str,
        variables: Value,
        token: &SecretString,
    ) -> Result<T, RequestError> {
        self.graphql_keeping(operation, query, variables, token, |_| false, false)
            .await
    }

    /// Like `graphql`, for a conversation query. GitHub answers with partial data and an error
    /// scoped to one unreadable node, such as a cross-reference from a repository the token cannot
    /// read. That data is kept when every error is `FORBIDDEN` or `NOT_FOUND` and its path goes
    /// below an existing subject node (`repository.issue`, `.pullRequest`, `.discussion`,
    /// `.object`). An untyped error stays fatal, because the result is saved and a temporary error
    /// would leave a lasting hole.
    pub async fn graphql_conversation<T: DeserializeOwned>(
        &self,
        operation: &'static str,
        query: &str,
        variables: Value,
        token: &SecretString,
    ) -> Result<T, RequestError> {
        self.graphql_keeping(
            operation,
            query,
            variables,
            token,
            errors_are_below_subject,
            false,
        )
        .await
    }

    /// Like `graphql`, for a pull request's checks. The data is kept when every error is at or
    /// below `repository.pullRequest.stack`, so a stack GitHub refuses leaves the checks readable.
    /// The refusal is still recorded in the diagnostic log.
    pub(crate) async fn graphql_checks<T: DeserializeOwned>(
        &self,
        operation: &'static str,
        query: &str,
        variables: Value,
        token: &SecretString,
    ) -> Result<T, RequestError> {
        self.graphql_keeping(
            operation,
            query,
            variables,
            token,
            errors_are_in_stack,
            true,
        )
        .await
    }

    /// Sends a GraphQL request and reads its data. A response with errors fails unless `keeps`
    /// accepts it, and is recorded when it fails or `record_kept` is set.
    async fn graphql_keeping<T: DeserializeOwned>(
        &self,
        operation: &'static str,
        query: &str,
        variables: Value,
        token: &SecretString,
        keeps: fn(&GraphQlResponse) -> bool,
        record_kept: bool,
    ) -> Result<T, RequestError> {
        let mut response = self
            .send_graphql(operation, query, variables, token)
            .await?;
        if !response.errors.is_empty() {
            let kept = keeps(&response);
            if !kept || record_kept {
                let error = map_errors(std::mem::take(&mut response.errors));
                record_failure(LoggedApi::Graphql, operation, &error, Some(200));
                if !kept {
                    return Err(error);
                }
            }
        }
        let data = response.data.ok_or_else(unexpected_body)?;
        decode_value(operation, data)
    }

    /// The last GraphQL `rateLimit.remaining` seen, or `None` when none was seen in the past hour.
    pub fn graphql_remaining(&self) -> Option<i64> {
        self.budget.remaining()
    }

    /// Reads authorship, state, and the timeline events after each thread's anchor. One query reads
    /// every thread's latest window. While a window starts after its thread's anchor, `ActivityPages`
    /// queries read the pages before it, up to `MAX_EARLIER_PAGES` per thread. An outer error of any
    /// query fails the whole batch; otherwise each item gets its own result, in order. An error on
    /// one thread's earlier page keeps what was read so far, with its `window_start`. The first query
    /// also reads each pull request's latest reviews, for the replies its timeline leaves out.
    pub async fn activity_batch(
        &self,
        token: &SecretString,
        reads: &[ActivityRead<'_>],
    ) -> Result<Vec<Result<ActivityFacts, RequestError>>, RequestError> {
        let items: Vec<ActivityItem<'_>> = reads.iter().map(|read| read.item).collect();
        let (query, variables) = activity_batch_query(&items);
        let response = self
            .send_graphql("ActivityBatch", &query, variables, token)
            .await?;
        let mut results = split_batch("ActivityBatch", &items, response, alias_facts)?;
        for _ in 0..MAX_EARLIER_PAGES {
            let wanted: Vec<(usize, String)> = results
                .iter()
                .zip(reads)
                .enumerate()
                .filter_map(|(index, (result, read))| {
                    let cursor = result.as_ref().ok()?.next_cursor(read.anchor)?;
                    Some((index, cursor.to_owned()))
                })
                .collect();
            if wanted.is_empty() {
                break;
            }
            let page_items: Vec<ActivityItem<'_>> =
                wanted.iter().map(|(index, _)| items[*index]).collect();
            let cursors: Vec<&str> = wanted.iter().map(|(_, cursor)| cursor.as_str()).collect();
            let (query, variables) = earlier_pages_query(&page_items, &cursors);
            let response = self
                .send_graphql("ActivityPages", &query, variables, token)
                .await?;
            let pages = split_batch("ActivityPages", &page_items, response, alias_page)?;
            for ((index, _), page) in wanted.into_iter().zip(pages) {
                let Ok(read) = &mut results[index] else {
                    unreachable!("only a read thread has an earlier page");
                };
                match page {
                    Ok(page) => read.add_page(page),
                    Err(_) => read.before = None,
                }
            }
        }
        Ok(results
            .into_iter()
            .map(|result| result.map(ReadFacts::into_facts))
            .collect())
    }

    /// Reads authorship and state of every item in one query, with no timeline. Errors split as in
    /// `activity_batch`.
    pub async fn state_batch(
        &self,
        token: &SecretString,
        items: &[ActivityItem<'_>],
    ) -> Result<Vec<Result<StateFacts, RequestError>>, RequestError> {
        let (query, variables) = state_batch_query(items);
        let response = self
            .send_graphql("StateBatch", &query, variables, token)
            .await?;
        split_batch("StateBatch", items, response, alias_state)
    }

    /// Reads whether the head branch of every pull request still exists, in one query. Errors split
    /// as in `activity_batch`.
    pub async fn branch_batch(
        &self,
        token: &SecretString,
        items: &[ActivityItem<'_>],
    ) -> Result<Vec<Result<BranchFacts, RequestError>>, RequestError> {
        let (query, variables) = branch_batch_query(items);
        let response = self
            .send_graphql("BranchBatch", &query, variables, token)
            .await?;
        split_batch("BranchBatch", items, response, alias_branch)
    }

    /// Reads the pull requests that use each branch as their head branch, up to `BRANCH_PAGE` per
    /// branch, the most recently updated first, in one query. Errors split as in `activity_batch`.
    pub async fn branch_pull_requests_batch(
        &self,
        token: &SecretString,
        branches: &[BranchRef<'_>],
    ) -> Result<Vec<Result<BranchPullRequests, RequestError>>, RequestError> {
        const OPERATION: &str = "BranchPullRequestsBatch";
        let (query, variables) = branch_pull_requests_batch_query(branches);
        let response = self
            .send_graphql(OPERATION, &query, variables, token)
            .await?;
        Ok(split_aliases(branches.len(), response)?
            .into_iter()
            .map(|value| alias_branch_pull_requests(OPERATION, value?))
            .collect())
    }

    /// Finds the pull request a workflow run of commit `oid` on `branch` belongs to, among those
    /// GitHub names for the commit and those of `with_branch`, the pull requests using the branch,
    /// whose head is the commit. Only one that `fits` counts, which drops the merged pull request
    /// GitHub names for a commit on the default branch. `None` unless exactly one fits.
    pub async fn commit_pull_request(
        &self,
        token: &SecretString,
        branch: BranchRef<'_>,
        oid: &str,
        from_pull_request: bool,
        with_branch: &[BranchPullRequest],
    ) -> Result<Option<LinkedPullRequest>, RequestError> {
        let data: CommitPullRequestsData = self
            .graphql(
                "CommitPullRequests",
                COMMIT_PULL_REQUESTS,
                json!({"owner": branch.owner, "name": branch.name, "oid": oid}),
                token,
            )
            .await?;
        let repository = data.repository.ok_or(RequestError::NotFound)?;
        let with_commit = items(
            repository
                .object
                .and_then(|object| object.associated_pull_requests),
        );
        let mut found: Vec<BranchPullRequest> = with_branch
            .iter()
            .filter(|found| found.has_head(oid))
            .cloned()
            .chain(with_commit.into_iter().map(BranchPullRequest::from))
            .filter(|found| found.fits(branch.branch, from_pull_request))
            .collect();
        found.sort_by_key(|found| found.pull_request.number);
        found.dedup_by_key(|found| found.pull_request.number);
        let only = if found.len() == 1 { found.pop() } else { None };
        Ok(only.map(|found| found.pull_request))
    }

    /// Reads the state and draft flag of every pull request and the combined check status of its
    /// head commit, in one query. Errors split as in `activity_batch`.
    pub async fn check_status_batch(
        &self,
        token: &SecretString,
        items: &[ActivityItem<'_>],
    ) -> Result<Vec<Result<PullRequestStatus, RequestError>>, RequestError> {
        let (query, variables) = check_status_batch_query(items);
        let response = self
            .send_graphql("CheckStatusBatch", &query, variables, token)
            .await?;
        split_batch("CheckStatusBatch", items, response, alias_check_status)
    }
}

/// What can change on an open pull request without a new notification.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PullRequestStatus {
    pub state: Option<SubjectState>,
    pub is_draft: bool,
    /// `None` when the head commit has no checks.
    pub checks: Option<ThreadCheckStatus>,
}

/// The authorship and state of one thread, without its timeline.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StateFacts {
    pub is_author: bool,
    /// The bot (a GitHub App account) that opened it.
    pub bot: Option<BotAuthor>,
    /// The account that opened it, `None` for a deleted account.
    pub author: Option<ThreadAuthor>,
    /// Whether the user can write to a pull request's base repository.
    pub can_write_base: bool,
    pub state: Option<SubjectState>,
    pub close_reason: Option<CloseReason>,
    /// True only while the state is open.
    pub is_draft: bool,
    /// Whether a merged pull request's head branch still exists. `None` for everything else.
    pub head_branch_exists: Option<bool>,
    /// Whether a merged pull request's head branch may be deleted. `None` for everything else.
    pub head_branch_deletable: Option<bool>,
    /// The pull request's head commit id. `None` for an issue or a discussion.
    pub head_oid: Option<String>,
    /// The label names. `None` when unknown: a discussion, or a pull request read by a query that
    /// doesn't ask for them.
    pub labels: Option<Vec<String>>,
}

/// The pull request a CI notification's run belongs to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinkedPullRequest {
    pub number: i64,
    pub title: String,
    pub facts: StateFacts,
}

/// The pull requests that use one branch as their head branch.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BranchPullRequests {
    pub pull_requests: Vec<BranchPullRequest>,
    /// Whether GitHub may have more than it listed.
    pub full_page: bool,
}

/// A pull request with what decides whether a run on a branch can be its own.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BranchPullRequest {
    pub pull_request: LinkedPullRequest,
    head_branch: String,
    /// Whether its head branch is in a fork.
    is_fork: bool,
}

impl BranchPullRequest {
    /// Whether a run on `branch` can belong to it: `branch` is its head branch, and for a fork a
    /// pull request started a run of the commit (`from_pull_request`), because a fork's branch can
    /// share its name with a branch of this repository.
    pub fn fits(&self, branch: &str, from_pull_request: bool) -> bool {
        self.head_branch == branch && (from_pull_request || !self.is_fork)
    }

    /// Whether `oid` is its newest commit.
    pub fn has_head(&self, oid: &str) -> bool {
        self.pull_request.facts.head_oid.as_deref() == Some(oid)
    }
}

impl From<CommitPullRequest> for BranchPullRequest {
    fn from(node: CommitPullRequest) -> Self {
        Self {
            pull_request: LinkedPullRequest {
                number: node.number,
                title: node.title,
                facts: node.state.into_facts(),
            },
            head_branch: node.head_ref_name,
            is_fork: node.is_cross_repository,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BranchPullRequestsRepository {
    pull_requests: Nodes<CommitPullRequest>,
}

#[derive(Debug, Deserialize)]
struct CommitPullRequestsData {
    repository: Option<CommitPullRequestsRepository>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CommitPullRequestsRepository {
    /// `null` when the repository doesn't have the commit.
    object: Option<CommitObject>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CommitObject {
    associated_pull_requests: Option<Nodes<CommitPullRequest>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CommitPullRequest {
    number: i64,
    title: String,
    is_cross_repository: bool,
    head_ref_name: String,
    #[serde(flatten)]
    state: IssueState,
}

#[derive(Debug, Deserialize)]
struct BranchRepository {
    #[serde(rename = "issueOrPullRequest")]
    issue_or_pull_request: Option<BranchNode>,
}

#[derive(Debug, Deserialize)]
struct BranchNode {
    /// Only a pull request has any of it.
    #[serde(flatten)]
    head: HeadBranchFields,
}

#[derive(Debug, Deserialize)]
struct CheckStatusRepository {
    #[serde(rename = "issueOrPullRequest")]
    issue_or_pull_request: Option<CheckStatusNode>,
}

#[derive(Debug, Deserialize)]
struct CheckStatusNode {
    state: String,
    #[serde(rename = "isDraft")]
    is_draft: bool,
    commits: CheckStatusCommits,
}

#[derive(Debug, Deserialize)]
struct CheckStatusCommits {
    nodes: Vec<CheckStatusCommitNode>,
}

#[derive(Debug, Deserialize)]
struct CheckStatusCommitNode {
    commit: CheckStatusCommit,
}

#[derive(Debug, Deserialize)]
struct CheckStatusCommit {
    #[serde(rename = "statusCheckRollup")]
    status_check_rollup: Option<CheckStatusRollup>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct CheckStatusRollup {
    state: RollupState,
}

impl CheckStatusRollup {
    pub(crate) fn status(self) -> ThreadCheckStatus {
        match self.state {
            RollupState::Success => ThreadCheckStatus::Passing,
            RollupState::Failure | RollupState::Error => ThreadCheckStatus::Failing,
            RollupState::Pending | RollupState::Expected => ThreadCheckStatus::Running,
        }
    }
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
enum RollupState {
    Success,
    Failure,
    Error,
    Pending,
    Expected,
}

#[derive(Debug, Deserialize)]
struct IssueStateRepository {
    #[serde(rename = "issueOrPullRequest")]
    issue_or_pull_request: Option<IssueState>,
}

#[derive(Debug, Deserialize)]
struct IssueState {
    #[serde(rename = "viewerDidAuthor")]
    viewer_did_author: bool,
    /// `null` for a deleted account.
    author: Option<Author>,
    #[serde(rename = "authorAssociation")]
    author_association: Option<String>,
    /// Only a pull request has it.
    #[serde(rename = "baseRepository")]
    base_repository: Option<BaseRepository>,
    state: String,
    /// Only a pull request has it.
    #[serde(rename = "isDraft", default)]
    is_draft: bool,
    #[serde(rename = "stateReason")]
    state_reason: Option<String>,
    /// Only an issue has it.
    status: Option<IssueStatus>,
    /// Only a pull request has any of it.
    #[serde(flatten)]
    head: HeadBranchFields,
    labels: Option<Nodes<Label>>,
}

#[derive(Debug, Deserialize)]
struct Label {
    name: String,
}

fn label_names(labels: Option<Nodes<Label>>) -> Option<Vec<String>> {
    labels.map(|labels| {
        labels
            .into_items()
            .into_iter()
            .map(|label| label.name)
            .collect()
    })
}

impl IssueState {
    fn into_facts(self) -> StateFacts {
        let (state, close_reason, is_draft) = issue_state(
            &self.state,
            self.state_reason.as_deref(),
            self.is_draft || self.status.as_ref().is_some_and(IssueStatus::is_draft),
        );
        StateFacts {
            is_author: self.viewer_did_author,
            bot: bot_author(self.author.as_ref()),
            author: thread_author(self.author.as_ref(), self.author_association.as_deref()),
            can_write_base: can_write_base(self.base_repository.as_ref()),
            state,
            close_reason,
            is_draft,
            head_branch_exists: head_branch_exists(state, self.head.head_ref.is_some()),
            head_branch_deletable: head_branch_deletable(state, &self.head),
            head_oid: self.head.head_ref_oid,
            labels: label_names(self.labels),
        }
    }
}

#[derive(Debug, Deserialize)]
struct DiscussionStateRepository {
    discussion: Option<DiscussionState>,
}

#[derive(Debug, Deserialize)]
struct DiscussionState {
    #[serde(rename = "viewerDidAuthor")]
    viewer_did_author: bool,
    author: Option<Author>,
    #[serde(rename = "authorAssociation")]
    author_association: Option<String>,
}

/// The account that opened a thread.
#[derive(Debug, Deserialize)]
struct Author {
    #[serde(rename = "__typename")]
    typename: String,
    login: String,
    #[serde(rename = "avatarUrl")]
    avatar_url: String,
}

/// A bot that opened a thread.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BotAuthor {
    /// The normalized login, such as `dependabot`.
    pub login: String,
    pub avatar_url: String,
}

/// The account that opened a thread, as shown beside it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThreadAuthor {
    pub login: String,
    pub avatar_url: String,
    pub association: Option<AuthorAssociation>,
}

/// A pull request's base repository.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BaseRepository {
    viewer_permission: Option<String>,
}

/// The account that wrote a comment or review.
#[derive(Debug, Deserialize)]
struct Commenter {
    #[serde(rename = "__typename")]
    typename: String,
    login: String,
}

/// The account that caused a timeline event.
#[derive(Debug, Deserialize)]
struct EventActor {
    login: String,
}

/// The bot that opened a thread, `None` for a person or a deleted account.
fn bot_author(author: Option<&Author>) -> Option<BotAuthor> {
    author
        .filter(|actor| actor.typename == "Bot")
        .map(|actor| BotAuthor {
            login: normalize_bot_login(&actor.login),
            avatar_url: actor.avatar_url.clone(),
        })
}

fn thread_author(author: Option<&Author>, association: Option<&str>) -> Option<ThreadAuthor> {
    author.map(|actor| ThreadAuthor {
        login: actor.login.clone(),
        avatar_url: actor.avatar_url.clone(),
        association: association.and_then(AuthorAssociation::from_api),
    })
}

fn can_write_base(base: Option<&BaseRepository>) -> bool {
    base.is_some_and(|repository| can_push(repository.viewer_permission.as_deref()))
}

/// Whether a bot wrote the comment or review. A deleted account counts as a person.
fn by_bot(author: Option<&Commenter>) -> bool {
    author.is_some_and(|actor| actor.typename == "Bot")
}

#[derive(Debug, Deserialize)]
pub struct Nodes<T> {
    nodes: Option<Vec<Option<T>>>,
    #[serde(rename = "pageInfo")]
    page_info: Option<PageInfo>,
}

#[derive(Debug, Deserialize)]
struct PageInfo {
    #[serde(rename = "hasPreviousPage")]
    has_previous_page: bool,
    #[serde(rename = "startCursor")]
    start_cursor: Option<String>,
}

impl<T> Nodes<T> {
    fn into_items(self) -> Vec<T> {
        self.nodes.into_iter().flatten().flatten().collect()
    }
}

pub(crate) fn items<T>(nodes: Option<Nodes<T>>) -> Vec<T> {
    nodes.map(Nodes::into_items).unwrap_or_default()
}

/// One page of a `last: N` connection.
struct Window<T> {
    items: Vec<T>,
    /// Set only when GitHub has older items that were not fetched: the `created_at` of the oldest
    /// item fetched.
    start: Option<String>,
    /// Set only when GitHub has older items: the cursor to read the page before this one.
    before: Option<String>,
}

fn window<T>(nodes: Option<Nodes<T>>, created_at: impl Fn(&T) -> &str) -> Window<T> {
    let before = nodes
        .as_ref()
        .and_then(|nodes| nodes.page_info.as_ref())
        .filter(|page_info| page_info.has_previous_page)
        .map(|page_info| page_info.start_cursor.clone());
    let items = items(nodes);
    let start = before.is_some().then(|| {
        items
            .iter()
            .map(&created_at)
            .reduce(|oldest, candidate| {
                if is_after(oldest, candidate) {
                    candidate
                } else {
                    oldest
                }
            })
            .map(str::to_owned)
    });
    Window {
        items,
        start: start.flatten(),
        before: before.flatten(),
    }
}

/// The events of a full check, with the cursor of the page before its window when GitHub has older
/// top-level items.
struct ReadFacts {
    facts: ActivityFacts,
    before: Option<String>,
    /// The pull request's latest reviews that hold only replies to inline comments.
    reply_reviews: Vec<ReplyReview>,
}

impl ReadFacts {
    /// The cursor of the page to read next: GitHub has older items, and the window may not reach
    /// back to `anchor`.
    fn next_cursor(&self, anchor: Option<&str>) -> Option<&str> {
        let start = self.facts.window_start.as_deref()?;
        let before = self.before.as_deref()?;
        anchor
            .is_none_or(|anchor| is_after(start, anchor))
            .then_some(before)
    }

    fn add_page(&mut self, page: EarlierPage) {
        self.facts.events.extend(page.events);
        self.facts.window_start = page.start;
        self.before = page.before;
    }

    /// The facts, with the replies of every review the timeline left out.
    fn into_facts(self) -> ActivityFacts {
        let mut facts = self.facts;
        for review in self.reply_reviews {
            if !facts.events.iter().any(|event| event.id() == review.id) {
                facts.events.extend(review.replies);
            }
        }
        facts.latest_comment_body = newest_comment_body(&facts.events);
        facts
    }
}

/// A review that holds only replies to inline comments. GitHub wraps each reply sent on its own in
/// such a review and leaves the review out of the timeline.
struct ReplyReview {
    id: String,
    replies: Vec<ActivityEvent>,
}

/// The events of one earlier page of a full check.
struct EarlierPage {
    events: Vec<ActivityEvent>,
    start: Option<String>,
    before: Option<String>,
}

#[derive(Debug, Deserialize)]
struct BodyNode {
    id: String,
    body: String,
    #[serde(rename = "createdAt")]
    created_at: String,
    url: Option<String>,
    author: Option<Commenter>,
    /// The comment an inline review comment answers. Only `reviews` selects it.
    #[serde(rename = "replyTo")]
    reply_to: Option<ReplyTo>,
}

#[derive(Debug, Deserialize)]
struct ReplyTo {}

/// A review as `reviews` returns it.
#[derive(Debug, Deserialize)]
struct ReviewNode {
    id: String,
    state: String,
    body: String,
    comments: Option<Nodes<BodyNode>>,
}

impl ReviewNode {
    /// `None` for a review the timeline shows, because it has a verdict, a body, or a comment that
    /// starts a thread, and for the user's own unsent review.
    fn into_reply_review(self) -> Option<ReplyReview> {
        let comments = items(self.comments);
        let only_replies = review_state(Some(&self.state)) == ReviewState::Commented
            && self.body.is_empty()
            && comments.iter().all(|comment| comment.reply_to.is_some());
        only_replies.then(|| ReplyReview {
            id: self.id,
            replies: comments
                .into_iter()
                .map(|comment| comment.into_event(false))
                .collect(),
        })
    }
}

impl BodyNode {
    fn into_event(self, in_review: bool) -> ActivityEvent {
        ActivityEvent::Comment {
            id: self.id,
            body: self.body,
            created_at: self.created_at,
            url: self.url,
            by_bot: by_bot(self.author.as_ref()),
            actor: self.author.map(|author| author.login),
            in_review,
        }
    }
}

/// A `User` carries `login`; a team, bot, or other actor does not.
#[derive(Debug, Deserialize)]
struct Actor {
    login: Option<String>,
    /// A `Team` carries `combinedSlug` (`org/slug`); a user does not.
    #[serde(rename = "combinedSlug")]
    combined_slug: Option<String>,
}

#[derive(Debug, Deserialize)]
struct TimelineNode {
    #[serde(rename = "__typename")]
    typename: String,
    id: String,
    body: Option<String>,
    #[serde(rename = "createdAt")]
    created_at: String,
    url: Option<String>,
    author: Option<Commenter>,
    comments: Option<Nodes<BodyNode>>,
    /// Only a review has it.
    state: Option<String>,
    /// Who caused an event. A comment or review has an `author` instead.
    actor: Option<EventActor>,
    #[serde(rename = "requestedReviewer")]
    requested_reviewer: Option<Actor>,
    assignee: Option<Actor>,
}

impl TimelineNode {
    fn state_changed(&self, to: StateChange) -> ActivityEvent {
        ActivityEvent::StateChanged {
            id: self.id.clone(),
            created_at: self.created_at.clone(),
            actor: self.actor.as_ref().map(|actor| actor.login.clone()),
            to,
        }
    }

    /// A review gives a `Review` that holds its body and anchors its URL, then a `Comment` for each of
    /// its inline comments.
    fn into_events(self) -> Vec<ActivityEvent> {
        match self.typename.as_str() {
            "ReviewRequestedEvent" => {
                let (user_login, team) = match self.requested_reviewer {
                    Some(actor) => (actor.login, actor.combined_slug),
                    None => (None, None),
                };
                vec![ActivityEvent::ReviewRequested {
                    id: self.id,
                    user_login,
                    team,
                    created_at: self.created_at,
                    actor: self.actor.map(|actor| actor.login),
                }]
            }
            "AssignedEvent" => vec![ActivityEvent::Assigned {
                id: self.id,
                user_login: self.assignee.and_then(|actor| actor.login),
                created_at: self.created_at,
                actor: self.actor.map(|actor| actor.login),
            }],
            "MergedEvent" => vec![self.state_changed(StateChange::Merged)],
            "ClosedEvent" => vec![self.state_changed(StateChange::Closed)],
            "ReopenedEvent" => vec![self.state_changed(StateChange::Reopened)],
            "PullRequestReview" => {
                let review = ActivityEvent::Review {
                    id: self.id,
                    url: self.url,
                    created_at: self.created_at,
                    by_bot: by_bot(self.author.as_ref()),
                    actor: self.author.map(|author| author.login),
                    state: review_state(self.state.as_deref()),
                    body: self.body.unwrap_or_default(),
                };
                std::iter::once(review)
                    .chain(
                        items(self.comments)
                            .into_iter()
                            .map(|comment| comment.into_event(true)),
                    )
                    .collect()
            }
            _ => self
                .body
                .filter(|body| !body.is_empty())
                .map(|body| ActivityEvent::Comment {
                    id: self.id,
                    body,
                    created_at: self.created_at,
                    url: self.url,
                    by_bot: by_bot(self.author.as_ref()),
                    actor: self.author.map(|author| author.login),
                    in_review: false,
                })
                .into_iter()
                .collect(),
        }
    }
}

#[derive(Debug, Deserialize)]
struct IssueRepository {
    #[serde(rename = "issueOrPullRequest")]
    issue_or_pull_request: Option<IssueOrPullRequest>,
}

#[derive(Debug, Deserialize)]
struct IssueOrPullRequest {
    #[serde(rename = "viewerDidAuthor")]
    viewer_did_author: bool,
    author: Option<Author>,
    #[serde(rename = "authorAssociation")]
    author_association: Option<String>,
    /// Only a pull request has it.
    #[serde(rename = "baseRepository")]
    base_repository: Option<BaseRepository>,
    state: String,
    /// Only a pull request has it.
    #[serde(rename = "isDraft", default)]
    is_draft: bool,
    #[serde(rename = "stateReason")]
    state_reason: Option<String>,
    /// Only an issue has it.
    status: Option<IssueStatus>,
    /// Only a pull request has any of it.
    #[serde(flatten)]
    head: HeadBranchFields,
    labels: Option<Nodes<Label>>,
    body: String,
    #[serde(rename = "createdAt")]
    created_at: String,
    #[serde(rename = "timelineItems")]
    timeline_items: Option<Nodes<TimelineNode>>,
    /// Only a pull request has it.
    reviews: Option<Nodes<ReviewNode>>,
    /// Only a pull request has it.
    commits: Option<Nodes<CommitNode>>,
}

#[derive(Debug, Deserialize)]
struct CommitNode {
    commit: CommitFields,
}

#[derive(Debug, Deserialize)]
struct CommitFields {
    #[serde(rename = "committedDate")]
    committed_date: String,
    /// `null` for a deleted account or a bot.
    author: Option<CommitAuthor>,
}

#[derive(Debug, Deserialize)]
struct CommitAuthor {
    /// `null` when the commit email matches no GitHub account.
    user: Option<Login>,
}

#[derive(Debug, Deserialize)]
struct Login {
    login: String,
}

/// The event id of the opening post, the same id the conversation gives it.
const OPENING_POST_ID: &str = "post";

/// The state of a review. `state` is `None` only on timeline nodes that are not reviews. A value
/// GitHub adds later reads as `Commented`, a plain review.
fn review_state(state: Option<&str>) -> ReviewState {
    match state {
        Some("APPROVED") => ReviewState::Approved,
        Some("CHANGES_REQUESTED") => ReviewState::ChangesRequested,
        Some("DISMISSED") => ReviewState::Dismissed,
        Some("PENDING") => ReviewState::Pending,
        _ => ReviewState::Commented,
    }
}

pub(crate) fn subject_state(state: &str) -> Option<SubjectState> {
    match state {
        "OPEN" => Some(SubjectState::Open),
        "CLOSED" => Some(SubjectState::Closed),
        "MERGED" => Some(SubjectState::Merged),
        _ => None,
    }
}

/// Where an issue stands in GitHub's fixed set of issue statuses, such as `Backlog` or `In progress`.
#[derive(Debug, Deserialize)]
pub struct IssueStatus {
    name: String,
}

impl IssueStatus {
    /// Matches the name because GitHub documents no category key for a draft.
    pub fn is_draft(&self) -> bool {
        self.name == "Draft"
    }
}

pub(crate) fn close_reason(state_reason: Option<&str>) -> Option<CloseReason> {
    match state_reason? {
        "COMPLETED" => Some(CloseReason::Completed),
        "NOT_PLANNED" => Some(CloseReason::NotPlanned),
        "DUPLICATE" => Some(CloseReason::Duplicate),
        _ => None,
    }
}

fn is_later(candidate: &str, baseline: &str) -> bool {
    match (
        candidate.parse::<Timestamp>(),
        baseline.parse::<Timestamp>(),
    ) {
        (Ok(candidate), Ok(baseline)) => candidate >= baseline,
        _ => candidate >= baseline,
    }
}

/// The body of the newest comment event, by `createdAt`. A review counts only when it has a body.
fn newest_comment_body(events: &[ActivityEvent]) -> Option<String> {
    events
        .iter()
        .filter_map(|event| match event {
            ActivityEvent::Comment {
                body, created_at, ..
            } => Some((body, created_at)),
            ActivityEvent::Review {
                body, created_at, ..
            } if !body.is_empty() => Some((body, created_at)),
            _ => None,
        })
        .reduce(|newest, candidate| {
            if is_later(candidate.1, newest.1) {
                candidate
            } else {
                newest
            }
        })
        .map(|(body, _)| body.clone())
}

#[expect(
    clippy::too_many_arguments,
    reason = "each argument is one field of the subject both callers read from different shapes"
)]
fn facts(
    is_author: bool,
    bot: Option<BotAuthor>,
    author: Option<ThreadAuthor>,
    state: Option<SubjectState>,
    is_draft: bool,
    close_reason: Option<CloseReason>,
    opening_post: ActivityEvent,
    later: Vec<ActivityEvent>,
    window_start: Option<String>,
) -> ActivityFacts {
    let events: Vec<ActivityEvent> = std::iter::once(opening_post).chain(later).collect();
    ActivityFacts {
        is_author,
        bot,
        author,
        can_write_base: false,
        state,
        is_draft,
        close_reason,
        head_branch_exists: None,
        head_branch_deletable: None,
        head_oid: None,
        head_commit: None,
        labels: None,
        latest_comment_body: newest_comment_body(&events),
        events,
        window_start,
    }
}

/// The state, close reason, and draft flag of an issue or pull request. Only a closed subject has a
/// close reason, and only an open one is a draft: GitHub keeps `isDraft` on a closed pull request.
pub(crate) fn issue_state(
    state: &str,
    state_reason: Option<&str>,
    is_draft: bool,
) -> (Option<SubjectState>, Option<CloseReason>, bool) {
    let state = subject_state(state);
    let close_reason = (state == Some(SubjectState::Closed))
        .then(|| close_reason(state_reason))
        .flatten();
    (
        state,
        close_reason,
        is_draft && state == Some(SubjectState::Open),
    )
}

/// Whether the head branch exists, known only for a merged pull request: a branch is deleted after
/// the merge, and a branch of an open or closed pull request is not what the rule asks about.
fn head_branch_exists(state: Option<SubjectState>, has_head_ref: bool) -> Option<bool> {
    (state == Some(SubjectState::Merged)).then_some(has_head_ref)
}

/// Whether the head branch may be deleted, known only for a merged pull request.
fn head_branch_deletable(state: Option<SubjectState>, head: &HeadBranchFields) -> Option<bool> {
    (state == Some(SubjectState::Merged)).then(|| head.facts().deletable())
}

fn timeline_events(nodes: Vec<TimelineNode>) -> Vec<ActivityEvent> {
    let mut events: Vec<ActivityEvent> = nodes
        .into_iter()
        .flat_map(TimelineNode::into_events)
        .collect();
    drop_close_of_merge(&mut events, |event| match event {
        ActivityEvent::StateChanged { to, .. } => Some(*to),
        _ => None,
    });
    events
}

/// GitHub records a merge as a merged event and a closed event, and shows only the merge. Their
/// times can differ, so the order of events decides: a merged pull request can't be reopened, so a
/// close with no reopen after it belongs to the merge. `items` run oldest first.
pub(crate) fn drop_close_of_merge<T>(
    items: &mut Vec<T>,
    change: impl Fn(&T) -> Option<StateChange>,
) {
    if !items
        .iter()
        .any(|item| change(item) == Some(StateChange::Merged))
    {
        return;
    }
    let after_reopen = items
        .iter()
        .rposition(|item| change(item) == Some(StateChange::Reopened))
        .map_or(0, |index| index + 1);
    let mut index = 0;
    items.retain(|item| {
        let keep = index < after_reopen || change(item) != Some(StateChange::Closed);
        index += 1;
        keep
    });
}

fn discussion_events(comments: Vec<DiscussionComment>) -> Vec<ActivityEvent> {
    comments
        .into_iter()
        .flat_map(|comment| {
            let replies = items(comment.replies);
            std::iter::once(ActivityEvent::Comment {
                id: comment.id,
                body: comment.body,
                created_at: comment.created_at,
                url: comment.url,
                by_bot: by_bot(comment.author.as_ref()),
                actor: comment.author.map(|author| author.login),
                in_review: false,
            })
            .chain(replies.into_iter().map(|reply| reply.into_event(false)))
        })
        .collect()
}

#[derive(Debug, Deserialize)]
struct TimelinePageRepository {
    #[serde(rename = "issueOrPullRequest")]
    issue_or_pull_request: Option<TimelinePageSubject>,
}

#[derive(Debug, Deserialize)]
struct TimelinePageSubject {
    #[serde(rename = "timelineItems")]
    timeline_items: Option<Nodes<TimelineNode>>,
}

#[derive(Debug, Deserialize)]
struct CommentPageRepository {
    discussion: Option<CommentPageSubject>,
}

#[derive(Debug, Deserialize)]
struct CommentPageSubject {
    comments: Option<Nodes<DiscussionComment>>,
}

/// The earlier page of one alias's value of an `ActivityPages` answer.
fn alias_page(
    op: &'static str,
    kind: ActivityKind,
    value: Value,
) -> Result<EarlierPage, RequestError> {
    match kind {
        ActivityKind::IssueOrPullRequest => {
            read_alias(op, value, |repository: TimelinePageRepository| {
                repository.issue_or_pull_request
            })
            .map(|subject| {
                let page = window(subject.timeline_items, |node| &node.created_at);
                EarlierPage {
                    events: timeline_events(page.items),
                    start: page.start,
                    before: page.before,
                }
            })
        }
        ActivityKind::Discussion => read_alias(op, value, |repository: CommentPageRepository| {
            repository.discussion
        })
        .map(|subject| {
            let page = window(subject.comments, |comment| &comment.created_at);
            EarlierPage {
                events: discussion_events(page.items),
                start: page.start,
                before: page.before,
            }
        }),
    }
}

impl IssueOrPullRequest {
    fn into_facts(self) -> ReadFacts {
        let subject = self;
        let (state, close_reason, is_draft) = issue_state(
            &subject.state,
            subject.state_reason.as_deref(),
            subject.is_draft || subject.status.as_ref().is_some_and(IssueStatus::is_draft),
        );
        let head_branch_exists = head_branch_exists(state, subject.head.head_ref.is_some());
        let head_branch_deletable = head_branch_deletable(state, &subject.head);
        let head_commit = items(subject.commits)
            .into_iter()
            .next()
            .map(|node| HeadCommit {
                committed_at: node.commit.committed_date,
                author_login: node
                    .commit
                    .author
                    .and_then(|author| author.user)
                    .map(|user| user.login),
            });
        let timeline = window(subject.timeline_items, |node| &node.created_at);
        let reply_reviews = items(subject.reviews)
            .into_iter()
            .filter_map(ReviewNode::into_reply_review)
            .collect();
        let bot = bot_author(subject.author.as_ref());
        let author = thread_author(
            subject.author.as_ref(),
            subject.author_association.as_deref(),
        );
        let opening_post = ActivityEvent::Comment {
            id: OPENING_POST_ID.to_owned(),
            body: subject.body,
            created_at: subject.created_at,
            url: None,
            by_bot: bot.is_some(),
            actor: author.as_ref().map(|author| author.login.clone()),
            in_review: false,
        };
        ReadFacts {
            facts: ActivityFacts {
                head_branch_exists,
                head_branch_deletable,
                head_oid: subject.head.head_ref_oid,
                head_commit,
                labels: label_names(subject.labels),
                can_write_base: can_write_base(subject.base_repository.as_ref()),
                ..facts(
                    subject.viewer_did_author,
                    bot,
                    author,
                    state,
                    is_draft,
                    close_reason,
                    opening_post,
                    timeline_events(timeline.items),
                    timeline.start,
                )
            },
            before: timeline.before,
            reply_reviews,
        }
    }
}

#[derive(Debug, Deserialize)]
struct DiscussionRepository {
    discussion: Option<DiscussionNode>,
}

#[derive(Debug, Deserialize)]
struct DiscussionNode {
    #[serde(rename = "viewerDidAuthor")]
    viewer_did_author: bool,
    author: Option<Author>,
    #[serde(rename = "authorAssociation")]
    author_association: Option<String>,
    body: String,
    #[serde(rename = "createdAt")]
    created_at: String,
    comments: Option<Nodes<DiscussionComment>>,
}

#[derive(Debug, Deserialize)]
struct DiscussionComment {
    id: String,
    body: String,
    #[serde(rename = "createdAt")]
    created_at: String,
    url: Option<String>,
    author: Option<Commenter>,
    replies: Option<Nodes<BodyNode>>,
}

impl DiscussionNode {
    fn into_facts(self) -> ReadFacts {
        let discussion = self;
        let comments = window(discussion.comments, |comment| &comment.created_at);
        let bot = bot_author(discussion.author.as_ref());
        let author = thread_author(
            discussion.author.as_ref(),
            discussion.author_association.as_deref(),
        );
        let opening_post = ActivityEvent::Comment {
            id: OPENING_POST_ID.to_owned(),
            body: discussion.body,
            created_at: discussion.created_at,
            url: None,
            by_bot: bot.is_some(),
            actor: author.as_ref().map(|author| author.login.clone()),
            in_review: false,
        };
        ReadFacts {
            facts: facts(
                discussion.viewer_did_author,
                bot,
                author,
                None,
                false,
                None,
                opening_post,
                discussion_events(comments.items),
                comments.start,
            ),
            before: comments.before,
            reply_reviews: Vec::new(),
        }
    }
}

#[derive(Debug, Deserialize)]
struct FindDiscussionData {
    search: Option<Nodes<FoundDiscussion>>,
}

#[derive(Debug, Deserialize)]
struct FoundDiscussion {
    number: Option<i64>,
    title: Option<String>,
    #[serde(rename = "updatedAt")]
    updated_at: Option<String>,
}

fn search_query(owner: &str, name: &str, title: &str) -> String {
    let escaped = title.replace('\\', "\\\\").replace('"', "\\\"");
    format!("repo:{owner}/{name} in:title \"{escaped}\"")
}

fn distance_secs(a: &str, b: &str) -> i64 {
    match (a.parse::<Timestamp>(), b.parse::<Timestamp>()) {
        (Ok(a), Ok(b)) => (a - b).as_secs().abs(),
        _ => i64::MAX,
    }
}

/// The number of the discussion whose title matches exactly, preferring the one updated closest to
/// `updated_at`. Costs one GraphQL point.
pub async fn find_discussion_number(
    client: &GitHubClient,
    token: &SecretString,
    owner: &str,
    name: &str,
    title: &str,
    updated_at: &str,
) -> Result<Option<i64>, RequestError> {
    let data: FindDiscussionData = client
        .graphql(
            "FindDiscussion",
            FIND_DISCUSSION,
            json!({"query": search_query(owner, name, title)}),
            token,
        )
        .await?;
    Ok(data
        .search
        .map(Nodes::into_items)
        .unwrap_or_default()
        .into_iter()
        .filter(|found| found.title.as_deref() == Some(title))
        .filter_map(|found| {
            let number = found.number?;
            let distance = found
                .updated_at
                .as_deref()
                .map_or(i64::MAX, |found_at| distance_secs(found_at, updated_at));
            Some((distance, number))
        })
        .min_by_key(|(distance, _)| *distance)
        .map(|(_, number)| number))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::github::test_support::{
        head_ref_json, mock_client, protected_head_ref_json, set_head_branch,
    };
    use wiremock::matchers::{body_partial_json, header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    #[derive(Deserialize, Debug, PartialEq)]
    struct Viewer {
        viewer: Login,
    }

    const PROJECT_TYPENAMES: [&str; 4] = [
        "AddedToProjectV2Event",
        "RemovedFromProjectV2Event",
        "ProjectV2ItemStatusChangedEvent",
        "ConvertedFromDraftEvent",
    ];

    /// Writes each conversation and details query as the app sends it, with and without the project part, to
    /// the folder named by `GITTHREADS_QUERY_DIR`, for the release scope check in
    /// `docs/releasing.md`. A tool, not a check, so it runs only with `--ignored`.
    #[test]
    #[ignore = "writes files for the release scope check"]
    fn should_write_conversation_queries_when_asked() {
        let dir = std::env::var_os("GITTHREADS_QUERY_DIR").expect("set GITTHREADS_QUERY_DIR");
        let dir = std::path::Path::new(&dir);
        std::fs::create_dir_all(dir).unwrap();
        for (name, query) in [
            ("IssueConversation.graphql", issue_conversation_query(false)),
            (
                "IssueConversation-projects.graphql",
                issue_conversation_query(true),
            ),
            (
                "PullRequestConversation.graphql",
                pull_request_conversation_query(false),
            ),
            (
                "PullRequestConversation-projects.graphql",
                pull_request_conversation_query(true),
            ),
            (
                "PullRequestReviewThreads.graphql",
                PULL_REQUEST_REVIEW_THREADS.to_owned(),
            ),
            ("CommentRevisions.graphql", COMMENT_REVISIONS.to_owned()),
            ("IssueDetails.graphql", issue_details_query(false)),
            ("IssueDetails-projects.graphql", issue_details_query(true)),
            (
                "PullRequestDetails.graphql",
                pull_request_details_query(false),
            ),
            (
                "PullRequestDetails-projects.graphql",
                pull_request_details_query(true),
            ),
        ] {
            std::fs::write(dir.join(name), query).unwrap();
        }
    }

    #[test]
    fn should_read_project_event_fields_only_with_the_project_part() {
        type Build = fn(bool) -> String;
        let cases: [(Build, &[&str]); 2] = [
            (issue_conversation_query, &PROJECT_TYPENAMES),
            (pull_request_conversation_query, &PROJECT_TYPENAMES[..3]),
        ];
        for (build, typenames) in cases {
            let default = build(false);
            let (_, count) = default.split_once("projectEvents: timelineItems").unwrap();
            let (_, count) = count.split_once('{').unwrap();
            assert!(count.trim_start().starts_with("filteredCount"));
            for typename in PROJECT_TYPENAMES {
                assert!(
                    !default.contains(typename),
                    "{typename} in the default query"
                );
            }

            let with_part = build(true);
            for typename in typenames {
                assert!(
                    with_part.contains(&format!("... on {typename} {{")),
                    "{typename}"
                );
            }
            // Listed once in the count and once in the timeline's item types.
            assert_eq!(with_part.matches("ADDED_TO_PROJECT_V2_EVENT").count(), 2);
        }
        assert!(!pull_request_conversation_query(true).contains("ConvertedFromDraftEvent"));
    }

    #[derive(Deserialize, Debug, PartialEq)]
    struct Login {
        login: String,
    }

    const QUERY: &str = "query Viewer { viewer { login } }";

    #[tokio::test]
    async fn should_post_the_operation_and_return_typed_data() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(header("authorization", "Bearer ghp_mock"))
            .and(header("x-github-api-version", crate::github::API_VERSION))
            .and(header("user-agent", "GitThreads"))
            .and(body_partial_json(json!({
                "operationName": "Viewer",
                "query": QUERY,
                "variables": {"a": 1},
            })))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "data": {"viewer": {"login": "mockuser"}}
            })))
            .expect(1)
            .mount(&server)
            .await;
        let client = mock_client(&server.uri());
        let viewer: Viewer = client
            .graphql(
                "Viewer",
                QUERY,
                json!({"a": 1}),
                &SecretString::from("ghp_mock"),
            )
            .await
            .unwrap();
        assert_eq!(viewer.viewer.login, "mockuser");
    }

    #[test]
    fn should_keep_checks_data_only_when_every_error_is_in_the_stack() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let at = |path: Value| json!({"message": "No access", "type": "FORBIDDEN", "path": path});
        let stack = at(json!(["repository", "pullRequest", "stack"]));
        let below = at(json!([
            "repository",
            "pullRequest",
            "stack",
            "entries",
            "nodes",
            0,
            "pullRequest"
        ]));
        let rollup = at(json!(["repository", "pullRequest", "statusCheckRollup"]));
        let pathless = json!({"message": "No access", "type": "FORBIDDEN"});
        let data = json!({"viewer": {"login": "mockuser"}});
        let cases = [
            (json!([stack]), data.clone(), true),
            (json!([stack, below]), data.clone(), true),
            (json!([stack, rollup]), data.clone(), false),
            (json!([rollup]), data.clone(), false),
            (json!([pathless]), data, false),
            (json!([stack]), Value::Null, false),
        ];
        for (errors, data, kept) in cases {
            let server = runtime.block_on(MockServer::start());
            runtime.block_on(
                Mock::given(method("POST"))
                    .respond_with(
                        ResponseTemplate::new(200)
                            .set_body_json(json!({"data": data, "errors": errors})),
                    )
                    .mount(&server),
            );
            let client = mock_client(&server.uri());
            let token = SecretString::from("ghp_mock");
            let mut answer = None;

            let lines = crate::diagnostics::test_log::lines_on_this_thread(|| {
                let request = client.graphql_checks::<Viewer>("Viewer", QUERY, json!({}), &token);
                answer = Some(runtime.block_on(request));
            });

            let failures: Vec<&String> = lines
                .iter()
                .filter(|line| line.contains("request.failed"))
                .collect();
            assert_eq!(failures.len(), 1, "{errors}");
            assert!(
                failures[0]
                    .ends_with("request.failed api=graphql op=Viewer kind=forbidden status=200"),
                "{failures:?}"
            );
            let answer = answer.unwrap();
            if kept {
                assert_eq!(answer.unwrap().viewer.login, "mockuser", "{errors}");
            } else {
                assert_eq!(
                    answer.unwrap_err(),
                    RequestError::Forbidden("No access".to_owned()),
                    "{errors}"
                );
            }
        }
    }

    #[tokio::test]
    async fn should_map_an_errors_array_to_graphql() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "data": null,
                "errors": [{"message": "Field 'x' missing"}, {"message": "Second", "type": "NOT_FOUND"}]
            })))
            .mount(&server)
            .await;
        let client = mock_client(&server.uri());
        let error = client
            .graphql::<Viewer>("Viewer", QUERY, json!({}), &SecretString::from("ghp_mock"))
            .await
            .unwrap_err();
        assert_eq!(
            error,
            RequestError::untyped_graphql(&["Field 'x' missing", "Second"])
        );
    }

    #[test]
    fn should_classify_graphql_errors_by_a_missing_scope_before_the_first_error() {
        let error = |kind: Option<&str>, line: u32| GraphQlError {
            message: "message".to_owned(),
            kind: kind.map(str::to_owned),
            locations: Some(vec![GraphQlLocation { line }]),
            path: None,
        };
        let cases = [
            (
                vec![error(None, 3), error(Some("INSUFFICIENT_SCOPES"), 724)],
                GqlErrorType::InsufficientScopes,
                724,
            ),
            (
                vec![error(Some("SOMETHING_NEW"), 5), error(None, 9)],
                GqlErrorType::Other,
                5,
            ),
            (vec![error(None, 9)], GqlErrorType::Untyped, 9),
        ];
        for (errors, expected_type, expected_line) in cases {
            let count = errors.len();
            assert_eq!(
                map_errors(errors),
                RequestError::GraphQl {
                    messages: vec!["message".to_owned(); count],
                    error_type: expected_type,
                    line: Some(expected_line),
                }
            );
        }
    }

    #[tokio::test]
    async fn should_map_typed_graphql_errors_to_forbidden_and_not_found() {
        for (kind, expected) in [
            ("FORBIDDEN", RequestError::Forbidden("No access".to_owned())),
            ("NOT_FOUND", RequestError::NotFound),
        ] {
            let server = MockServer::start().await;
            Mock::given(method("POST"))
                .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                    "data": null,
                    "errors": [{"message": "No access", "type": kind}]
                })))
                .mount(&server)
                .await;
            let client = mock_client(&server.uri());
            let error = client
                .graphql::<Viewer>("Viewer", QUERY, json!({}), &SecretString::from("ghp_mock"))
                .await
                .unwrap_err();
            assert_eq!(error, expected);
        }
    }

    #[tokio::test]
    async fn should_map_a_rate_limited_error_type_to_rate_limited() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "errors": [{"type": "RATE_LIMITED", "message": "API rate limit exceeded"}]
            })))
            .mount(&server)
            .await;
        let client = mock_client(&server.uri());
        let error = client
            .graphql::<Viewer>("Viewer", QUERY, json!({}), &SecretString::from("ghp_mock"))
            .await
            .unwrap_err();
        assert!(matches!(error, RequestError::RateLimited { .. }));
    }

    #[tokio::test]
    async fn should_read_a_rate_limit_from_a_200_answer() {
        #[derive(Debug, PartialEq)]
        enum Outcome {
            Limited,
            LimitedUntilReset,
            LimitedOnBothApis,
            GraphQlError,
            Unexpected(RequestError),
        }
        let reset = Timestamp::now().as_second() + 600;
        let reset_header = reset.to_string();
        let neutral = "Request refused";
        let secondary = "You have exceeded a secondary rate limit.";
        let timeout =
            "Something went wrong while executing your query. This may be the result of a timeout";
        type Headers<'a> = &'a [(&'static str, &'a str)];
        let cases: [(&str, Option<&str>, &str, Headers, Outcome); 7] = [
            (
                "type RATE_LIMITED",
                Some("RATE_LIMITED"),
                neutral,
                &[],
                Outcome::Limited,
            ),
            (
                "type RATE_LIMIT",
                Some("RATE_LIMIT"),
                neutral,
                &[],
                Outcome::Limited,
            ),
            (
                "no points left until a reset",
                None,
                neutral,
                &[
                    ("x-ratelimit-remaining", "0"),
                    ("x-ratelimit-reset", &reset_header),
                ],
                Outcome::LimitedUntilReset,
            ),
            (
                "no points left and no reset",
                None,
                neutral,
                &[("x-ratelimit-remaining", "0")],
                Outcome::Limited,
            ),
            (
                "rate limit message alone",
                None,
                secondary,
                &[],
                Outcome::Limited,
            ),
            (
                "secondary limit with retry-after",
                None,
                secondary,
                &[("retry-after", "600")],
                Outcome::LimitedOnBothApis,
            ),
            (
                "timeout with points left",
                None,
                timeout,
                &[("x-ratelimit-remaining", "4000")],
                Outcome::GraphQlError,
            ),
        ];

        let mut outcomes = Vec::new();
        let mut expected = Vec::new();
        for (name, kind, message, headers, outcome) in cases {
            let mut error = json!({"message": message});
            if let Some(kind) = kind {
                error["type"] = json!(kind);
            }
            let mut response =
                ResponseTemplate::new(200).set_body_json(json!({"data": null, "errors": [error]}));
            for (header, value) in headers {
                response = response.insert_header(*header, *value);
            }
            let server = MockServer::start().await;
            Mock::given(method("POST"))
                .respond_with(response)
                .mount(&server)
                .await;
            let client = mock_client(&server.uri());

            let error = client
                .graphql::<Viewer>("Viewer", QUERY, json!({}), &SecretString::from("ghp_mock"))
                .await
                .unwrap_err();

            let holds_rest = client
                .gate
                .blocked_until(Api::Rest, Timestamp::now())
                .is_some();
            let actual = match error {
                RequestError::RateLimited { .. } if holds_rest => Outcome::LimitedOnBothApis,
                RequestError::RateLimited { resume_at } if resume_at.as_second() == reset => {
                    Outcome::LimitedUntilReset
                }
                RequestError::RateLimited { .. } => Outcome::Limited,
                error if error == RequestError::untyped_graphql(&[message]) => {
                    Outcome::GraphQlError
                }
                error => Outcome::Unexpected(error),
            };
            outcomes.push((name, actual));
            expected.push((name, outcome));
        }

        assert_eq!(outcomes, expected);
    }

    #[tokio::test]
    async fn should_use_partial_data_that_spent_the_last_point() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(
                ResponseTemplate::new(200)
                    .insert_header("x-ratelimit-remaining", "0")
                    .set_body_json(json!({
                        "data": {
                            "t0": null,
                            "t1": {"issueOrPullRequest": {"__typename": "Issue", "viewerDidAuthor": false, "state": "OPEN", "stateReason": null}}
                        },
                        "errors": [{"message": "Something went wrong", "path": ["t0"]}]
                    })),
            )
            .mount(&server)
            .await;

        let outcomes = mock_client(&server.uri())
            .state_batch(
                &SecretString::from("ghp_mock"),
                &[
                    item("o", 1, ActivityKind::IssueOrPullRequest),
                    item("o", 2, ActivityKind::IssueOrPullRequest),
                ],
            )
            .await
            .unwrap();

        assert_eq!(
            outcomes[0],
            Err(RequestError::untyped_graphql(&["Something went wrong"]))
        );
        assert!(outcomes[1].is_ok());
    }

    fn compact(query: &str) -> String {
        query.split_whitespace().collect()
    }

    fn item(owner: &'static str, number: i64, kind: ActivityKind) -> ActivityItem<'static> {
        ActivityItem {
            owner,
            name: "r",
            number,
            kind,
        }
    }

    #[test]
    fn should_build_one_alias_per_item_with_variables_and_only_the_used_fragments() {
        let (query, variables) = activity_batch_query(&[
            item("o", 7, ActivityKind::IssueOrPullRequest),
            item("x\") { evil }", 9, ActivityKind::Discussion),
            item("o", 8, ActivityKind::IssueOrPullRequest),
        ]);

        let compacted = compact(&query);
        assert!(query.starts_with(
            "query ActivityBatch($o0: String!, $n0: String!, $k0: Int!, $o1: String!, $n1: String!, $k1: Int!, $o2: String!, $n2: String!, $k2: Int!) {"
        ));
        assert!(compacted.contains("rateLimit{costremaining}"));
        assert!(compacted.contains(
            "t0:repository(owner:$o0,name:$n0){issueOrPullRequest(number:$k0){...IssueActivityFields}}"
        ));
        assert!(compacted.contains(
            "t1:repository(owner:$o1,name:$n1){discussion(number:$k1){...DiscussionActivityFields}}"
        ));
        assert!(compacted.contains(
            "t2:repository(owner:$o2,name:$n2){issueOrPullRequest(number:$k2){...IssueActivityFields}}"
        ));
        assert_eq!(
            query
                .matches("fragment IssueActivityFields on IssueOrPullRequest")
                .count(),
            1
        );
        assert_eq!(
            query
                .matches("fragment DiscussionActivityFields on Discussion")
                .count(),
            1
        );
        assert!(!query.contains("evil"));
        assert_eq!(
            variables,
            json!({
                "o0": "o", "n0": "r", "k0": 7,
                "o1": "x\") { evil }", "n1": "r", "k1": 9,
                "o2": "o", "n2": "r", "k2": 8,
            })
        );
    }

    #[test]
    fn should_ask_about_one_alias_per_branch_with_owner_name_and_branch_as_variables() {
        let branch = |owner, branch| BranchRef {
            owner,
            name: "r",
            branch,
        };

        let (query, variables) =
            branch_pull_requests_batch_query(&[branch("o", "fix"), branch("p", "x\") { evil }")]);

        let compacted = compact(&query);
        assert!(query.starts_with(
            "query BranchPullRequestsBatch($o0: String!, $n0: String!, $b0: String!, $o1: String!, $n1: String!, $b1: String!) {"
        ));
        assert!(compacted.contains("rateLimit{costremaining}"));
        for index in 0..2 {
            assert!(compacted.contains(&format!(
                "t{index}:repository(owner:$o{index},name:$n{index}){{pullRequests(headRefName:$b{index},first:10,orderBy:{{field:UPDATED_AT,direction:DESC}}){{nodes{{...CommitPullRequestFields}}}}}}"
            )));
        }
        assert_eq!(
            query
                .matches("fragment CommitPullRequestFields on PullRequest")
                .count(),
            1
        );
        assert!(!query.contains("evil"));
        assert_eq!(
            variables,
            json!({
                "o0": "o", "n0": "r", "b0": "fix",
                "o1": "p", "n1": "r", "b1": "x\") { evil }",
            })
        );
    }

    #[test]
    fn should_leave_out_the_fragment_of_a_kind_the_batch_does_not_use() {
        let (issues, _) = activity_batch_query(&[item("o", 1, ActivityKind::IssueOrPullRequest)]);
        let (discussions, _) = activity_batch_query(&[item("o", 1, ActivityKind::Discussion)]);

        assert!(issues.contains("fragment IssueActivityFields"));
        assert!(!issues.contains("DiscussionActivityFields"));
        assert!(discussions.contains("fragment DiscussionActivityFields"));
        assert!(!discussions.contains("IssueActivityFields"));
    }

    fn open_issue(body: &str) -> Value {
        json!({"issueOrPullRequest": {
            "__typename": "Issue", "viewerDidAuthor": false, "state": "OPEN", "stateReason": null,
            "body": body, "createdAt": "2026-11-01T00:00:00Z", "timelineItems": {"nodes": []}
        }})
    }

    async fn batch_with(
        response: Value,
        items: &[ActivityItem<'_>],
    ) -> Result<Vec<Result<ActivityFacts, RequestError>>, RequestError> {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(json!({"operationName": "ActivityBatch"})))
            .respond_with(ResponseTemplate::new(200).set_body_json(response))
            .expect(1)
            .mount(&server)
            .await;
        mock_client(&server.uri())
            .activity_batch(&SecretString::from("ghp_mock"), &never_read(items))
            .await
    }

    fn never_read<'a>(items: &[ActivityItem<'a>]) -> Vec<ActivityRead<'a>> {
        items
            .iter()
            .map(|item| ActivityRead {
                item: *item,
                anchor: None,
            })
            .collect()
    }

    #[tokio::test]
    async fn should_give_each_alias_its_own_result_in_order() {
        let issue = |number| item("o", number, ActivityKind::IssueOrPullRequest);
        let items = [
            issue(1),
            issue(2),
            issue(3),
            item("o", 4, ActivityKind::Discussion),
            issue(5),
            issue(6),
            issue(7),
        ];
        let results = batch_with(
            json!({
                "data": {
                    "rateLimit": {"cost": 1, "remaining": 4000},
                    "t0": open_issue("first"),
                    "t1": {"issueOrPullRequest": null},
                    "t2": null,
                    "t3": {"discussion": {
                        "viewerDidAuthor": true, "body": "post", "createdAt": "2026-11-01T00:00:00Z",
                        "comments": {"pageInfo": {"hasPreviousPage": true}, "nodes": [
                            {"id": "DC_2", "body": "later", "createdAt": "2026-11-04T00:00:00Z", "replies": null},
                            {"id": "DC_1", "body": "c", "createdAt": "2026-11-02T00:00:00Z",
                            "url": "https://github.com/o/r/discussions/4#discussioncomment-1",
                            "replies": {"nodes": [{"id": "DR_1", "body": "reply", "createdAt": "2026-11-03T00:00:00Z",
                                "url": "https://github.com/o/r/discussions/4#discussioncomment-2"}]}}]}
                    }},
                    "t4": {"issueOrPullRequest": null},
                    "t5": {"issueOrPullRequest": {"__typename": "Issue"}},
                    "t6": open_issue("last"),
                },
                "errors": [
                    {"type": "NOT_FOUND", "message": "No issue", "path": ["t1", "issueOrPullRequest"]},
                    {"type": "FORBIDDEN", "message": "No access", "path": ["t2"]},
                    {"type": "SOMETHING", "message": "Not tied to an alias", "path": ["rateLimit", 0]},
                    {"message": "No path"}
                ]
            }),
            &items,
        )
        .await
        .unwrap();

        assert_eq!(results.len(), 7);
        assert_eq!(
            results[0].as_ref().unwrap().latest_comment_body.as_deref(),
            Some("first")
        );
        assert_eq!(results[1], Err(RequestError::NotFound));
        assert_eq!(
            results[2],
            Err(RequestError::Forbidden("No access".to_owned()))
        );
        let discussion = results[3].as_ref().unwrap();
        assert!(discussion.is_author);
        let ids: Vec<&str> = discussion.events.iter().map(ActivityEvent::id).collect();
        assert_eq!(ids, ["post", "DC_2", "DC_1", "DR_1"]);
        assert_eq!(
            urls_of(discussion),
            [
                None,
                None,
                Some("https://github.com/o/r/discussions/4#discussioncomment-1"),
                Some("https://github.com/o/r/discussions/4#discussioncomment-2")
            ]
        );
        assert_eq!(
            discussion.window_start.as_deref(),
            Some("2026-11-02T00:00:00Z")
        );
        assert_eq!(discussion.latest_comment_body.as_deref(), Some("later"));
        assert_eq!(results[4], Err(RequestError::NotFound));
        assert_eq!(
            results[5],
            Err(RequestError::Http {
                status: 200,
                message: "unexpected response body".to_owned()
            })
        );
        assert_eq!(
            results[6].as_ref().unwrap().latest_comment_body.as_deref(),
            Some("last")
        );
    }

    #[tokio::test]
    async fn should_carry_node_ids_of_every_timeline_shape_into_events() {
        let timeline = json!([
            {"__typename": "IssueComment", "id": "IC_1", "body": "hi", "createdAt": "2026-11-02T00:00:00Z",
                "url": "https://github.com/o/r/pull/1#issuecomment-1"},
            null,
            {"__typename": "PullRequestReview", "id": "PRR_1", "body": "", "createdAt": "2026-11-03T00:00:00Z",
                "url": "https://github.com/o/r/pull/1#pullrequestreview-2",
                "comments": {"nodes": [{"id": "PRRC_1", "body": "inline", "createdAt": "2026-11-03T00:00:01Z",
                    "url": "https://github.com/o/r/pull/1#discussion_r3"}]}},
            {"__typename": "PullRequestReview", "id": "PRR_2", "body": "looks good", "createdAt": "2026-11-03T01:00:00Z",
                "url": "https://github.com/o/r/pull/1#pullrequestreview-4",
                "comments": {"nodes": []}},
            {"__typename": "ReviewRequestedEvent", "id": "RRE_1", "createdAt": "2026-11-04T00:00:00Z",
                "requestedReviewer": {"__typename": "User", "login": "me"}},
            {"__typename": "ReviewRequestedEvent", "id": "RRE_2", "createdAt": "2026-11-04T00:00:00Z",
                "requestedReviewer": {"__typename": "Team", "combinedSlug": "o/web"}},
            {"__typename": "ReviewRequestedEvent", "id": "RRE_3", "createdAt": "2026-11-04T00:00:00Z",
                "requestedReviewer": {"__typename": "Bot"}},
            {"__typename": "ReviewRequestedEvent", "id": "RRE_4", "createdAt": "2026-11-04T00:00:00Z",
                "requestedReviewer": null},
            {"__typename": "AssignedEvent", "id": "AE_1", "createdAt": "2026-11-05T00:00:00Z",
                "assignee": {"__typename": "User", "login": "me"}}
        ]);
        let results = batch_with(
            json!({"data": {"t0": {"issueOrPullRequest": {
                "__typename": "PullRequest", "viewerDidAuthor": false, "state": "OPEN",
                "body": "opening", "createdAt": "2026-11-01T00:00:00Z",
                "timelineItems": {"nodes": timeline}
            }}}}),
            &[item("o", 1, ActivityKind::IssueOrPullRequest)],
        )
        .await
        .unwrap();

        let facts = results[0].as_ref().unwrap();
        let expected_urls = [
            None,
            Some("https://github.com/o/r/pull/1#issuecomment-1"),
            Some("https://github.com/o/r/pull/1#discussion_r3"),
            Some("https://github.com/o/r/pull/1#pullrequestreview-4"),
        ];
        let ids: Vec<&str> = facts.events.iter().map(ActivityEvent::id).collect();
        assert_eq!(
            ids,
            [
                "post", "IC_1", "PRR_1", "PRRC_1", "PRR_2", "RRE_1", "RRE_2", "RRE_3", "RRE_4",
                "AE_1"
            ]
        );
        assert_eq!(urls_of(facts), expected_urls);
        assert!(facts.events.contains(&ActivityEvent::ReviewRequested {
            actor: None,
            id: "RRE_2".to_owned(),
            user_login: None,
            team: Some("o/web".to_owned()),
            created_at: "2026-11-04T00:00:00Z".to_owned(),
        }));
        assert!(facts.events.contains(&ActivityEvent::Review {
            actor: None,
            id: "PRR_1".to_owned(),
            url: Some("https://github.com/o/r/pull/1#pullrequestreview-2".to_owned()),
            created_at: "2026-11-03T00:00:00Z".to_owned(),
            by_bot: false,
            state: ReviewState::Commented,
            body: String::new(),
        }));
        let anchor = Some("2026-11-02T12:00:00Z");
        assert_eq!(
            crate::classify::first_new_fragment(
                &facts.events,
                &crate::classify::Mentions::new("", &[]),
                anchor,
                None
            )
            .as_deref(),
            Some("pullrequestreview-2")
        );
        assert_eq!(facts.latest_comment_body.as_deref(), Some("looks good"));
    }

    #[tokio::test]
    async fn should_add_only_the_replies_the_timeline_left_out() {
        let review = |id: &str, state: &str, body: &str, comment: &str, reply_to: Value| {
            json!({"id": id, "state": state, "body": body, "comments": {"nodes": [
                {"id": comment, "body": comment, "createdAt": "2026-11-05T00:00:00Z", "replyTo": reply_to}
            ]}})
        };
        let starter = json!({"id": "PRRC_0"});
        let results = batch_with(
            json!({"data": {"t0": {"issueOrPullRequest": {
                "__typename": "PullRequest", "viewerDidAuthor": false, "state": "OPEN",
                "body": "opening", "createdAt": "2026-11-01T00:00:00Z",
                "timelineItems": {"nodes": [
                    {"__typename": "PullRequestReview", "id": "PRR_shown", "state": "COMMENTED", "body": "",
                        "createdAt": "2026-11-04T00:00:00Z",
                        "comments": {"nodes": [{"id": "shown", "body": "shown", "createdAt": "2026-11-04T00:00:00Z"}]}}
                ]},
                "reviews": {"nodes": [
                    review("PRR_shown", "COMMENTED", "", "shown", starter.clone()),
                    review("PRR_starter", "COMMENTED", "", "starts a thread", Value::Null),
                    review("PRR_body", "COMMENTED", "see below", "with a body", starter.clone()),
                    review("PRR_verdict", "APPROVED", "", "with a verdict", starter.clone()),
                    review("PRR_draft", "PENDING", "", "unsent", starter.clone()),
                    review("PRR_reply", "COMMENTED", "", "reply", starter),
                ]}
            }}}}),
            &[item("o", 1, ActivityKind::IssueOrPullRequest)],
        )
        .await
        .unwrap();

        let facts = results[0].as_ref().unwrap();
        let ids: Vec<&str> = facts.events.iter().map(ActivityEvent::id).collect();
        assert_eq!(ids, ["post", "PRR_shown", "shown", "reply"]);
        assert_eq!(facts.latest_comment_body.as_deref(), Some("reply"));
    }

    fn urls_of(facts: &ActivityFacts) -> Vec<Option<&str>> {
        facts
            .events
            .iter()
            .filter_map(|event| match event {
                ActivityEvent::Comment { url, .. } => Some(url.as_deref()),
                ActivityEvent::Review { url, body, .. } if !body.is_empty() => Some(url.as_deref()),
                _ => None,
            })
            .collect()
    }

    #[tokio::test]
    async fn should_parse_a_comment_without_a_url_as_none() {
        let results = batch_with(
            json!({"data": {"t0": {"issueOrPullRequest": {
                "__typename": "Issue", "viewerDidAuthor": false, "state": "OPEN", "stateReason": null,
                "body": "b", "createdAt": "2026-11-01T00:00:00Z",
                "timelineItems": {"nodes": [
                    {"__typename": "IssueComment", "id": "IC_1", "body": "x", "createdAt": "2026-11-02T00:00:00Z"}
                ]}
            }}}}),
            &[item("o", 1, ActivityKind::IssueOrPullRequest)],
        )
        .await
        .unwrap();

        assert_eq!(urls_of(results[0].as_ref().unwrap()), [None, None]);
    }

    async fn window_start_of(timeline_items: Value) -> Option<String> {
        let results = batch_with(
            json!({"data": {"t0": {"issueOrPullRequest": {
                "__typename": "Issue", "viewerDidAuthor": false, "state": "OPEN", "stateReason": null,
                "body": "b", "createdAt": "2026-11-01T00:00:00Z",
                "timelineItems": timeline_items
            }}}}),
            &[item("o", 1, ActivityKind::IssueOrPullRequest)],
        )
        .await
        .unwrap();
        results[0].as_ref().unwrap().window_start.clone()
    }

    #[tokio::test]
    async fn should_report_the_oldest_timeline_item_only_when_older_items_exist() {
        let nodes = json!([
            {"__typename": "IssueComment", "id": "IC_2", "body": "b", "createdAt": "2026-11-04T00:00:00Z"},
            {"__typename": "IssueComment", "id": "IC_1", "body": "a", "createdAt": "2026-11-03T00:00:00Z"}
        ]);
        assert_eq!(
            window_start_of(json!({"pageInfo": {"hasPreviousPage": true}, "nodes": nodes})).await,
            Some("2026-11-03T00:00:00Z".to_owned())
        );
        assert_eq!(
            window_start_of(json!({"pageInfo": {"hasPreviousPage": false}, "nodes": nodes})).await,
            None
        );
        assert_eq!(window_start_of(json!({"nodes": nodes})).await, None);
    }

    #[tokio::test]
    async fn should_read_earlier_pages_until_the_window_reaches_the_anchor_or_the_page_limit() {
        let comment = |day: i64| {
            json!({"__typename": "IssueComment", "id": format!("IC_{day}"), "body": "b",
                   "createdAt": format!("2026-11-{day:02}T00:00:00Z")})
        };
        // Page `cN` holds one comment on day 20 - N and always has an older page.
        let earlier = move |request: &wiremock::Request| {
            let body: Value = serde_json::from_slice(&request.body).unwrap();
            let page: i64 = body["variables"]["c0"].as_str().unwrap()[1..]
                .parse()
                .unwrap();
            ResponseTemplate::new(200).set_body_json(json!({"data": {"t0": {"issueOrPullRequest": {
                "__typename": "Issue", "timelineItems": {
                    "pageInfo": {"hasPreviousPage": true, "startCursor": format!("c{}", page + 1)},
                    "nodes": [comment(20 - page)]
                }
            }}}}))
        };
        // (name, anchor, earlier pages read, window start after the check)
        let cases = [
            (
                "window already reaches the anchor",
                Some("2026-11-20T00:00:00Z"),
                0,
                "2026-11-20T00:00:00Z",
            ),
            (
                "anchor two pages back",
                Some("2026-11-18T00:00:00Z"),
                2,
                "2026-11-18T00:00:00Z",
            ),
            (
                "never read",
                None,
                MAX_EARLIER_PAGES,
                "2026-11-16T00:00:00Z",
            ),
        ];
        for (name, anchor, pages, window_start) in cases {
            let server = MockServer::start().await;
            Mock::given(method("POST"))
                .and(path("/graphql"))
                .and(body_partial_json(json!({"operationName": "ActivityBatch"})))
                .respond_with(ResponseTemplate::new(200).set_body_json(json!({"data": {"t0": {"issueOrPullRequest": {
                    "__typename": "Issue", "viewerDidAuthor": false, "state": "OPEN", "stateReason": null,
                    "body": "b", "createdAt": "2026-11-01T00:00:00Z",
                    "timelineItems": {
                        "pageInfo": {"hasPreviousPage": true, "startCursor": "c1"},
                        "nodes": [comment(20), comment(21)]
                    }
                }}}})))
                .mount(&server)
                .await;
            Mock::given(method("POST"))
                .and(path("/graphql"))
                .and(body_partial_json(json!({"operationName": "ActivityPages"})))
                .respond_with(earlier)
                .expect(pages as u64)
                .mount(&server)
                .await;

            let results = mock_client(&server.uri())
                .activity_batch(
                    &SecretString::from("ghp_mock"),
                    &[ActivityRead {
                        item: item("o", 1, ActivityKind::IssueOrPullRequest),
                        anchor,
                    }],
                )
                .await
                .unwrap();

            let facts = results[0].as_ref().unwrap();
            assert_eq!(facts.window_start.as_deref(), Some(window_start), "{name}");
            // The opening post, the first window, and one comment per earlier page.
            assert_eq!(facts.events.len(), 3 + pages, "{name}");
            server.verify().await;
        }
    }

    #[tokio::test]
    async fn should_read_the_earlier_comments_and_replies_of_a_discussion() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(json!({"operationName": "ActivityBatch"})))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"data": {"t0": {"discussion": {
                "viewerDidAuthor": false, "body": "b", "createdAt": "2026-11-01T00:00:00Z",
                "comments": {
                    "pageInfo": {"hasPreviousPage": true, "startCursor": "c1"},
                    "nodes": [{"id": "DC_3", "body": "b", "createdAt": "2026-11-03T00:00:00Z", "replies": {"nodes": []}}]
                }
            }}}})))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(json!({"operationName": "ActivityPages", "variables": {"c0": "c1"}})))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"data": {"t0": {"discussion": {
                "comments": {
                    "pageInfo": {"hasPreviousPage": false, "startCursor": "c2"},
                    "nodes": [{"id": "DC_2", "body": "b", "createdAt": "2026-11-02T00:00:00Z", "replies": {"nodes": [
                        {"id": "DR_1", "body": "hey @mockuser", "createdAt": "2026-11-02T01:00:00Z"}
                    ]}}]
                }
            }}}})))
            .expect(1)
            .mount(&server)
            .await;

        let results = mock_client(&server.uri())
            .activity_batch(
                &SecretString::from("ghp_mock"),
                &never_read(&[item("o", 1, ActivityKind::Discussion)]),
            )
            .await
            .unwrap();

        let facts = results[0].as_ref().unwrap();
        let ids: Vec<&str> = facts.events.iter().map(ActivityEvent::id).collect();
        assert_eq!(ids, ["post", "DC_3", "DC_2", "DR_1"]);
        assert_eq!(facts.window_start, None);
    }

    #[tokio::test]
    async fn should_fail_a_thread_whose_timeline_node_has_no_id() {
        let results = batch_with(
            json!({"data": {"t0": {"issueOrPullRequest": {
                "__typename": "Issue", "viewerDidAuthor": false, "state": "OPEN", "stateReason": null,
                "body": "b", "createdAt": "2026-11-01T00:00:00Z",
                "timelineItems": {"nodes": [{"__typename": "IssueComment", "body": "x", "createdAt": "2026-11-02T00:00:00Z"}]}
            }}}}),
            &[item("o", 1, ActivityKind::IssueOrPullRequest)],
        )
        .await
        .unwrap();
        assert!(matches!(
            results[0],
            Err(RequestError::Http { status: 200, .. })
        ));
    }

    #[tokio::test]
    async fn should_map_a_non_typed_alias_error_to_graphql() {
        let results = batch_with(
            json!({
                "data": {"t0": null},
                "errors": [{"message": "Something went wrong", "path": ["t0", "issueOrPullRequest"]}]
            }),
            &[item("o", 1, ActivityKind::IssueOrPullRequest)],
        )
        .await
        .unwrap();

        assert_eq!(
            results,
            vec![Err(RequestError::untyped_graphql(&[
                "Something went wrong"
            ]))]
        );
    }

    #[tokio::test]
    async fn should_fail_the_whole_batch_on_a_rate_limited_error() {
        let error = batch_with(
            json!({
                "data": {"rateLimit": {"cost": 1, "remaining": 0}, "t0": null},
                "errors": [{"type": "RATE_LIMITED", "message": "API rate limit exceeded"}]
            }),
            &[item("o", 1, ActivityKind::IssueOrPullRequest)],
        )
        .await
        .unwrap_err();

        assert!(matches!(error, RequestError::RateLimited { .. }));
    }

    #[tokio::test]
    async fn should_fail_the_whole_batch_on_an_unscoped_error_with_null_data() {
        let items = [
            item("o", 1, ActivityKind::IssueOrPullRequest),
            item("o", 2, ActivityKind::Discussion),
        ];
        for (errors, expected) in [
            (
                json!([{"type": "FORBIDDEN", "message": "SAML enforcement"}]),
                RequestError::Forbidden("SAML enforcement".to_owned()),
            ),
            (
                json!([{"type": "NOT_FOUND", "message": "Gone"}]),
                RequestError::NotFound,
            ),
            (
                json!([{"message": "Parse error"}]),
                RequestError::untyped_graphql(&["Parse error"]),
            ),
        ] {
            let error = batch_with(json!({"data": null, "errors": errors}), &items)
                .await
                .unwrap_err();

            assert_eq!(error, expected);
        }
    }

    #[tokio::test]
    async fn should_record_the_budget_from_a_batch() {
        for (name, remaining, body) in [
            ("activity batch", 321, json!({"t0": open_issue("x")})),
            (
                "state batch",
                4321,
                json!({"t0": {"discussion": {"viewerDidAuthor": false}}}),
            ),
        ] {
            let mut data = body;
            data["rateLimit"] = json!({"cost": 1, "remaining": remaining});
            let server = MockServer::start().await;
            Mock::given(method("POST"))
                .and(path("/graphql"))
                .respond_with(ResponseTemplate::new(200).set_body_json(json!({"data": data})))
                .mount(&server)
                .await;
            let client = mock_client(&server.uri());

            if name == "activity batch" {
                client
                    .activity_batch(
                        &SecretString::from("ghp_mock"),
                        &never_read(&[item("o", 1, ActivityKind::IssueOrPullRequest)]),
                    )
                    .await
                    .unwrap();
            } else {
                client
                    .state_batch(
                        &SecretString::from("ghp_mock"),
                        &[item("o", 1, ActivityKind::Discussion)],
                    )
                    .await
                    .unwrap();
            }

            assert_eq!(client.graphql_remaining(), Some(remaining), "case {name}");
        }
    }

    #[test]
    fn should_build_a_state_batch_with_the_same_aliases_variables_and_state_fragments() {
        let (query, variables) = state_batch_query(&[
            item("o", 7, ActivityKind::IssueOrPullRequest),
            item("o", 9, ActivityKind::Discussion),
        ]);

        let compacted = compact(&query);
        assert!(query.starts_with(
            "query StateBatch($o0: String!, $n0: String!, $k0: Int!, $o1: String!, $n1: String!, $k1: Int!) {"
        ));
        assert!(compacted.contains("rateLimit{costremaining}"));
        assert!(compacted.contains(
            "t0:repository(owner:$o0,name:$n0){issueOrPullRequest(number:$k0){...IssueStateFields}}"
        ));
        assert!(compacted.contains(
            "t1:repository(owner:$o1,name:$n1){discussion(number:$k1){...DiscussionStateFields}}"
        ));
        assert!(!query.contains("Activity"));
        assert!(!query.contains("timelineItems"));
        assert_eq!(
            variables,
            json!({"o0": "o", "n0": "r", "k0": 7, "o1": "o", "n1": "r", "k1": 9})
        );
    }

    #[test]
    fn should_build_a_branch_batch_that_reads_only_the_head_branch() {
        let (query, variables) =
            branch_batch_query(&[item("o", 7, ActivityKind::IssueOrPullRequest)]);

        let compacted = compact(&query);
        assert!(query.starts_with("query BranchBatch($o0: String!, $n0: String!, $k0: Int!) {"));
        assert!(compacted.contains(
            "t0:repository(owner:$o0,name:$n0){issueOrPullRequest(number:$k0){...IssueBranchFields}}"
        ));
        assert_eq!(
            compact(ISSUE_BRANCH_FIELDS),
            "fragmentIssueBranchFieldsonIssueOrPullRequest{__typename...onPullRequest{headRefOidheadRef{idnametarget{oid}refUpdateRule{allowsDeletions}rules(first:100){nodes{type}}}headRepository{viewerPermissiondefaultBranchRef{name}}}}"
        );
        assert_eq!(variables, json!({"o0": "o", "n0": "r", "k0": 7}));
    }

    #[tokio::test]
    async fn should_read_the_draft_flag_and_every_rollup_state_of_a_check_status_batch() {
        use ThreadCheckStatus::{Failing, Passing, Running};
        let cases = [
            (Some("SUCCESS"), false, Some(Passing)),
            (Some("FAILURE"), false, Some(Failing)),
            (Some("ERROR"), false, Some(Failing)),
            (Some("PENDING"), true, Some(Running)),
            (Some("EXPECTED"), false, Some(Running)),
            (None, true, None),
        ];
        let items: Vec<ActivityItem<'_>> = (0..)
            .zip(cases)
            .map(|(number, _)| item("o", number, ActivityKind::IssueOrPullRequest))
            .collect();
        let mut data = serde_json::Map::new();
        for (index, (state, is_draft, _)) in cases.iter().enumerate() {
            let rollup = state.map(|state| json!({"state": state}));
            data.insert(
                format!("t{index}"),
                json!({"issueOrPullRequest": {
                    "__typename": "PullRequest",
                    "state": "OPEN",
                    "isDraft": is_draft,
                    "commits": {"nodes": [{"commit": {"statusCheckRollup": rollup}}]},
                }}),
            );
        }
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(
                json!({"operationName": "CheckStatusBatch"}),
            ))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"data": data})))
            .mount(&server)
            .await;

        let outcomes = mock_client(&server.uri())
            .check_status_batch(&SecretString::from("ghp_mock"), &items)
            .await
            .unwrap();

        for ((state, is_draft, checks), outcome) in cases.into_iter().zip(outcomes) {
            let expected = PullRequestStatus {
                state: Some(SubjectState::Open),
                is_draft,
                checks,
            };
            assert_eq!(outcome, Ok(expected), "{state:?}");
        }
    }

    /// A pull request of the repository, on `branch` with `head` as its newest commit.
    fn commit_pull_request_json(number: i64, branch: &str, head: &str, is_fork: bool) -> Value {
        json!({
            "number": number, "title": "Fix login", "isCrossRepository": is_fork,
            "headRefName": branch, "headRefOid": head, "viewerDidAuthor": true,
            "author": {"__typename": "User", "login": "mockuser", "avatarUrl": "https://a/m"},
            "authorAssociation": "MEMBER", "state": "OPEN", "isDraft": false,
            "baseRepository": {"viewerPermission": "WRITE"},
        })
    }

    #[test]
    fn should_leave_the_labels_unknown_for_a_pull_request_read_without_them() {
        let node = commit_pull_request_json(7, "fix", "abc", false);

        let found: BranchPullRequest = serde_json::from_value::<CommitPullRequest>(node)
            .unwrap()
            .into();

        assert_eq!(found.pull_request.facts.labels, None);
    }

    #[tokio::test]
    async fn should_name_the_pull_request_of_a_commit_only_when_exactly_one_fits() {
        let own = |number| commit_pull_request_json(number, "fix", "abc", false);
        let fork = || commit_pull_request_json(7, "fix", "abc", true);
        let moved_on = || commit_pull_request_json(7, "fix", "newer", false);
        // Each case: pull requests with the branch, pull requests with the commit, whether a pull
        // request started a run of the commit, and the expected number.
        let cases = [
            ("named twice", vec![own(7)], vec![own(7)], false, Some(7)),
            ("head commit alone", vec![own(7)], vec![], false, Some(7)),
            (
                "newer commits since",
                vec![moved_on()],
                vec![moved_on()],
                false,
                Some(7),
            ),
            ("reused branch name", vec![moved_on()], vec![], false, None),
            (
                "merged into the branch the run was on",
                vec![],
                vec![commit_pull_request_json(7, "other", "abc", false)],
                false,
                None,
            ),
            ("two fit", vec![own(7), own(8)], vec![], false, None),
            ("fork, push run", vec![fork()], vec![], false, None),
            (
                "fork, pull request run",
                vec![fork()],
                vec![],
                true,
                Some(7),
            ),
        ];
        for (name, with_branch, with_commit, from_pull_request, expected) in cases {
            let server = MockServer::start().await;
            Mock::given(method("POST"))
                .and(path("/graphql"))
                .and(body_partial_json(json!({
                    "operationName": "CommitPullRequests",
                    "variables": {"owner": "o", "name": "r", "oid": "abc"},
                })))
                .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                    "data": {"repository": {
                        "object": {"associatedPullRequests": {"nodes": with_commit}},
                    }},
                })))
                .mount(&server)
                .await;

            let with_branch: Vec<BranchPullRequest> = with_branch
                .into_iter()
                .map(|node| {
                    serde_json::from_value::<CommitPullRequest>(node)
                        .unwrap()
                        .into()
                })
                .collect();

            let found = mock_client(&server.uri())
                .commit_pull_request(
                    &SecretString::from("ghp_mock"),
                    BranchRef {
                        owner: "o",
                        name: "r",
                        branch: "fix",
                    },
                    "abc",
                    from_pull_request,
                    &with_branch,
                )
                .await
                .unwrap();

            assert_eq!(found.map(|found| found.number), expected, "{name}");
        }
    }

    async fn state_with(
        response: Value,
        items: &[ActivityItem<'_>],
    ) -> Result<Vec<Result<StateFacts, RequestError>>, RequestError> {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(json!({"operationName": "StateBatch"})))
            .respond_with(ResponseTemplate::new(200).set_body_json(response))
            .expect(1)
            .mount(&server)
            .await;
        mock_client(&server.uri())
            .state_batch(&SecretString::from("ghp_mock"), items)
            .await
    }

    fn state_facts(
        is_author: bool,
        state: SubjectState,
        close_reason: Option<CloseReason>,
        is_draft: bool,
    ) -> StateFacts {
        StateFacts {
            is_author,
            bot: None,
            author: None,
            can_write_base: false,
            state: Some(state),
            close_reason,
            is_draft,
            head_branch_exists: (state == SubjectState::Merged).then_some(false),
            head_branch_deletable: (state == SubjectState::Merged).then_some(false),
            head_oid: None,
            labels: None,
        }
    }

    #[test]
    fn should_read_a_normalized_bot_login_only_from_a_bot_author() {
        let cases = [
            (
                json!({
                    "__typename": "Bot", "login": "Dependabot[bot]",
                    "avatarUrl": "https://avatars.githubusercontent.com/in/29110",
                }),
                Some((
                    "dependabot",
                    "https://avatars.githubusercontent.com/in/29110",
                )),
            ),
            (
                json!({
                    "__typename": "User", "login": "octocat",
                    "avatarUrl": "https://avatars.githubusercontent.com/u/583231",
                }),
                None,
            ),
            (Value::Null, None),
        ];
        for (author, expected) in cases {
            let issue = json!({
                "viewerDidAuthor": false, "author": author, "state": "OPEN", "stateReason": null,
            });
            let facts = serde_json::from_value::<IssueState>(issue)
                .unwrap()
                .into_facts();
            let bot = facts
                .bot
                .as_ref()
                .map(|bot| (bot.login.as_str(), bot.avatar_url.as_str()));
            assert_eq!(bot, expected, "{author}");
        }
    }

    #[test]
    fn should_mark_a_comment_or_review_by_its_author_type() {
        let cases = [
            (json!({"__typename": "Bot", "login": "octo"}), true),
            (json!({"__typename": "User", "login": "octo"}), false),
            (Value::Null, false),
        ];
        for (author, expected) in cases {
            let comment = json!({
                "__typename": "IssueComment", "id": "IC_1", "body": "hi",
                "createdAt": "2026-11-20T10:00:00Z", "author": author,
            });
            let review = json!({
                "__typename": "PullRequestReview", "id": "PRR_1", "body": "",
                "createdAt": "2026-11-20T10:00:00Z", "author": author,
            });
            for node in [comment, review] {
                let events = serde_json::from_value::<TimelineNode>(node)
                    .unwrap()
                    .into_events();
                let by_bot = match &events[0] {
                    ActivityEvent::Comment { by_bot, .. }
                    | ActivityEvent::Review { by_bot, .. } => *by_bot,
                    other => panic!("unexpected event {other:?}"),
                };
                assert_eq!(by_bot, expected, "{author}");
            }
        }
    }

    fn events_of(node: Value) -> Vec<ActivityEvent> {
        serde_json::from_value::<TimelineNode>(node)
            .unwrap()
            .into_events()
    }

    #[test]
    fn should_read_every_review_state() {
        let cases = [
            ("COMMENTED", ReviewState::Commented),
            ("APPROVED", ReviewState::Approved),
            ("CHANGES_REQUESTED", ReviewState::ChangesRequested),
            ("DISMISSED", ReviewState::Dismissed),
            ("PENDING", ReviewState::Pending),
        ];
        for (raw, expected) in cases {
            let events = events_of(json!({
                "__typename": "PullRequestReview", "id": "PRR_1", "state": raw, "body": "",
                "createdAt": "2026-11-20T10:00:00Z",
            }));
            assert!(
                matches!(&events[..], [ActivityEvent::Review { state, .. }] if *state == expected),
                "{raw}: {events:?}"
            );
        }
    }

    #[test]
    fn should_keep_a_review_body_and_mark_its_inline_comments() {
        let events = events_of(json!({
            "__typename": "PullRequestReview", "id": "PRR_1", "state": "CHANGES_REQUESTED",
            "body": "please fix", "createdAt": "2026-11-20T10:00:00Z",
            "comments": {"nodes": [{"id": "PRRC_1", "body": "inline @mockuser", "createdAt": "2026-11-20T10:00:01Z"}]},
        }));

        assert!(matches!(
            &events[0],
            ActivityEvent::Review { body, state: ReviewState::ChangesRequested, .. } if body == "please fix"
        ));
        assert!(matches!(
            &events[1],
            ActivityEvent::Comment {
                in_review: true,
                ..
            }
        ));
        let mentions = crate::classify::Mentions::new("mockuser", &[]);
        assert_eq!(
            crate::classify::categorize(&events[1], &mentions),
            Some(crate::dto::AttentionCategory::Mention)
        );
    }

    #[test]
    fn should_categorize_a_review_body_that_mentions_the_user_or_a_team() {
        let mentions = crate::classify::Mentions::new("mockuser", &["o/web".to_owned()]);
        let cases = [
            ("cc @mockuser", Some(crate::dto::AttentionCategory::Mention)),
            (
                "cc @o/web",
                Some(crate::dto::AttentionCategory::TeamMention),
            ),
            ("looks good", None),
        ];
        for (body, expected) in cases {
            let events = events_of(json!({
                "__typename": "PullRequestReview", "id": "PRR_1", "state": "COMMENTED",
                "body": body, "createdAt": "2026-11-20T10:00:00Z",
            }));
            assert_eq!(
                crate::classify::categorize(&events[0], &mentions),
                expected,
                "{body}"
            );
        }
    }

    #[test]
    fn should_read_merged_closed_and_reopened_events() {
        let cases = [
            ("MergedEvent", StateChange::Merged),
            ("ClosedEvent", StateChange::Closed),
            ("ReopenedEvent", StateChange::Reopened),
        ];
        for (typename, expected) in cases {
            let events = events_of(json!({
                "__typename": typename, "id": "E_1", "createdAt": "2026-11-20T10:00:00Z",
                "actor": {"login": "someone"},
            }));
            assert_eq!(
                events,
                [ActivityEvent::StateChanged {
                    actor: Some("someone".to_owned()),
                    id: "E_1".to_owned(),
                    created_at: "2026-11-20T10:00:00Z".to_owned(),
                    to: expected,
                }],
                "{typename}"
            );
        }
    }

    #[test]
    fn should_read_only_the_merge_when_github_also_records_a_close_a_second_later() {
        let nodes = [
            ("ClosedEvent", "CE_1", "2026-11-20T09:00:00Z"),
            ("ReopenedEvent", "RE_1", "2026-11-20T09:30:00Z"),
            ("MergedEvent", "ME_1", "2026-11-20T10:00:00Z"),
            ("ClosedEvent", "CE_2", "2026-11-20T10:00:01Z"),
        ]
        .map(|(typename, id, created_at)| {
            serde_json::from_value(json!({
                "__typename": typename, "id": id, "createdAt": created_at,
            }))
            .unwrap()
        });
        let events = timeline_events(nodes.into());
        let ids: Vec<&str> = events.iter().map(ActivityEvent::id).collect();
        assert_eq!(ids, ["CE_1", "RE_1", "ME_1"]);
    }

    #[tokio::test]
    async fn should_read_the_head_commit_id_and_newest_commit_of_a_pull_request() {
        let pull_request = |commit: Value| {
            let mut subject = json!({
                "__typename": "PullRequest", "viewerDidAuthor": false, "state": "OPEN",
                "isDraft": false, "body": "b", "createdAt": "2026-11-01T00:00:00Z",
                "timelineItems": {"nodes": []},
                "commits": {"nodes": [{"commit": commit}]},
            });
            set_head_branch(&mut subject, head_ref_json());
            subject
        };
        let response = json!({"data": {
            "t0": {"issueOrPullRequest": pull_request(json!({
                "committedDate": "2026-11-02T00:00:00Z",
                "author": {"user": {"login": "octocat"}},
            }))},
            "t1": {"issueOrPullRequest": pull_request(json!({
                "committedDate": "2026-11-03T00:00:00Z",
                "author": {"user": null},
            }))},
            "t2": {"issueOrPullRequest": {
                "__typename": "Issue", "viewerDidAuthor": false, "state": "OPEN", "stateReason": null,
                "body": "b", "createdAt": "2026-11-01T00:00:00Z", "timelineItems": {"nodes": []},
            }},
        }});
        let results = batch_with(
            response,
            &[
                item("o", 1, ActivityKind::IssueOrPullRequest),
                item("o", 2, ActivityKind::IssueOrPullRequest),
                item("o", 3, ActivityKind::IssueOrPullRequest),
            ],
        )
        .await
        .unwrap();

        let commit = |facts: &ActivityFacts| facts.head_commit.clone();
        let first = results[0].as_ref().unwrap();
        assert_eq!(first.head_oid.as_deref(), Some("abc"));
        assert_eq!(
            commit(first),
            Some(HeadCommit {
                committed_at: "2026-11-02T00:00:00Z".to_owned(),
                author_login: Some("octocat".to_owned()),
            })
        );
        assert_eq!(
            commit(results[1].as_ref().unwrap()),
            Some(HeadCommit {
                committed_at: "2026-11-03T00:00:00Z".to_owned(),
                author_login: None,
            })
        );
        let issue = results[2].as_ref().unwrap();
        assert_eq!((issue.head_oid.clone(), commit(issue)), (None, None));
    }

    #[tokio::test]
    async fn should_read_the_head_commit_id_in_a_state_batch() {
        let mut pull_request = json!({
            "__typename": "PullRequest", "viewerDidAuthor": true, "state": "OPEN", "isDraft": false,
        });
        set_head_branch(&mut pull_request, head_ref_json());
        let outcomes = state_with(
            json!({"data": {"t0": {"issueOrPullRequest": pull_request}}}),
            &[item("o", 1, ActivityKind::IssueOrPullRequest)],
        )
        .await
        .unwrap();

        assert_eq!(
            outcomes[0].as_ref().unwrap().head_oid.as_deref(),
            Some("abc")
        );
    }

    #[test]
    fn should_read_the_head_branch_only_for_a_merged_pull_request() {
        let cases = [
            ("MERGED", head_ref_json(), Some(true), Some(true)),
            ("MERGED", protected_head_ref_json(), Some(true), Some(false)),
            ("MERGED", Value::Null, Some(false), Some(false)),
            ("CLOSED", Value::Null, None, None),
            ("OPEN", head_ref_json(), None, None),
        ];
        for (state, head_ref, exists, deletable) in cases {
            let mut subject = json!({
                "viewerDidAuthor": true,
                "state": state,
                "isDraft": false,
            });
            set_head_branch(&mut subject, head_ref.clone());
            let facts = serde_json::from_value::<IssueState>(subject)
                .unwrap()
                .into_facts();
            assert_eq!(facts.head_branch_exists, exists, "{state} {head_ref}");
            assert_eq!(facts.head_branch_deletable, deletable, "{state} {head_ref}");
        }
        let without_field =
            json!({"viewerDidAuthor": true, "state": "MERGED", "stateReason": null});
        let facts = serde_json::from_value::<IssueState>(without_field)
            .unwrap()
            .into_facts();
        assert_eq!(facts.head_branch_exists, Some(false));
        assert_eq!(facts.head_branch_deletable, Some(false));
    }

    #[tokio::test]
    async fn should_read_an_open_issue_with_the_draft_status_as_a_draft() {
        let cases = [
            ("OPEN", json!({"name": "Draft"}), true),
            ("OPEN", json!({"name": "Backlog"}), false),
            ("OPEN", Value::Null, false),
            ("CLOSED", json!({"name": "Draft"}), false),
        ];
        for (state, status, expected) in cases {
            let response = json!({"data": {
                "rateLimit": {"cost": 1, "remaining": 4900},
                "t0": {"issueOrPullRequest": {
                    "__typename": "Issue", "viewerDidAuthor": true, "state": state, "stateReason": null, "status": status,
                }},
            }});

            let outcomes = state_with(response, &[item("o", 1, ActivityKind::IssueOrPullRequest)])
                .await
                .unwrap();

            let facts = outcomes[0].as_ref().unwrap();
            assert_eq!(facts.is_draft, expected, "{state} {status}");
        }
    }

    #[tokio::test]
    async fn should_read_every_state_batch_shape() {
        let issue = |number| item("o", number, ActivityKind::IssueOrPullRequest);
        let items = [
            issue(1),
            issue(2),
            issue(3),
            issue(4),
            issue(5),
            item("o", 6, ActivityKind::Discussion),
            issue(7),
            item("o", 8, ActivityKind::Discussion),
        ];
        let subject = |value: Value| json!({"issueOrPullRequest": value});
        let response = json!({"data": {
            "rateLimit": {"cost": 1, "remaining": 4900},
            "t0": subject(json!({"__typename": "Issue", "viewerDidAuthor": true, "state": "CLOSED", "stateReason": "NOT_PLANNED"})),
            "t1": subject(json!({"__typename": "Issue", "viewerDidAuthor": false, "state": "OPEN", "stateReason": null})),
            "t2": subject(json!({"__typename": "PullRequest", "viewerDidAuthor": true, "state": "OPEN", "isDraft": true})),
            "t3": subject(json!({"__typename": "PullRequest", "viewerDidAuthor": true, "state": "CLOSED", "isDraft": true})),
            "t4": subject(json!({"__typename": "PullRequest", "viewerDidAuthor": false, "state": "MERGED", "isDraft": false})),
            "t5": {"discussion": {"viewerDidAuthor": true}},
            "t6": null,
            "t7": {"discussion": null},
        }});

        let outcomes = state_with(response, &items).await.unwrap();

        assert_eq!(outcomes.len(), 8);
        assert_eq!(
            outcomes[0],
            Ok(state_facts(
                true,
                SubjectState::Closed,
                Some(CloseReason::NotPlanned),
                false
            ))
        );
        assert_eq!(
            outcomes[1],
            Ok(state_facts(false, SubjectState::Open, None, false))
        );
        assert_eq!(
            outcomes[2],
            Ok(state_facts(true, SubjectState::Open, None, true))
        );
        assert_eq!(
            outcomes[3],
            Ok(state_facts(true, SubjectState::Closed, None, false))
        );
        assert_eq!(
            outcomes[4],
            Ok(state_facts(false, SubjectState::Merged, None, false))
        );
        assert_eq!(
            outcomes[5],
            Ok(StateFacts {
                is_author: true,
                bot: None,
                author: None,
                can_write_base: false,
                state: None,
                close_reason: None,
                is_draft: false,
                head_branch_exists: None,
                head_branch_deletable: None,
                head_oid: None,
                labels: None,
            })
        );
        assert!(matches!(outcomes[6], Err(RequestError::NotFound)));
        assert!(matches!(outcomes[7], Err(RequestError::NotFound)));
    }

    #[tokio::test]
    async fn should_give_a_state_alias_error_to_its_item_only() {
        let items = [
            item("o", 1, ActivityKind::IssueOrPullRequest),
            item("o", 2, ActivityKind::IssueOrPullRequest),
        ];
        let response = json!({
            "data": {
                "rateLimit": {"cost": 1, "remaining": 4900},
                "t0": null,
                "t1": {"issueOrPullRequest": {"__typename": "Issue", "viewerDidAuthor": false, "state": "OPEN", "stateReason": null}}
            },
            "errors": [{"type": "FORBIDDEN", "message": "no access", "path": ["t0"]}]
        });

        let outcomes = state_with(response, &items).await.unwrap();

        assert!(matches!(outcomes[0], Err(RequestError::Forbidden(_))));
        assert!(outcomes[1].is_ok());
    }

    #[test]
    fn should_skip_a_newer_bare_review_for_the_latest_comment_body() {
        let events = [
            ActivityEvent::Comment {
                actor: None,
                id: "IC_1".to_owned(),
                body: "Looks close".to_owned(),
                created_at: "2026-11-20T10:00:00Z".to_owned(),
                url: None,
                by_bot: false,
                in_review: false,
            },
            ActivityEvent::Review {
                actor: None,
                id: "PRR_1".to_owned(),
                url: Some("https://github.com/o/r/pull/1#pullrequestreview-2".to_owned()),
                created_at: "2026-11-21T10:00:00Z".to_owned(),
                by_bot: false,
                state: ReviewState::Commented,
                body: String::new(),
            },
        ];

        assert_eq!(newest_comment_body(&events).as_deref(), Some("Looks close"));
    }
}
