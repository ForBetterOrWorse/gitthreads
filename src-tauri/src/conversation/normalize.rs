//! Turns GraphQL issue, pull request, discussion, and commit responses and the REST release
//! response into the `Conversation` DTO. Every HTML body passes through `sanitize_html`.

use std::collections::{HashMap, HashSet};

use serde::Deserialize;

use super::checks::rollup_state;
use super::sanitize::sanitize_html;
use crate::classify::attention::StateChange;
use crate::dto::{
    AuthorAssociation, AutoMergeMethod, BlockDuration, CloseReason, Closer, CommitTag,
    Conversation, ConversationAuthor, ConversationBranch, ConversationCommit, ConversationEntry,
    ConversationEvent, ConversationItem, ConversationKind, ConversationLabel, ConversationState,
    DuplicateSide, Edited, EntryKind, EventKind, EventTag, LinkedCommit, LinkedDiscussion,
    LinkedProject, LinkedSubject, LinkedSubjectKind, LockReason, Minimized, ProjectEvents,
    SanitizedHtml, SubjectState,
};
use crate::github::graphql::{IssueStatus, close_reason, drop_close_of_merge, subject_state};
use crate::github::head_branch::{HeadBranchFacts, HeadRef, can_push};
use crate::links::is_github_url;

const GITHUB_PREFIX: &str = "https://github.com/";
/// The review comment count the query fetches. A review with more shows "More on GitHub".
pub const REVIEW_COMMENT_LIMIT: i64 = 50;
/// The output format of the normalizers. A cached conversation written in another format is fetched
/// again, so bump this whenever an old cached payload would show less than a fresh fetch, or
/// something wrong.
pub const CONVERSATION_FORMAT: i64 = 27;
/// The reply count the discussion query fetches per comment. A comment with more shows "More on
/// GitHub".
pub const DISCUSSION_REPLY_LIMIT: i64 = 50;

/// What the thread row supplies.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThreadMeta {
    pub thread_id: String,
    /// The thread's repository as `owner/name`. It tells a subject in another repository apart.
    pub repository: String,
    pub subject_number: Option<i64>,
    pub fetched_for_updated_at: String,
    /// Used when the API's `url` is missing or not on github.com.
    pub html_url: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawAuthor {
    pub login: String,
    /// The REST API spells it `avatar_url`.
    #[serde(alias = "avatar_url")]
    pub avatar_url: Option<String>,
    /// GraphQL reports `"Bot"` or `"User"` here.
    #[serde(rename = "__typename")]
    pub typename: Option<String>,
    /// The REST API reports `"Bot"` or `"User"` here.
    #[serde(rename = "type")]
    pub kind: Option<String>,
}

/// Who last changed the text of a post, comment, or review, and when. Both are `None` for one never edited.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawEdit {
    pub last_edited_at: Option<String>,
    /// `None` for a deleted account too.
    pub editor: Option<RawEditor>,
}

#[derive(Debug, Deserialize)]
pub struct RawEditor {
    pub login: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawActor {
    pub login: String,
    pub avatar_url: Option<String>,
    /// `"Bot"` or `"User"`. Only an event's `actor` selects it.
    #[serde(rename = "__typename")]
    pub typename: Option<String>,
}

/// A requested reviewer or an assignee. A user, bot, mannequin, or organization has a `login`; a team has a
/// `combinedSlug` (`org/team`), the name GitHub shows.
#[derive(Debug, Deserialize)]
pub struct RawSubject {
    pub login: Option<String>,
    #[serde(rename = "combinedSlug")]
    pub combined_slug: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageInfo {
    pub has_next_page: bool,
    pub end_cursor: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawReviewComments {
    pub total_count: Option<i64>,
    pub nodes: Option<Vec<Option<RawReviewComment>>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawReviewComment {
    pub id: Option<String>,
    /// `PENDING` for the user's own comment in a review they have not submitted. Only the review threads query reads it.
    pub state: Option<String>,
    #[serde(rename = "bodyHTML")]
    pub body_html: Option<String>,
    /// Set when a maintainer minimized the comment on GitHub.
    pub is_minimized: Option<bool>,
    pub minimized_reason: Option<String>,
    pub path: Option<String>,
    pub diff_hunk: Option<String>,
    /// The first comment of the thread this one answers. GitHub points every reply at the thread's first comment.
    pub reply_to: Option<RawReplyTo>,
    pub created_at: Option<String>,
    pub author: Option<RawAuthor>,
    pub author_association: Option<String>,
    #[serde(flatten)]
    pub edit: RawEdit,
}

/// A review thread: its first comment, then the replies to it, oldest first.
#[derive(Debug, Deserialize)]
pub struct RawReviewThread {
    pub comments: RawReviewComments,
}

#[derive(Debug, Deserialize)]
pub struct RawReplyTo {
    pub id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawTeam {
    pub combined_slug: String,
}

#[derive(Debug, Deserialize)]
pub struct RawTeams {
    pub nodes: Option<Vec<Option<RawTeam>>>,
}

/// The name and GitHub account in a commit's author line. `user` is `None` when the email matches no account.
#[derive(Debug, Deserialize)]
pub struct RawGitActor {
    pub name: Option<String>,
    pub user: Option<RawAuthor>,
}

/// The commit of a `PullRequestCommit` timeline node.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawTimelineCommit {
    pub abbreviated_oid: String,
    pub message_headline: String,
    pub url: Option<String>,
    pub committed_date: Option<String>,
    pub author: Option<RawGitActor>,
    /// Only a pull request commit asks for it. `None` for a commit with no checks.
    pub status_check_rollup: Option<RawStatusCheckRollup>,
}

/// The combined check result of one commit, as GitHub's `StatusState` name.
#[derive(Debug, Deserialize)]
pub struct RawStatusCheckRollup {
    pub state: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawAbbreviatedCommit {
    pub abbreviated_oid: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawRepositoryName {
    pub name_with_owner: String,
}

/// One side of a connected or disconnected event: an issue or a pull request.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawReferenced {
    #[serde(rename = "__typename")]
    pub typename: String,
    pub id: Option<String>,
    pub number: Option<i64>,
    pub title: Option<String>,
    pub url: Option<String>,
    pub repository: Option<RawRepositoryName>,
    /// Only the source of a `CrossReferencedEvent` requests its state. The two states are different
    /// enums in GitHub's schema, so each is requested under its own name.
    pub issue_state: Option<String>,
    pub pull_request_state: Option<String>,
    pub state_reason: Option<String>,
}

/// What closed an issue or pull request: a commit, a pull request, or a project. A project carries
/// none of these fields, so the closer is dropped.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawCloser {
    #[serde(rename = "__typename")]
    pub typename: String,
    pub abbreviated_oid: Option<String>,
    pub message_headline: Option<String>,
    pub number: Option<i64>,
    pub title: Option<String>,
    pub url: Option<String>,
    pub repository: Option<RawRepositoryName>,
}

/// One timeline node of any type. Fields that the node's type does not have are `None`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawNode {
    #[serde(rename = "__typename")]
    pub typename: String,
    pub id: Option<String>,
    #[serde(rename = "bodyHTML")]
    pub body_html: Option<String>,
    /// Set when a maintainer minimized the comment on GitHub.
    pub is_minimized: Option<bool>,
    pub minimized_reason: Option<String>,
    pub created_at: Option<String>,
    pub author: Option<RawAuthor>,
    pub author_association: Option<String>,
    #[serde(flatten)]
    pub edit: RawEdit,
    pub actor: Option<RawActor>,
    pub requested_reviewer: Option<RawSubject>,
    pub assignee: Option<RawSubject>,
    pub state: Option<String>,
    /// Only a `ClosedEvent` on an issue carries a meaningful value.
    pub state_reason: Option<String>,
    pub comments: Option<RawReviewComments>,
    pub on_behalf_of: Option<RawTeams>,
    pub commit: Option<RawTimelineCommit>,
    pub before_commit: Option<RawAbbreviatedCommit>,
    pub after_commit: Option<RawAbbreviatedCommit>,
    #[serde(rename = "ref")]
    pub head_ref: Option<RawBranchName>,
    pub is_cross_repository: Option<bool>,
    pub source: Option<RawReferenced>,
    pub subject: Option<RawReferenced>,
    pub canonical: Option<RawReferenced>,
    pub duplicate: Option<RawReferenced>,
    pub closer: Option<RawCloser>,
    /// A `ClosedEvent` on an issue closed as a duplicate.
    pub duplicate_of: Option<RawReferenced>,
    /// The merge commit of a `MergedEvent`, requested as `mergeCommit: commit` so it stays apart from a pull request commit's `commit`.
    pub merge_commit: Option<RawMergeCommit>,
    pub merge_ref_name: Option<String>,
    pub will_close_target: Option<bool>,
    /// The commit of a `ReferencedEvent`, requested as `referencedCommit: commit` so it stays apart from a pull request commit's `commit`.
    pub referenced_commit: Option<RawTimelineCommit>,
    pub commit_repository: Option<RawRepositoryName>,
    /// Only a `HeadRefDeletedEvent` has it.
    pub head_ref_name: Option<String>,
    /// Only a `HeadRefRestoredEvent` requests it, for the branch name.
    pub pull_request: Option<RawPullRequestBranch>,
    /// Kept as GitHub's string so a reason added later does not fail the parse.
    pub lock_reason: Option<String>,
    pub enabler: Option<RawActor>,
    pub disabler: Option<RawActor>,
    pub reason: Option<String>,
    /// The user who queued a pull request of an `AddedToMergeQueueEvent`.
    pub enqueuer: Option<RawActor>,
    pub stack_number: Option<i64>,
    pub base_ref_name: Option<String>,
    pub old_base: Option<String>,
    pub new_base: Option<String>,
    pub from_repository: Option<RawRepositoryName>,
    /// `None` when the viewer cannot see the project, or it was deleted.
    pub project: Option<RawProject>,
    pub previous_status: Option<String>,
    pub status: Option<String>,
    /// The parent of a `ParentIssue*Event`. `None` when the viewer cannot see the issue.
    pub parent: Option<RawReferenced>,
    /// The issue a `BlockedBy*Event` names. `None` when the viewer cannot see the issue.
    pub blocking_issue: Option<RawReferenced>,
    /// The issue a `Blocking*Event` names. `None` when the viewer cannot see the issue.
    pub blocked_issue: Option<RawReferenced>,
    /// `None` when the discussion was deleted or the viewer cannot see it.
    pub discussion: Option<RawLinkedDiscussion>,
    /// The author of a `CommentDeletedEvent`'s comment. `None` when the account is gone.
    pub deleted_comment_author: Option<RawActor>,
    pub block_duration: Option<String>,
    /// The user of a `UserBlockedEvent`, requested as `blockedUser: subject` so it stays apart from a connected event's `subject`. `None` when the account is gone.
    pub blocked_user: Option<RawActor>,
    /// The deployment of a `DeployedEvent`.
    pub deployment: Option<RawDeployment>,
    /// The deployment status of a `DeploymentEnvironmentChangedEvent`.
    pub deployment_status: Option<RawDeployment>,
    /// The comment of an `IssueComment*PinnedEvent`. `None` when the comment was deleted.
    pub issue_comment: Option<RawCommentLink>,
    /// The sub-issue of a `SubIssue*Event`. `None` when the viewer cannot see the issue.
    pub sub_issue: Option<RawReferenced>,
    /// `None` when the issue type was deleted.
    pub issue_type: Option<RawIssueType>,
    pub prev_issue_type: Option<RawIssueType>,
    /// `None` when the field was deleted, or its type is one the query has no fragment for.
    pub issue_field: Option<RawIssueField>,
    pub value: Option<String>,
    pub options: Option<Vec<RawIssueFieldOption>>,
    pub previous_value: Option<String>,
    pub new_value: Option<String>,
    pub previous_options: Option<Vec<RawIssueFieldOption>>,
    pub new_options: Option<Vec<RawIssueFieldOption>>,
    pub label: Option<ConversationLabel>,
    pub milestone_title: Option<String>,
    pub previous_title: Option<String>,
    pub current_title: Option<String>,
    pub previous_ref_name: Option<String>,
    pub current_ref_name: Option<String>,
    pub dismissal_message: Option<String>,
    /// Kept as GitHub's string so a state added later does not fail the parse.
    pub previous_review_state: Option<String>,
    pub review: Option<RawDismissedReview>,
    /// The commit that made a dismissed review stale. Only a `ReviewDismissedEvent` requests it.
    pub pull_request_commit: Option<RawPullRequestCommit>,
}

/// A deployment or deployment status. `environment` is `None` when GitHub names none.
#[derive(Debug, Deserialize)]
pub struct RawDeployment {
    pub environment: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RawCommentLink {
    pub url: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RawLinkedDiscussion {
    pub number: i64,
    pub title: String,
    pub url: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RawIssueType {
    pub name: String,
}

/// An issue field of any type. `name` is `None` for a type the query has no fragment for.
#[derive(Debug, Deserialize)]
pub struct RawIssueField {
    pub name: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RawIssueFieldOption {
    pub name: String,
}

#[derive(Debug, Deserialize)]
pub struct RawProject {
    pub title: String,
    pub url: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RawPullRequestCommit {
    pub commit: RawTimelineCommit,
}

#[derive(Debug, Deserialize)]
pub struct RawDismissedReview {
    pub id: Option<String>,
    pub url: Option<String>,
    pub author: Option<RawActor>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawMergeCommit {
    pub abbreviated_oid: String,
    pub message_headline: String,
    pub url: Option<String>,
}

/// A paginated GraphQL connection: `pageInfo` plus the page's nodes.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection<T> {
    pub page_info: PageInfo,
    pub nodes: Option<Vec<Option<T>>>,
}

pub type Timeline = Connection<RawNode>;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawIssue {
    /// The node id, which tells the two sides of a connected event apart.
    pub id: String,
    pub title: String,
    pub number: Option<i64>,
    pub state: String,
    pub state_reason: Option<String>,
    pub status: Option<IssueStatus>,
    pub url: Option<String>,
    #[serde(rename = "bodyHTML")]
    pub body_html: Option<String>,
    pub created_at: Option<String>,
    pub author: Option<RawAuthor>,
    pub author_association: Option<String>,
    #[serde(flatten)]
    pub edit: RawEdit,
    pub labels: Option<RawSubjectLabels>,
    pub project_events: RawProjectEventCount,
    pub timeline_items: Timeline,
}

/// The labels now on an issue, pull request, or discussion. GitHub's schema lets the connection be `null`.
#[derive(Debug, Deserialize)]
pub struct RawSubjectLabels {
    pub nodes: Option<Vec<Option<ConversationLabel>>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawProjectEventCount {
    /// Not `totalCount`, which on a pull request counts every timeline item and ignores `itemTypes`.
    pub filtered_count: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawHeadRepository {
    pub name_with_owner: String,
    pub viewer_permission: Option<String>,
    pub default_branch_ref: Option<RawBranchName>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawPullRequestBranch {
    pub head_ref_name: String,
}

#[derive(Debug, Deserialize)]
pub struct RawBranchName {
    pub name: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawPullRequest {
    /// The node id, which tells the two sides of a connected event apart.
    pub id: String,
    pub title: String,
    pub number: Option<i64>,
    pub state: String,
    pub is_draft: bool,
    pub merged: bool,
    pub url: Option<String>,
    #[serde(rename = "bodyHTML")]
    pub body_html: Option<String>,
    pub created_at: Option<String>,
    pub updated_at: String,
    pub author: Option<RawAuthor>,
    pub author_association: Option<String>,
    #[serde(flatten)]
    pub edit: RawEdit,
    pub head_ref_oid: Option<String>,
    pub head_ref: Option<HeadRef>,
    pub head_repository: Option<RawHeadRepository>,
    pub labels: Option<RawSubjectLabels>,
    pub project_events: RawProjectEventCount,
    pub timeline_items: Timeline,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawReplies {
    pub total_count: Option<i64>,
    pub nodes: Option<Vec<Option<RawDiscussionNode>>>,
}

/// A discussion comment or reply. A reply has no `replies`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawDiscussionNode {
    pub id: Option<String>,
    #[serde(rename = "bodyHTML")]
    pub body_html: Option<String>,
    /// Set when a maintainer minimized the comment on GitHub.
    pub is_minimized: Option<bool>,
    pub minimized_reason: Option<String>,
    pub created_at: Option<String>,
    pub author: Option<RawAuthor>,
    pub author_association: Option<String>,
    #[serde(flatten)]
    pub edit: RawEdit,
    pub replies: Option<RawReplies>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawDiscussion {
    pub id: String,
    pub title: String,
    pub number: Option<i64>,
    pub url: Option<String>,
    #[serde(rename = "bodyHTML")]
    pub body_html: Option<String>,
    pub created_at: Option<String>,
    #[serde(default)]
    pub closed: bool,
    pub author: Option<RawAuthor>,
    pub author_association: Option<String>,
    #[serde(flatten)]
    pub edit: RawEdit,
    pub labels: Option<RawSubjectLabels>,
    pub comments: Connection<RawDiscussionNode>,
}

#[derive(Debug, Deserialize)]
pub struct RawCommitAuthor {
    pub user: Option<RawAuthor>,
}

#[derive(Debug, Deserialize)]
pub struct RawCommitComments {
    pub nodes: Option<Vec<Option<RawDiscussionNode>>>,
}

/// `object(oid)` resolves to anything. A non-commit object matches no fragment and comes back as
/// `{}`, so `message_headline` is `None`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawCommit {
    pub message_headline: Option<String>,
    #[serde(rename = "messageBodyHTML")]
    pub message_body_html: Option<String>,
    pub url: Option<String>,
    pub committed_date: Option<String>,
    pub author: Option<RawCommitAuthor>,
    pub comments: Option<RawCommitComments>,
}

/// `GET /repos/{o}/{r}/releases/{id}` with `Accept: application/vnd.github.html+json`.
#[derive(Debug, Deserialize)]
pub struct RawRelease {
    pub name: Option<String>,
    pub tag_name: Option<String>,
    pub html_url: Option<String>,
    pub body_html: Option<String>,
    pub author: Option<RawAuthor>,
    pub published_at: Option<String>,
    pub created_at: Option<String>,
}

/// `association` is the `authorAssociation` of the object `raw` wrote, `None` where GitHub has none.
fn author(raw: Option<RawAuthor>, association: Option<String>) -> Option<ConversationAuthor> {
    raw.map(|raw| {
        let is_bot = raw.typename.as_deref() == Some("Bot") || raw.kind.as_deref() == Some("Bot");
        // GraphQL logins have no `[bot]` suffix and REST logins do; GitHub's UI shows the bare name.
        let login = match raw.login.strip_suffix("[bot]") {
            Some(name) if is_bot => name.to_owned(),
            _ => raw.login,
        };
        ConversationAuthor {
            avatar_url: raw
                .avatar_url
                .unwrap_or_else(|| format!("{GITHUB_PREFIX}{login}.png")),
            login,
            is_bot,
            association: association.as_deref().and_then(AuthorAssociation::from_api),
        }
    })
}

fn html(body: Option<String>) -> SanitizedHtml {
    sanitize_html(&body.unwrap_or_default())
}

fn html_url(meta: &ThreadMeta, api_url: Option<String>) -> String {
    api_url
        .filter(|url| is_github_url(url))
        .unwrap_or_else(|| meta.html_url.clone())
}

/// GitHub's minimized flag and reason, as the entry carries them. `None` unless the flag is true.
fn minimized(is_minimized: Option<bool>, reason: Option<String>) -> Option<Minimized> {
    is_minimized
        .unwrap_or(false)
        .then_some(Minimized { reason })
}

fn edited(comment_id: &str, raw: RawEdit) -> Option<Edited> {
    Some(Edited {
        comment_id: comment_id.to_owned(),
        at: raw.last_edited_at?,
        by: raw.editor.map(|editor| editor.login),
    })
}

fn entry(kind: EntryKind, id: String, body: Option<String>) -> ConversationEntry {
    ConversationEntry {
        kind,
        id,
        author: None,
        created_at: String::new(),
        body_html: html(body),
        review_state: None,
        on_behalf_of: Vec::new(),
        path: None,
        diff_hunk: None,
        previous_review_state: None,
        minimized: None,
        edited: None,
        truncated: false,
        children: Vec::new(),
    }
}

fn post(
    id: &str,
    body: Option<String>,
    created_at: Option<String>,
    raw_author: Option<RawAuthor>,
    association: Option<String>,
    edited: Option<Edited>,
) -> ConversationItem {
    ConversationItem::Entry(ConversationEntry {
        author: author(raw_author, association),
        created_at: created_at.unwrap_or_default(),
        edited,
        ..entry(EntryKind::Post, id.to_owned(), body)
    })
}

/// A URL from the API, kept only when it points at github.com.
fn github_url(url: Option<String>) -> Option<String> {
    url.filter(|url| is_github_url(url))
}

/// A project the viewer can see, linked on github.com. `None` for a hidden or deleted project, so its row is dropped.
fn linked_project(raw: Option<RawProject>) -> Option<LinkedProject> {
    let raw = raw?;
    Some(LinkedProject {
        title: raw.title,
        url: github_url(raw.url)?,
    })
}

/// What an issue field holds: the chosen options joined with a comma, else the plain value. `None` when it holds nothing.
fn field_value(value: Option<String>, options: Option<Vec<RawIssueFieldOption>>) -> Option<String> {
    let names: Vec<String> = options
        .into_iter()
        .flatten()
        .map(|option| option.name)
        .collect();
    if names.is_empty() {
        value.filter(|value| !value.is_empty())
    } else {
        Some(names.join(", "))
    }
}

/// The issue another issue event names, with its repository only when it is not the timeline's own.
/// `None` when GitHub withholds it.
fn related_issue(timeline: &TimelineOf, side: Option<RawReferenced>) -> Option<LinkedSubject> {
    let is_cross_repository = in_other_repository(timeline, side.as_ref());
    linked_subject(timeline.own_id, side, None, is_cross_repository)
}

fn subject_name(raw: Option<RawSubject>) -> Option<String> {
    raw.and_then(|subject| subject.login.or(subject.combined_slug))
}

/// The side of a connected or disconnected event that is not this conversation. `None` when GitHub
/// withholds it (a subject the viewer cannot read comes back without its fields).
fn linked_subject(
    own_id: &str,
    source: Option<RawReferenced>,
    subject: Option<RawReferenced>,
    is_cross_repository: bool,
) -> Option<LinkedSubject> {
    let other = [source, subject]
        .into_iter()
        .flatten()
        .find(|side| side.id.as_deref() != Some(own_id))?;
    let kind = match other.typename.as_str() {
        "Issue" => LinkedSubjectKind::Issue,
        "PullRequest" => LinkedSubjectKind::PullRequest,
        _ => return None,
    };
    Some(LinkedSubject {
        kind,
        number: other.number?,
        title: other.title?,
        repository: other
            .repository
            .filter(|_| is_cross_repository)
            .map(|repository| repository.name_with_owner),
        url: github_url(other.url)?,
    })
}

/// Whether the subject lives in a repository other than the timeline's own.
fn in_other_repository(timeline: &TimelineOf, side: Option<&RawReferenced>) -> bool {
    side.and_then(|side| side.repository.as_ref())
        .is_some_and(|repository| {
            !repository
                .name_with_owner
                .eq_ignore_ascii_case(timeline.repository)
        })
}

/// The closer an event names. `None` for a project and for a type GitHub adds later, which the
/// query has no fragment for.
fn closer(timeline: &TimelineOf, raw: RawCloser) -> Option<Closer> {
    match raw.typename.as_str() {
        "Commit" => Some(Closer::Commit {
            commit: LinkedCommit {
                repository: raw
                    .repository
                    .map(|repository| repository.name_with_owner)
                    .filter(|name| !name.eq_ignore_ascii_case(timeline.repository)),
                abbreviated_oid: raw.abbreviated_oid?,
                headline: raw.message_headline?,
                url: github_url(raw.url)?,
            },
        }),
        "PullRequest" => {
            let repository = raw
                .repository
                .map(|repository| repository.name_with_owner)
                .filter(|name| !name.eq_ignore_ascii_case(timeline.repository));
            Some(Closer::PullRequest {
                pull_request: LinkedSubject {
                    kind: LinkedSubjectKind::PullRequest,
                    number: raw.number?,
                    title: raw.title?,
                    repository,
                    url: github_url(raw.url)?,
                },
            })
        }
        _ => None,
    }
}

/// The other conversation of a duplicate mark and which side this one is. `None` when GitHub
/// withholds the other side, or when neither side is this conversation.
fn duplicate_other(
    timeline: &TimelineOf,
    node: &mut RawNode,
) -> Option<(DuplicateSide, LinkedSubject)> {
    let canonical = node.canonical.take();
    let duplicate = node.duplicate.take();
    let (side, other) = if duplicate.as_ref()?.id.as_deref() == Some(timeline.own_id) {
        (DuplicateSide::Duplicate, canonical)
    } else if canonical.as_ref()?.id.as_deref() == Some(timeline.own_id) {
        (DuplicateSide::Canonical, duplicate)
    } else {
        return None;
    };
    let is_cross_repository = node.is_cross_repository.unwrap_or(false);
    Some((
        side,
        linked_subject(timeline.own_id, other, None, is_cross_repository)?,
    ))
}

/// The event a timeline node records, or `None` when the node is not an event.
fn event_kind(timeline: &TimelineOf, node: &mut RawNode) -> Option<EventKind> {
    Some(match node.typename.as_str() {
        "MergedEvent" => EventKind::Merged {
            commit: node.merge_commit.take().and_then(|commit| {
                Some(LinkedCommit {
                    repository: None,
                    abbreviated_oid: commit.abbreviated_oid,
                    headline: commit.message_headline,
                    url: github_url(commit.url)?,
                })
            }),
            ref_name: node.merge_ref_name.take(),
        },
        "ClosedEvent" => {
            let close_reason = match timeline.subject {
                TimelineSubject::Issue => close_reason(node.state_reason.as_deref()),
                TimelineSubject::PullRequest => None,
            };
            let duplicate_of = node.duplicate_of.take();
            let is_cross_repository = in_other_repository(timeline, duplicate_of.as_ref());
            EventKind::Closed {
                close_reason,
                closer: node.closer.take().and_then(|raw| closer(timeline, raw)),
                // Only an issue closed as a duplicate names its target.
                duplicate_of: duplicate_of
                    .filter(|_| close_reason == Some(CloseReason::Duplicate))
                    .and_then(|side| {
                        linked_subject(timeline.own_id, Some(side), None, is_cross_repository)
                    }),
            }
        }
        "ReopenedEvent" => EventKind::Reopened,
        "ReviewRequestedEvent" => EventKind::ReviewRequested {
            subject: subject_name(node.requested_reviewer.take()),
        },
        "AssignedEvent" => EventKind::Assigned {
            subject: subject_name(node.assignee.take()),
        },
        "UnassignedEvent" => EventKind::Unassigned {
            subject: subject_name(node.assignee.take()),
        },
        "ReviewRequestRemovedEvent" => EventKind::ReviewRequestRemoved {
            subject: subject_name(node.requested_reviewer.take()),
        },
        "LabeledEvent" => EventKind::Labeled {
            label: node.label.take()?,
        },
        "UnlabeledEvent" => EventKind::Unlabeled {
            label: node.label.take()?,
        },
        "MilestonedEvent" => EventKind::Milestoned {
            title: node.milestone_title.take()?,
        },
        "DemilestonedEvent" => EventKind::Demilestoned {
            title: node.milestone_title.take()?,
        },
        "RenamedTitleEvent" => EventKind::RenamedTitle {
            previous_title: node.previous_title.take()?,
            current_title: node.current_title.take()?,
        },
        "BaseRefChangedEvent" => EventKind::BaseRefChanged {
            previous_ref: node.previous_ref_name.take()?,
            current_ref: node.current_ref_name.take()?,
        },
        "ReviewDismissedEvent" => {
            let review = node.review.take();
            EventKind::ReviewDismissed {
                review_url: review
                    .as_ref()
                    .and_then(|review| github_url(review.url.clone())),
                review_author: review
                    .and_then(|review| review.author)
                    .map(|author| author.login),
                stale_commit: node.pull_request_commit.take().and_then(|raw| {
                    Some(LinkedCommit {
                        repository: None,
                        abbreviated_oid: raw.commit.abbreviated_oid,
                        headline: raw.commit.message_headline,
                        url: github_url(raw.commit.url)?,
                    })
                }),
                message: node
                    .dismissal_message
                    .take()
                    .filter(|text| !text.is_empty()),
            }
        }
        "HeadRefForcePushedEvent" => {
            let (ref_name, before_oid, after_oid) = force_push(node);
            EventKind::HeadRefForcePushed {
                ref_name,
                before_oid,
                after_oid,
            }
        }
        "BaseRefForcePushedEvent" => {
            let (ref_name, before_oid, after_oid) = force_push(node);
            EventKind::BaseRefForcePushed {
                ref_name,
                before_oid,
                after_oid,
            }
        }
        "DeployedEvent" => EventKind::Deployed {
            environment: node.deployment.take()?.environment?,
        },
        "DeploymentEnvironmentChangedEvent" => EventKind::DeploymentEnvironmentChanged {
            environment: node.deployment_status.take()?.environment?,
        },
        "IssueCommentPinnedEvent" => EventKind::CommentPinned {
            comment_url: github_url(node.issue_comment.take()?.url)?,
        },
        "IssueCommentUnpinnedEvent" => EventKind::CommentUnpinned {
            comment_url: github_url(node.issue_comment.take()?.url)?,
        },
        "AddedToMergeQueueEvent" => EventKind::AddedToMergeQueue,
        "RemovedFromMergeQueueEvent" => EventKind::RemovedFromMergeQueue {
            reason: node.reason.take().filter(|text| !text.is_empty()),
        },
        "AddedToStackEvent" => EventKind::AddedToStack {
            stack_number: node.stack_number.take(),
        },
        "RemovedFromStackEvent" => EventKind::RemovedFromStack {
            stack_number: node.stack_number.take(),
        },
        "BaseRefDeletedEvent" => EventKind::BaseRefDeleted {
            ref_name: node.base_ref_name.take(),
        },
        "AutomaticBaseChangeSucceededEvent" => EventKind::AutomaticBaseChangeSucceeded {
            old_base: node.old_base.take()?,
            new_base: node.new_base.take()?,
        },
        "AutomaticBaseChangeFailedEvent" => EventKind::AutomaticBaseChangeFailed {
            old_base: node.old_base.take()?,
            new_base: node.new_base.take()?,
        },
        "ReadyForReviewEvent" => EventKind::ReadyForReview,
        "ConvertToDraftEvent" => EventKind::ConvertToDraft,
        "ConnectedEvent" | "DisconnectedEvent" => {
            let linked = linked_subject(
                timeline.own_id,
                node.source.take(),
                node.subject.take(),
                node.is_cross_repository.unwrap_or(false),
            )?;
            if node.typename == "ConnectedEvent" {
                EventKind::Connected { linked }
            } else {
                EventKind::Disconnected { linked }
            }
        }
        "CrossReferencedEvent" => {
            let source = node.source.take()?;
            let source_state = source
                .issue_state
                .as_deref()
                .or(source.pull_request_state.as_deref())
                .and_then(subject_state)
                .filter(|state| *state != SubjectState::Open);
            let source_close_reason = close_reason(source.state_reason.as_deref())
                .filter(|_| source_state == Some(SubjectState::Closed));
            EventKind::CrossReferenced {
                source: linked_subject(
                    timeline.own_id,
                    Some(source),
                    None,
                    node.is_cross_repository.unwrap_or(false),
                )?,
                source_state,
                source_close_reason,
                will_close_target: node.will_close_target.unwrap_or(false),
            }
        }
        "ReferencedEvent" => {
            let commit = node.referenced_commit.take()?;
            let (author_name, user) = commit
                .author
                .map_or((None, None), |actor| (actor.name, actor.user));
            EventKind::Referenced {
                author: author(user, None),
                author_name,
                commit: LinkedCommit {
                    repository: node
                        .commit_repository
                        .take()
                        .filter(|_| node.is_cross_repository.unwrap_or(false))
                        .map(|repository| repository.name_with_owner),
                    abbreviated_oid: commit.abbreviated_oid,
                    headline: commit.message_headline,
                    url: github_url(commit.url)?,
                },
            }
        }
        "HeadRefDeletedEvent" => EventKind::HeadRefDeleted {
            ref_name: node.head_ref_name.take()?,
        },
        "HeadRefRestoredEvent" => EventKind::HeadRefRestored {
            ref_name: node.pull_request.take()?.head_ref_name,
        },
        "LockedEvent" => EventKind::Locked {
            // A reason GitHub adds later reads like no reason, so the row stays.
            reason: match node.lock_reason.as_deref() {
                Some("OFF_TOPIC") => Some(LockReason::OffTopic),
                Some("RESOLVED") => Some(LockReason::Resolved),
                Some("SPAM") => Some(LockReason::Spam),
                Some("TOO_HEATED") => Some(LockReason::TooHeated),
                _ => None,
            },
        },
        "UnlockedEvent" => EventKind::Unlocked,
        "ArchivedEvent" => EventKind::Archived,
        "UnarchivedEvent" => EventKind::Unarchived,
        "AutoMergeEnabledEvent" => EventKind::AutoMergeEnabled {
            method: AutoMergeMethod::Merge,
        },
        "AutoSquashEnabledEvent" => EventKind::AutoMergeEnabled {
            method: AutoMergeMethod::Squash,
        },
        "AutoRebaseEnabledEvent" => EventKind::AutoMergeEnabled {
            method: AutoMergeMethod::Rebase,
        },
        "AutoMergeDisabledEvent" => EventKind::AutoMergeDisabled {
            reason: node.reason.take().filter(|text| !text.is_empty()),
        },
        "TransferredEvent" => EventKind::Transferred {
            from_repository: node
                .from_repository
                .take()
                .map(|repository| repository.name_with_owner),
        },
        "PinnedEvent" => EventKind::Pinned,
        "UnpinnedEvent" => EventKind::Unpinned,
        "AddedToProjectV2Event" => EventKind::AddedToProject {
            project: linked_project(node.project.take())?,
        },
        "RemovedFromProjectV2Event" => EventKind::RemovedFromProject {
            project: linked_project(node.project.take())?,
        },
        "ProjectV2ItemStatusChangedEvent" => EventKind::ProjectStatusChanged {
            project: linked_project(node.project.take())?,
            previous_status: node.previous_status.take()?,
            status: node.status.take()?,
        },
        "ConvertedFromDraftEvent" => EventKind::ConvertedFromDraft {
            project: linked_project(node.project.take())?,
        },
        "ParentIssueAddedEvent" => EventKind::ParentIssueAdded {
            parent: related_issue(timeline, node.parent.take())?,
        },
        "ParentIssueRemovedEvent" => EventKind::ParentIssueRemoved {
            parent: related_issue(timeline, node.parent.take())?,
        },
        "SubIssueAddedEvent" => EventKind::SubIssueAdded {
            sub_issue: related_issue(timeline, node.sub_issue.take())?,
        },
        "SubIssueRemovedEvent" => EventKind::SubIssueRemoved {
            sub_issue: related_issue(timeline, node.sub_issue.take())?,
        },
        "BlockedByAddedEvent" => EventKind::BlockedByAdded {
            blocking_issue: related_issue(timeline, node.blocking_issue.take())?,
        },
        "BlockedByRemovedEvent" => EventKind::BlockedByRemoved {
            blocking_issue: related_issue(timeline, node.blocking_issue.take())?,
        },
        "BlockingAddedEvent" => EventKind::BlockingAdded {
            blocked_issue: related_issue(timeline, node.blocked_issue.take())?,
        },
        "BlockingRemovedEvent" => EventKind::BlockingRemoved {
            blocked_issue: related_issue(timeline, node.blocked_issue.take())?,
        },
        "ConvertedToDiscussionEvent" => {
            let discussion = node.discussion.take()?;
            EventKind::ConvertedToDiscussion {
                discussion: LinkedDiscussion {
                    number: discussion.number,
                    title: discussion.title,
                    url: github_url(discussion.url)?,
                },
            }
        }
        "CommentDeletedEvent" => EventKind::CommentDeleted {
            author: node.deleted_comment_author.take().map(|actor| actor.login),
        },
        "UserBlockedEvent" => EventKind::UserBlocked {
            user: node.blocked_user.take()?.login,
            // A duration GitHub adds later has no wording here, so the row is dropped.
            duration: match node.block_duration.as_deref()? {
                "ONE_DAY" => BlockDuration::OneDay,
                "THREE_DAYS" => BlockDuration::ThreeDays,
                "ONE_WEEK" => BlockDuration::OneWeek,
                "ONE_MONTH" => BlockDuration::OneMonth,
                "PERMANENT" => BlockDuration::Permanent,
                _ => return None,
            },
        },
        "IssueTypeAddedEvent" => EventKind::IssueTypeAdded {
            issue_type: node.issue_type.take()?.name,
        },
        "IssueTypeRemovedEvent" => EventKind::IssueTypeRemoved {
            issue_type: node.issue_type.take()?.name,
        },
        "IssueTypeChangedEvent" => EventKind::IssueTypeChanged {
            issue_type: node.issue_type.take()?.name,
            previous_issue_type: node.prev_issue_type.take()?.name,
        },
        "IssueFieldAddedEvent" => EventKind::IssueFieldAdded {
            field: node.issue_field.take()?.name?,
            value: field_value(node.value.take(), node.options.take())?,
        },
        "IssueFieldChangedEvent" => EventKind::IssueFieldChanged {
            field: node.issue_field.take()?.name?,
            previous_value: field_value(node.previous_value.take(), node.previous_options.take()),
            value: field_value(node.new_value.take(), node.new_options.take()),
        },
        "IssueFieldRemovedEvent" => EventKind::IssueFieldRemoved {
            field: node.issue_field.take()?.name?,
            value: field_value(None, node.options.take()),
        },
        "MarkedAsDuplicateEvent" => {
            let (side, other) = duplicate_other(timeline, node)?;
            EventKind::MarkedAsDuplicate { side, other }
        }
        "UnmarkedAsDuplicateEvent" => {
            let (side, other) = duplicate_other(timeline, node)?;
            EventKind::UnmarkedAsDuplicate { side, other }
        }
        _ => return None,
    })
}

fn review_comment(id: String, raw: RawReviewComment) -> ConversationEntry {
    ConversationEntry {
        author: author(raw.author, raw.author_association),
        created_at: raw.created_at.unwrap_or_default(),
        minimized: minimized(raw.is_minimized, raw.minimized_reason),
        edited: edited(&id, raw.edit),
        path: raw.path,
        diff_hunk: raw.diff_hunk,
        ..entry(EntryKind::Comment, id, raw.body_html)
    }
}

/// A reply under its thread's first comment leaves out the file and diff that comment already shows.
fn thread_reply(id: String, raw: RawReviewComment) -> ConversationItem {
    ConversationItem::Entry(ConversationEntry {
        path: None,
        diff_hunk: None,
        ..review_comment(id, raw)
    })
}

fn review_comments(review_id: &str, raw: RawReviewComments) -> (Vec<ConversationItem>, bool) {
    let nodes: Vec<RawReviewComment> = raw.nodes.into_iter().flatten().flatten().collect();
    let truncated = raw
        .total_count
        .is_some_and(|total| total > REVIEW_COMMENT_LIMIT);
    let mut children: Vec<ConversationEntry> = Vec::new();
    for (index, mut comment) in nodes.into_iter().enumerate() {
        // A reply whose thread starter is not in this review (it sits in another review, or past the fetched page) stays a comment of its own, with its file and diff.
        let starter = comment
            .reply_to
            .take()
            .and_then(|reply_to| reply_to.id)
            .and_then(|id| children.iter().position(|child| child.id == id));
        let id = comment
            .id
            .take()
            .unwrap_or_else(|| format!("{review_id}-comment-{index}"));
        match starter {
            Some(position) => children[position].children.push(thread_reply(id, comment)),
            None => children.push(review_comment(id, comment)),
        }
    }
    (
        children.into_iter().map(ConversationItem::Entry).collect(),
        truncated,
    )
}

/// The comments directly under each review: thread starters, and replies whose starter is in another review.
fn review_comment_entries(
    items: &mut [ConversationItem],
) -> impl Iterator<Item = &mut ConversationEntry> {
    items
        .iter_mut()
        .filter_map(|item| match item {
            ConversationItem::Entry(entry) if entry.kind == EntryKind::Review => {
                Some(&mut entry.children)
            }
            _ => None,
        })
        .flatten()
        .filter_map(|child| match child {
            ConversationItem::Entry(comment) => Some(comment),
            _ => None,
        })
}

/// Whether any review has an inline comment, so the pull request has review threads to read.
pub fn has_review_comments(conversation: &Conversation) -> bool {
    conversation.items.iter().any(|item| {
        matches!(item, ConversationItem::Entry(entry)
            if entry.kind == EntryKind::Review && !entry.children.is_empty())
    })
}

/// Adds the replies the timeline leaves out. GitHub wraps each reply sent on its own in a review of
/// its own, and omits that review from the timeline, so only the thread holds the reply. A comment
/// the timeline did return keeps its place.
pub fn add_thread_replies(conversation: &mut Conversation, threads: Vec<RawReviewThread>) {
    let mut shown: HashSet<String> = HashSet::new();
    for comment in review_comment_entries(&mut conversation.items) {
        shown.insert(comment.id.clone());
        shown.extend(comment.children.iter().map(|reply| reply.id().to_owned()));
    }
    let mut replies: HashMap<String, Vec<ConversationItem>> = HashMap::new();
    for thread in threads {
        let mut comments = thread.comments.nodes.into_iter().flatten().flatten();
        let Some(starter) = comments.next().and_then(|comment| comment.id) else {
            continue;
        };
        let missing = comments
            .filter(|comment| comment.state.as_deref() != Some("PENDING"))
            .filter_map(|mut comment| {
                let id = comment.id.take().filter(|id| !shown.contains(id))?;
                Some(thread_reply(id, comment))
            });
        replies.insert(starter, missing.collect());
    }
    for comment in review_comment_entries(&mut conversation.items) {
        comment
            .children
            .extend(replies.remove(&comment.id).unwrap_or_default());
    }
}

/// What a timeline belongs to. Only an issue's closed event carries a close reason.
#[derive(Clone, Copy, PartialEq, Eq)]
enum TimelineSubject {
    Issue,
    PullRequest,
}

/// The timeline being normalized: its subject type, its own node id, and its repository.
struct TimelineOf<'a> {
    subject: TimelineSubject,
    own_id: &'a str,
    /// The repository as `owner/name`.
    repository: &'a str,
}

fn commit_item(meta: &ThreadMeta, id: String, commit: RawTimelineCommit) -> ConversationItem {
    let (author_name, user) = commit
        .author
        .map_or((None, None), |actor| (actor.name, actor.user));
    ConversationItem::Commit(ConversationCommit {
        tag: CommitTag::Commit,
        id,
        author: author(user, None),
        author_name,
        abbreviated_oid: commit.abbreviated_oid,
        headline: commit.message_headline,
        url: github_url(commit.url).unwrap_or_else(|| meta.html_url.clone()),
        created_at: commit.committed_date.unwrap_or_default(),
        check_state: commit
            .status_check_rollup
            .map(|rollup| rollup_state(&rollup.state)),
    })
}

/// The branch name and abbreviated commits of a head or base branch force push.
fn force_push(node: &mut RawNode) -> (Option<String>, Option<String>, Option<String>) {
    (
        node.head_ref.take().map(|branch| branch.name),
        node.before_commit
            .take()
            .map(|commit| commit.abbreviated_oid),
        node.after_commit
            .take()
            .map(|commit| commit.abbreviated_oid),
    )
}

fn timeline_item(
    meta: &ThreadMeta,
    timeline: &TimelineOf,
    previous_review_states: &HashMap<String, String>,
    mut node: RawNode,
) -> Option<ConversationItem> {
    if let Some(kind) = event_kind(timeline, &mut node) {
        let actor = node
            .enabler
            .or(node.disabler)
            .or(node.enqueuer)
            .or(node.actor);
        let actor_is_bot = actor
            .as_ref()
            .is_some_and(|actor| actor.typename.as_deref() == Some("Bot"));
        let actor_avatar_url = actor.as_ref().and_then(|actor| actor.avatar_url.clone());
        return Some(ConversationItem::Event(ConversationEvent {
            tag: EventTag::Event,
            id: node.id.unwrap_or_default(),
            kind,
            // An auto-merge row names the user who turned it on or off, as GitHub's row does. The actor covers a payload without one.
            actor: actor.map(|actor| actor.login),
            actor_avatar_url,
            actor_is_bot,
            created_at: node.created_at.unwrap_or_default(),
        }));
    }
    let id = node.id.unwrap_or_default();
    let created_at = node.created_at.unwrap_or_default();
    match node.typename.as_str() {
        "PullRequestCommit" => Some(commit_item(meta, id, node.commit?)),
        "IssueComment" => Some(ConversationItem::Entry(ConversationEntry {
            author: author(node.author, node.author_association),
            created_at,
            minimized: minimized(node.is_minimized, node.minimized_reason),
            edited: edited(&id, node.edit),
            ..entry(EntryKind::Comment, id, node.body_html)
        })),
        "PullRequestReview" => {
            let (children, truncated) = node
                .comments
                .map(|comments| review_comments(&id, comments))
                .unwrap_or_default();
            Some(ConversationItem::Entry(ConversationEntry {
                author: author(node.author, node.author_association),
                created_at,
                review_state: node.state,
                minimized: minimized(node.is_minimized, node.minimized_reason),
                edited: edited(&id, node.edit),
                previous_review_state: previous_review_states.get(&id).cloned(),
                on_behalf_of: node
                    .on_behalf_of
                    .and_then(|teams| teams.nodes)
                    .into_iter()
                    .flatten()
                    .flatten()
                    .map(|team| team.combined_slug)
                    .collect(),
                truncated,
                children,
                ..entry(EntryKind::Review, id, node.body_html)
            }))
        }
        _ => None,
    }
}

/// The state each dismissed review had, by review id. A review row and its dismissal event are
/// separate timeline nodes, so the row looks its state up here.
fn previous_review_states(nodes: &[RawNode]) -> HashMap<String, String> {
    nodes
        .iter()
        .filter(|node| node.typename == "ReviewDismissedEvent")
        .filter_map(|node| {
            let review_id = node.review.as_ref()?.id.clone()?;
            Some((review_id, node.previous_review_state.clone()?))
        })
        .collect()
}

fn timeline_items(meta: &ThreadMeta, of: &TimelineOf, timeline: Timeline) -> Vec<ConversationItem> {
    let nodes: Vec<RawNode> = timeline.nodes.into_iter().flatten().flatten().collect();
    let previous_states = previous_review_states(&nodes);
    nodes
        .into_iter()
        .filter_map(|node| timeline_item(meta, of, &previous_states, node))
        .collect()
}

fn subject_labels(labels: Option<RawSubjectLabels>) -> Vec<ConversationLabel> {
    labels
        .and_then(|labels| labels.nodes)
        .into_iter()
        .flatten()
        .flatten()
        .collect()
}

pub fn normalize_issue(meta: &ThreadMeta, issue: RawIssue) -> Conversation {
    normalize_issue_with_project_events(meta, issue, false)
}

pub fn normalize_issue_with_project_events(
    meta: &ThreadMeta,
    issue: RawIssue,
    include_project_events: bool,
) -> Conversation {
    let state = if issue.state.eq_ignore_ascii_case("CLOSED") {
        ConversationState::Closed
    } else if issue.status.as_ref().is_some_and(IssueStatus::is_draft) {
        ConversationState::Draft
    } else {
        ConversationState::Open
    };
    let mut items = vec![post(
        "post",
        issue.body_html,
        issue.created_at,
        issue.author,
        issue.author_association,
        edited(&issue.id, issue.edit),
    )];
    let of = TimelineOf {
        subject: TimelineSubject::Issue,
        own_id: &issue.id,
        repository: &meta.repository,
    };
    items.extend(timeline_items(meta, &of, issue.timeline_items));
    let close_reason = match state {
        ConversationState::Closed => close_reason(issue.state_reason.as_deref()),
        _ => None,
    };
    let project_events = if include_project_events {
        ProjectEvents::Included
    } else {
        ProjectEvents::Hidden {
            count: issue.project_events.filtered_count,
        }
    };
    Conversation {
        thread_id: meta.thread_id.clone(),
        kind: ConversationKind::Issue,
        title: issue.title,
        number: meta.subject_number.or(issue.number),
        state: Some(state),
        close_reason,
        html_url: html_url(meta, issue.url),
        labels: subject_labels(issue.labels),
        items,
        branch: None,
        ci_run: None,
        project_events: Some(project_events),
        replies_missing: false,
        fetched_for_updated_at: meta.fetched_for_updated_at.clone(),
    }
}

/// The head branch of a merged or closed pull request, when `HeadBranchFacts::check` says it can be
/// deleted.
fn branch(pull_request: &RawPullRequest) -> Option<ConversationBranch> {
    if !pull_request.merged && !pull_request.state.eq_ignore_ascii_case("CLOSED") {
        return None;
    }
    let repository = pull_request.head_repository.as_ref()?;
    let head_ref = HeadBranchFacts {
        head_ref_oid: pull_request.head_ref_oid.as_deref(),
        head_ref: pull_request.head_ref.as_ref(),
        can_push: can_push(repository.viewer_permission.as_deref()),
        default_branch: repository
            .default_branch_ref
            .as_ref()
            .map(|branch| branch.name.as_str()),
    }
    .check()
    .ok()?;
    Some(ConversationBranch {
        name: head_ref.name.clone(),
        ref_id: head_ref.id.clone(),
        repo_name_with_owner: repository.name_with_owner.clone(),
    })
}

pub fn normalize_pull_request(meta: &ThreadMeta, pull_request: RawPullRequest) -> Conversation {
    normalize_pull_request_with_project_events(meta, pull_request, false)
}

pub fn normalize_pull_request_with_project_events(
    meta: &ThreadMeta,
    pull_request: RawPullRequest,
    include_project_events: bool,
) -> Conversation {
    let state = if pull_request.merged || pull_request.state.eq_ignore_ascii_case("MERGED") {
        ConversationState::Merged
    } else if pull_request.state.eq_ignore_ascii_case("CLOSED") {
        ConversationState::Closed
    } else if pull_request.is_draft {
        ConversationState::Draft
    } else {
        ConversationState::Open
    };
    let branch = branch(&pull_request);
    let mut items = vec![post(
        "post",
        pull_request.body_html,
        pull_request.created_at,
        pull_request.author,
        pull_request.author_association,
        edited(&pull_request.id, pull_request.edit),
    )];
    let of = TimelineOf {
        subject: TimelineSubject::PullRequest,
        own_id: &pull_request.id,
        repository: &meta.repository,
    };
    items.extend(timeline_items(meta, &of, pull_request.timeline_items));
    drop_close_of_merge(&mut items, |item| match item {
        ConversationItem::Event(event) => match event.kind {
            EventKind::Merged { .. } => Some(StateChange::Merged),
            EventKind::Closed { .. } => Some(StateChange::Closed),
            EventKind::Reopened => Some(StateChange::Reopened),
            _ => None,
        },
        _ => None,
    });
    let project_events = if include_project_events {
        ProjectEvents::Included
    } else {
        ProjectEvents::Hidden {
            count: pull_request.project_events.filtered_count,
        }
    };
    Conversation {
        thread_id: meta.thread_id.clone(),
        kind: ConversationKind::PullRequest,
        title: pull_request.title,
        number: meta.subject_number.or(pull_request.number),
        state: Some(state),
        close_reason: None,
        html_url: html_url(meta, pull_request.url),
        labels: subject_labels(pull_request.labels),
        items,
        branch,
        ci_run: None,
        project_events: Some(project_events),
        replies_missing: false,
        fetched_for_updated_at: meta.fetched_for_updated_at.clone(),
    }
}

/// Comment entries for discussion comments, replies, or commit comments. A node without an id
/// gets `{parent_id}-{index}`.
fn comment_entries(
    parent_id: &str,
    nodes: Option<Vec<Option<RawDiscussionNode>>>,
) -> Vec<ConversationItem> {
    nodes
        .into_iter()
        .flatten()
        .flatten()
        .enumerate()
        .map(|(index, node)| {
            let id = node.id.unwrap_or_else(|| format!("{parent_id}-{index}"));
            let (children, truncated) = node.replies.map_or((Vec::new(), false), |replies| {
                let truncated = replies
                    .total_count
                    .is_some_and(|total| total > DISCUSSION_REPLY_LIMIT);
                (comment_entries(&id, replies.nodes), truncated)
            });
            ConversationItem::Entry(ConversationEntry {
                author: author(node.author, node.author_association),
                created_at: node.created_at.unwrap_or_default(),
                minimized: minimized(node.is_minimized, node.minimized_reason),
                edited: edited(&id, node.edit),
                truncated,
                children,
                ..entry(EntryKind::Comment, id, node.body_html)
            })
        })
        .collect()
}

pub fn normalize_discussion(meta: &ThreadMeta, discussion: RawDiscussion) -> Conversation {
    let state = if discussion.closed {
        ConversationState::Closed
    } else {
        ConversationState::Open
    };
    let mut items = vec![post(
        "post",
        discussion.body_html,
        discussion.created_at,
        discussion.author,
        discussion.author_association,
        edited(&discussion.id, discussion.edit),
    )];
    items.extend(comment_entries("discussion", discussion.comments.nodes));
    Conversation {
        thread_id: meta.thread_id.clone(),
        kind: ConversationKind::Discussion,
        title: discussion.title,
        number: meta.subject_number.or(discussion.number),
        state: Some(state),
        close_reason: None,
        html_url: html_url(meta, discussion.url),
        labels: subject_labels(discussion.labels),
        items,
        branch: None,
        ci_run: None,
        project_events: None,
        replies_missing: false,
        fetched_for_updated_at: meta.fetched_for_updated_at.clone(),
    }
}

/// `None` when the object is not a commit.
pub fn normalize_commit(meta: &ThreadMeta, commit: RawCommit) -> Option<Conversation> {
    let title = commit.message_headline?;
    let mut items = vec![post(
        "post",
        commit.message_body_html,
        commit.committed_date,
        commit.author.and_then(|author| author.user),
        None,
        None,
    )];
    items.extend(comment_entries(
        "commit",
        commit.comments.and_then(|comments| comments.nodes),
    ));
    Some(Conversation {
        thread_id: meta.thread_id.clone(),
        kind: ConversationKind::Commit,
        title,
        number: None,
        state: None,
        close_reason: None,
        html_url: html_url(meta, commit.url),
        labels: Vec::new(),
        items,
        branch: None,
        ci_run: None,
        project_events: None,
        replies_missing: false,
        fetched_for_updated_at: meta.fetched_for_updated_at.clone(),
    })
}

/// The title is the release name, else its tag, else `fallback_title` (the notification title).
pub fn normalize_release(
    meta: &ThreadMeta,
    release: RawRelease,
    fallback_title: &str,
) -> Conversation {
    let title = [release.name, release.tag_name]
        .into_iter()
        .flatten()
        .find(|candidate| !candidate.trim().is_empty())
        .unwrap_or_else(|| fallback_title.to_owned());
    let published = release.published_at.or(release.created_at);
    Conversation {
        thread_id: meta.thread_id.clone(),
        kind: ConversationKind::Release,
        title,
        number: None,
        state: None,
        close_reason: None,
        html_url: html_url(meta, release.html_url),
        labels: Vec::new(),
        items: vec![post(
            "post",
            release.body_html,
            published,
            release.author,
            None,
            None,
        )],
        branch: None,
        ci_run: None,
        project_events: None,
        replies_missing: false,
        fetched_for_updated_at: meta.fetched_for_updated_at.clone(),
    }
}

#[cfg(test)]
#[path = "normalize_tests.rs"]
mod tests;
