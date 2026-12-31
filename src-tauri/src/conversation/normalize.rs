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
pub const CONVERSATION_FORMAT: i64 = 26;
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
mod tests {
    use serde_json::{Value, json};

    use super::*;
    use crate::dto::CheckRollupState;

    fn meta() -> ThreadMeta {
        ThreadMeta {
            thread_id: "t1".to_owned(),
            repository: "o/r".to_owned(),
            subject_number: Some(7),
            fetched_for_updated_at: "2026-11-16T06:00:00Z".to_owned(),
            html_url: "https://github.com/o/r/issues/7".to_owned(),
        }
    }

    fn author_json(login: &str) -> Value {
        json!({"login": login, "avatarUrl": format!("https://avatars.githubusercontent.com/{login}")})
    }

    fn comment_node(id: &str, body: &str) -> Value {
        json!({
            "__typename": "IssueComment", "id": id, "bodyHTML": body,
            "createdAt": "2026-11-15T10:00:00Z", "author": author_json("alice"),
        })
    }

    fn event_node(typename: &str, id: &str) -> Value {
        json!({
            "__typename": typename, "id": id, "createdAt": "2026-11-15T12:00:00Z",
            "actor": {"login": "bob"},
        })
    }

    fn closed_node(id: &str, created_at: &str, state_reason: Option<&str>) -> Value {
        json!({
            "__typename": "ClosedEvent", "id": id, "createdAt": created_at,
            "actor": {"login": "bob"}, "stateReason": state_reason,
        })
    }

    fn merged_node(id: &str, created_at: &str) -> Value {
        json!({
            "__typename": "MergedEvent", "id": id, "createdAt": created_at,
            "actor": {"login": "bob"},
        })
    }

    fn merged_without_details() -> EventKind {
        EventKind::Merged {
            commit: None,
            ref_name: None,
        }
    }

    fn event_ids(conversation: &Conversation) -> Vec<(EventKind, String)> {
        conversation
            .items
            .iter()
            .filter_map(|item| match item {
                ConversationItem::Event(event) => Some((event.kind.clone(), event.id.clone())),
                _ => None,
            })
            .collect()
    }

    fn timeline(nodes: Vec<Value>) -> Value {
        json!({"pageInfo": {"hasNextPage": false, "endCursor": null}, "nodes": nodes})
    }

    fn issue(state: &str, nodes: Vec<Value>) -> RawIssue {
        issue_with_reason(state, None, nodes)
    }

    fn issue_with_reason(state: &str, state_reason: Option<&str>, nodes: Vec<Value>) -> RawIssue {
        serde_json::from_value(json!({
            "id": "I_7", "title": "Crash on start", "number": 7, "state": state, "stateReason": state_reason,
            "url": "https://github.com/o/r/issues/7",
            "bodyHTML": "<p>It <b>crashes</b></p><script>x()</script>",
            "createdAt": "2026-11-14T09:00:00Z", "author": author_json("carol"),
            "projectEvents": {"filteredCount": 0},
            "timelineItems": timeline(nodes),
        }))
        .unwrap()
    }

    fn pull_request(overrides: Value, nodes: Vec<Value>) -> RawPullRequest {
        let mut value = json!({
            "id": "PR_7", "title": "Fix it", "number": 7, "state": "MERGED", "isDraft": false, "merged": true,
            "url": "https://github.com/o/r/pull/7", "bodyHTML": "<p>Fixes it</p>",
            "createdAt": "2026-11-14T09:00:00Z", "updatedAt": "2026-11-15T09:00:00Z",
            "author": author_json("carol"), "headRefName": "fix-it", "headRefOid": "abc123",
            "headRef": {"id": "REF_1", "name": "fix-it", "target": {"oid": "abc123"}},
            "headRepository": {"nameWithOwner": "o/r", "viewerPermission": "WRITE", "defaultBranchRef": {"name": "main"}},
            "projectEvents": {"filteredCount": 0},
            "timelineItems": timeline(nodes),
        });
        for (key, replacement) in overrides.as_object().unwrap() {
            value[key] = replacement.clone();
        }
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn should_count_only_project_events_as_hidden_on_a_pull_request() {
        let raw = pull_request(
            json!({"projectEvents": {"totalCount": 14, "filteredCount": 0}}),
            vec![],
        );
        let conversation = normalize_pull_request(&meta(), raw);
        assert_eq!(
            conversation.project_events,
            Some(ProjectEvents::Hidden { count: 0 })
        );
    }

    fn entry_of(item: &ConversationItem) -> &ConversationEntry {
        match item {
            ConversationItem::Entry(entry) => entry,
            _ => panic!("expected an entry"),
        }
    }

    fn event_of(item: &ConversationItem) -> &ConversationEvent {
        match item {
            ConversationItem::Event(event) => event,
            _ => panic!("expected an event"),
        }
    }

    #[test]
    fn should_flag_a_bot_author_and_drop_the_bot_suffix_from_its_login() {
        let cases = [
            (
                json!({"login": "dependabot", "avatarUrl": "https://a/1", "__typename": "Bot"}),
                "dependabot",
                true,
            ),
            (
                json!({"login": "dependabot[bot]", "avatar_url": "https://a/1", "type": "Bot"}),
                "dependabot",
                true,
            ),
            (
                json!({"login": "alice", "avatarUrl": "https://a/2", "__typename": "User"}),
                "alice",
                false,
            ),
            (
                json!({"login": "alice", "avatar_url": "https://a/2", "type": "User"}),
                "alice",
                false,
            ),
        ];
        for (raw, login, is_bot) in cases {
            let raw: RawAuthor = serde_json::from_value(raw.clone()).unwrap();
            let got = author(Some(raw), None).unwrap();
            assert_eq!((got.login.as_str(), got.is_bot), (login, is_bot));
        }
    }

    #[test]
    fn should_normalize_an_issue_with_comments_and_state_events() {
        let conversation = normalize_issue(
            &meta(),
            issue(
                "OPEN",
                vec![
                    comment_node("IC_1", "<p>first</p>"),
                    event_node("ClosedEvent", "CE_1"),
                    event_node("ReopenedEvent", "RE_1"),
                ],
            ),
        );
        assert_eq!(conversation.kind, ConversationKind::Issue);
        assert_eq!(conversation.state, Some(ConversationState::Open));
        assert_eq!(conversation.number, Some(7));
        assert_eq!(conversation.html_url, "https://github.com/o/r/issues/7");
        assert_eq!(conversation.branch, None);
        assert_eq!(conversation.items.len(), 4);
        let post = entry_of(&conversation.items[0]);
        assert_eq!(post.kind, EntryKind::Post);
        assert_eq!(post.body_html.as_str(), "<p>It <b>crashes</b></p>");
        assert_eq!(post.author.as_ref().unwrap().login, "carol");
        let comment = entry_of(&conversation.items[1]);
        assert_eq!(comment.kind, EntryKind::Comment);
        assert_eq!(comment.id, "IC_1");
        let events: Vec<EventKind> = conversation.items[2..]
            .iter()
            .map(|item| event_of(item).kind.clone())
            .collect();
        assert_eq!(
            events,
            [
                EventKind::Closed {
                    close_reason: None,
                    closer: None,
                    duplicate_of: None
                },
                EventKind::Reopened
            ]
        );
    }

    #[test]
    fn should_mark_a_closed_issue_closed_and_sanitize_comment_bodies() {
        let conversation = normalize_issue(
            &meta(),
            issue(
                "CLOSED",
                vec![comment_node("IC_1", "<img src=x onerror=y><p>ok</p>")],
            ),
        );
        assert_eq!(conversation.state, Some(ConversationState::Closed));
        let body = entry_of(&conversation.items[1]).body_html.as_str();
        assert!(!body.contains("onerror"));
        assert!(body.contains("<p>ok</p>"));
    }

    #[test]
    fn should_use_the_thread_url_when_the_api_url_is_not_on_github() {
        let mut raw = issue("OPEN", vec![]);
        raw.url = Some("https://evil.example.com/o/r/issues/7".to_owned());
        let conversation = normalize_issue(&meta(), raw);
        assert_eq!(conversation.html_url, "https://github.com/o/r/issues/7");
    }

    #[test]
    fn should_normalize_a_review_with_nested_comments_and_a_merged_event() {
        let review = json!({
            "__typename": "PullRequestReview", "id": "PRR_1", "state": "CHANGES_REQUESTED",
            "bodyHTML": "<p>Please fix</p>", "createdAt": "2026-11-15T11:00:00Z",
            "author": author_json("dave"),
            "comments": {"nodes": [
                {"bodyHTML": "<p>here</p>", "author": {"login": "dave"}, "path": "src/a.rs",
                 "createdAt": "2026-11-15T11:01:00Z"},
                {"bodyHTML": "<p>and here</p>", "author": {"login": "dave"}, "path": "src/b.rs",
                 "createdAt": "2026-11-15T11:02:00Z"},
            ]},
        });
        let conversation = normalize_pull_request(
            &meta(),
            pull_request(json!({}), vec![review, event_node("MergedEvent", "ME_1")]),
        );
        assert_eq!(conversation.kind, ConversationKind::PullRequest);
        assert_eq!(conversation.state, Some(ConversationState::Merged));
        let review = entry_of(&conversation.items[1]);
        assert_eq!(review.kind, EntryKind::Review);
        assert_eq!(review.review_state.as_deref(), Some("CHANGES_REQUESTED"));
        assert!(!review.truncated);
        assert_eq!(review.children.len(), 2);
        let nested = entry_of(&review.children[0]);
        assert_eq!(nested.kind, EntryKind::Comment);
        assert_eq!(nested.path.as_deref(), Some("src/a.rs"));
        assert_eq!(nested.id, "PRR_1-comment-0");
        assert_eq!(
            nested.author.as_ref().unwrap().avatar_url,
            "https://github.com/dave.png"
        );
        assert!(matches!(
            event_of(&conversation.items[2]).kind,
            EventKind::Merged { .. }
        ));
    }

    #[test]
    fn should_tag_each_author_with_their_own_entrys_association() {
        let authored = |id: &str, association: &str| {
            json!({
                "__typename": "IssueComment", "id": id, "author": author_json("alice"),
                "authorAssociation": association,
            })
        };
        let mut review = authored("PRR_1", "COLLABORATOR");
        review["__typename"] = json!("PullRequestReview");
        review["comments"] = json!({"totalCount": 1, "nodes": [authored("PRRC_1", "CONTRIBUTOR")]});
        let conversation = normalize_pull_request(
            &meta(),
            pull_request(
                json!({"authorAssociation": "OWNER"}),
                vec![authored("IC_1", "MEMBER"), review],
            ),
        );
        let tag = |item: &ConversationItem| entry_of(item).author.as_ref().unwrap().association;
        let items = &conversation.items;
        assert_eq!(tag(&items[0]), Some(AuthorAssociation::Owner));
        assert_eq!(tag(&items[1]), Some(AuthorAssociation::Member));
        assert_eq!(tag(&items[2]), Some(AuthorAssociation::Collaborator));
        assert_eq!(
            tag(&entry_of(&items[2]).children[0]),
            Some(AuthorAssociation::Contributor)
        );
    }

    #[test]
    fn should_mark_a_review_with_more_than_fifty_comments_truncated() {
        let review = |total: i64| {
            json!({
                "__typename": "PullRequestReview", "id": "PRR_1", "state": "COMMENTED",
                "bodyHTML": "", "createdAt": "2026-11-15T11:00:00Z", "author": author_json("dave"),
                "comments": {"totalCount": total, "nodes": []},
            })
        };
        let truncated = |total| {
            let conversation =
                normalize_pull_request(&meta(), pull_request(json!({}), vec![review(total)]));
            entry_of(&conversation.items[1]).truncated
        };
        assert!(truncated(51));
        assert!(!truncated(50));
    }

    #[test]
    fn should_set_the_branch_only_for_a_finished_pull_request_with_a_live_branch() {
        for finished in [json!({}), json!({"state": "CLOSED", "merged": false})] {
            let live = normalize_pull_request(&meta(), pull_request(finished, vec![]));
            assert_eq!(
                live.branch,
                Some(ConversationBranch {
                    name: "fix-it".to_owned(),
                    ref_id: "REF_1".to_owned(),
                    repo_name_with_owner: "o/r".to_owned(),
                })
            );
        }

        let cases = [
            ("deleted branch", json!({"headRef": null})),
            (
                "moved oid",
                json!({"headRef": {"id": "REF_1", "name": "fix-it", "target": {"oid": "def456"}}}),
            ),
            (
                "default branch",
                json!({"headRef": {"id": "REF_2", "name": "main", "target": {"oid": "abc123"}}}),
            ),
            ("open", json!({"state": "OPEN", "merged": false})),
            ("no head repository", json!({"headRepository": null})),
            (
                "branch in a fork the viewer can only read",
                json!({"headRepository": {
                    "nameWithOwner": "contributor/r", "viewerPermission": "READ",
                    "defaultBranchRef": {"name": "main"},
                }}),
            ),
            (
                "branch protection forbids deletion",
                json!({"headRef": {
                    "id": "REF_1", "name": "fix-it", "target": {"oid": "abc123"},
                    "refUpdateRule": {"allowsDeletions": false},
                }}),
            ),
            (
                "a ruleset forbids deletion",
                json!({"headRef": {
                    "id": "REF_1", "name": "fix-it", "target": {"oid": "abc123"},
                    "rules": {"nodes": [{"type": "DELETION"}]},
                }}),
            ),
        ];
        for (label, overrides) in cases {
            let conversation = normalize_pull_request(&meta(), pull_request(overrides, vec![]));
            assert_eq!(conversation.branch, None, "{label}");
        }
    }

    #[test]
    fn should_derive_the_pull_request_state() {
        let state =
            |overrides| normalize_pull_request(&meta(), pull_request(overrides, vec![])).state;
        assert_eq!(
            state(json!({"state": "OPEN", "merged": false, "isDraft": true})),
            Some(ConversationState::Draft)
        );
        assert_eq!(
            state(json!({"state": "OPEN", "merged": false})),
            Some(ConversationState::Open)
        );
        assert_eq!(
            state(json!({"state": "CLOSED", "merged": false})),
            Some(ConversationState::Closed)
        );
        assert_eq!(state(json!({})), Some(ConversationState::Merged));
    }

    #[test]
    fn should_round_trip_items_through_json_with_a_type_tag() {
        let conversation = normalize_issue(
            &meta(),
            issue("OPEN", vec![event_node("ClosedEvent", "CE_1")]),
        );
        let json = serde_json::to_value(&conversation).unwrap();
        assert_eq!(json["items"][0]["type"], "post");
        assert_eq!(json["items"][1]["type"], "event");
        assert_eq!(json["items"][1]["event"], "closed");
        assert_eq!(json["kind"], "issue");
        let back: Conversation = serde_json::from_value(json).unwrap();
        assert_eq!(back, conversation);
    }

    fn close_reason_of(conversation: &Conversation) -> Option<CloseReason> {
        match &event_of(&conversation.items[1]).kind {
            EventKind::Closed { close_reason, .. } => *close_reason,
            other => panic!("expected a closed event, got {other:?}"),
        }
    }

    #[test]
    fn should_give_a_closed_issue_event_each_close_reason() {
        for (raw, expected) in [
            (Some("COMPLETED"), Some(CloseReason::Completed)),
            (Some("NOT_PLANNED"), Some(CloseReason::NotPlanned)),
            (Some("DUPLICATE"), Some(CloseReason::Duplicate)),
            (None, None),
        ] {
            let node = closed_node("CE_1", "2026-11-15T12:00:00Z", raw);
            let conversation = normalize_issue(&meta(), issue("CLOSED", vec![node]));
            assert_eq!(close_reason_of(&conversation), expected, "{raw:?}");
        }
    }

    #[test]
    fn should_give_a_pull_request_closed_event_no_close_reason() {
        let node = closed_node("CE_1", "2026-11-15T12:00:00Z", Some("COMPLETED"));
        let conversation = normalize_pull_request(
            &meta(),
            pull_request(json!({"state": "CLOSED", "merged": false}), vec![node]),
        );
        assert_eq!(close_reason_of(&conversation), None);
        assert_eq!(conversation.close_reason, None);
    }

    #[test]
    fn should_drop_the_closed_event_that_a_merge_records_a_second_later() {
        let nodes = vec![
            merged_node("ME_1", "2026-11-15T12:00:00Z"),
            closed_node("CE_1", "2026-11-15T12:00:01Z", Some("COMPLETED")),
        ];
        let conversation = normalize_pull_request(&meta(), pull_request(json!({}), nodes));
        assert_eq!(
            event_ids(&conversation),
            [(merged_without_details(), "ME_1".to_owned())]
        );
    }

    #[test]
    fn should_keep_the_first_closed_event_of_a_closed_reopened_then_merged_pull_request() {
        let nodes = vec![
            closed_node("CE_1", "2026-11-15T10:00:00Z", Some("COMPLETED")),
            json!({
                "__typename": "ReopenedEvent", "id": "RE_1", "createdAt": "2026-11-15T11:00:00Z",
                "actor": {"login": "bob"},
            }),
            merged_node("ME_1", "2026-11-15T12:00:00Z"),
            closed_node("CE_2", "2026-11-15T12:00:00Z", Some("COMPLETED")),
        ];
        let conversation = normalize_pull_request(&meta(), pull_request(json!({}), nodes));
        assert_eq!(
            event_ids(&conversation),
            [
                (
                    EventKind::Closed {
                        close_reason: None,
                        closer: None,
                        duplicate_of: None
                    },
                    "CE_1".to_owned()
                ),
                (EventKind::Reopened, "RE_1".to_owned()),
                (merged_without_details(), "ME_1".to_owned()),
            ]
        );
    }

    #[test]
    fn should_derive_the_issue_state() {
        let state = |state, status: &str| {
            let mut raw = issue(state, vec![]);
            raw.status = serde_json::from_value(json!({"name": status})).unwrap();
            normalize_issue(&meta(), raw).state
        };
        assert_eq!(state("OPEN", "Draft"), Some(ConversationState::Draft));
        assert_eq!(state("OPEN", "Backlog"), Some(ConversationState::Open));
        assert_eq!(state("CLOSED", "Draft"), Some(ConversationState::Closed));
    }

    #[test]
    fn should_set_the_close_reason_only_on_a_closed_issue() {
        let closed = normalize_issue(
            &meta(),
            issue_with_reason("CLOSED", Some("NOT_PLANNED"), vec![]),
        );
        assert_eq!(closed.close_reason, Some(CloseReason::NotPlanned));
        let open = normalize_issue(&meta(), issue_with_reason("OPEN", None, vec![]));
        assert_eq!(open.close_reason, None);
    }

    fn subject_event(typename: &str, field: &str, subject: Value) -> Value {
        let mut node = event_node(typename, "EV_1");
        node[field] = subject;
        node
    }

    fn kind_of(conversation: &Conversation) -> EventKind {
        event_of(&conversation.items[1]).kind.clone()
    }

    #[test]
    fn should_normalize_review_requests_for_a_user_a_team_and_a_bot() {
        for (reviewer, expected) in [
            (json!({"__typename": "User", "login": "alice"}), "alice"),
            (
                json!({"__typename": "Team", "combinedSlug": "acme/core-team"}),
                "acme/core-team",
            ),
            (json!({"__typename": "Bot", "login": "copilot"}), "copilot"),
        ] {
            let node = subject_event("ReviewRequestedEvent", "requestedReviewer", reviewer);
            let conversation = normalize_pull_request(&meta(), pull_request(json!({}), vec![node]));
            assert_eq!(
                kind_of(&conversation),
                EventKind::ReviewRequested {
                    subject: Some(expected.to_owned())
                }
            );
        }
    }

    #[test]
    fn should_normalize_each_timeline_event_with_its_own_data() {
        let team = json!({"__typename": "Team", "combinedSlug": "acme/core-team"});
        let user = json!({"__typename": "User", "login": "alice"});
        let cases = [
            (
                "LabeledEvent",
                json!({"label": {"name": "bug", "color": "d73a4a"}}),
                EventKind::Labeled {
                    label: ConversationLabel {
                        name: "bug".into(),
                        color: "d73a4a".into(),
                    },
                },
            ),
            (
                "UnlabeledEvent",
                json!({"label": {"name": "bug", "color": "d73a4a"}}),
                EventKind::Unlabeled {
                    label: ConversationLabel {
                        name: "bug".into(),
                        color: "d73a4a".into(),
                    },
                },
            ),
            (
                "MilestonedEvent",
                json!({"milestoneTitle": "v2"}),
                EventKind::Milestoned { title: "v2".into() },
            ),
            (
                "DemilestonedEvent",
                json!({"milestoneTitle": "v2"}),
                EventKind::Demilestoned { title: "v2".into() },
            ),
            (
                "RenamedTitleEvent",
                json!({"previousTitle": "Old", "currentTitle": "New"}),
                EventKind::RenamedTitle {
                    previous_title: "Old".into(),
                    current_title: "New".into(),
                },
            ),
            (
                "BaseRefChangedEvent",
                json!({"previousRefName": "main", "currentRefName": "next"}),
                EventKind::BaseRefChanged {
                    previous_ref: "main".into(),
                    current_ref: "next".into(),
                },
            ),
            (
                "UnassignedEvent",
                json!({"assignee": user}),
                EventKind::Unassigned {
                    subject: Some("alice".into()),
                },
            ),
            (
                "ReviewRequestRemovedEvent",
                json!({"requestedReviewer": team}),
                EventKind::ReviewRequestRemoved {
                    subject: Some("acme/core-team".into()),
                },
            ),
            (
                "ReviewDismissedEvent",
                json!({"dismissalMessage": "Stale", "review": {"author": {"login": "alice"}}}),
                EventKind::ReviewDismissed {
                    review_author: Some("alice".into()),
                    review_url: None,
                    stale_commit: None,
                    message: Some("Stale".into()),
                },
            ),
            (
                "ReviewDismissedEvent",
                json!({
                    "review": {"url": "https://github.com/o/r/pull/1#pullrequestreview-5", "author": {"login": "alice"}},
                    "pullRequestCommit": {"commit": {"abbreviatedOid": "238bd78", "messageHeadline": "Fix it", "url": "https://github.com/o/r/commit/238bd78"}}
                }),
                EventKind::ReviewDismissed {
                    review_author: Some("alice".into()),
                    review_url: Some("https://github.com/o/r/pull/1#pullrequestreview-5".into()),
                    stale_commit: Some(LinkedCommit {
                        repository: None,
                        abbreviated_oid: "238bd78".into(),
                        headline: "Fix it".into(),
                        url: "https://github.com/o/r/commit/238bd78".into(),
                    }),
                    message: None,
                },
            ),
            (
                "ReviewDismissedEvent",
                json!({"dismissalMessage": "", "review": null}),
                EventKind::ReviewDismissed {
                    review_author: None,
                    review_url: None,
                    stale_commit: None,
                    message: None,
                },
            ),
            (
                "ReviewDismissedEvent",
                json!({"previousReviewState": "CHANGES_REQUESTED", "review": {"id": "PRR_9", "author": {"login": "alice"}}}),
                EventKind::ReviewDismissed {
                    review_author: Some("alice".into()),
                    review_url: None,
                    stale_commit: None,
                    message: None,
                },
            ),
            (
                "MergedEvent",
                json!({"mergeCommit": referenced_commit("o/r"), "mergeRefName": "main"}),
                EventKind::Merged {
                    commit: Some(LinkedCommit {
                        repository: None,
                        abbreviated_oid: "1a2b3c4".into(),
                        headline: "Fix the bug".into(),
                        url: "https://github.com/o/r/commit/1a2b3c4".into(),
                    }),
                    ref_name: Some("main".into()),
                },
            ),
            (
                "MergedEvent",
                json!({"mergeCommit": null, "mergeRefName": "release/2.x"}),
                EventKind::Merged {
                    commit: None,
                    ref_name: Some("release/2.x".into()),
                },
            ),
            (
                "ClosedEvent",
                json!({"closer": {"__typename": "Commit", "abbreviatedOid": "1a2b3c4", "messageHeadline": "Fix the bug", "url": "https://github.com/o/r/commit/1a2b3c4", "repository": {"nameWithOwner": "o/r"}}}),
                closed_by(Closer::Commit {
                    commit: LinkedCommit {
                        repository: None,
                        abbreviated_oid: "1a2b3c4".into(),
                        headline: "Fix the bug".into(),
                        url: "https://github.com/o/r/commit/1a2b3c4".into(),
                    },
                }),
            ),
            (
                "ClosedEvent",
                json!({"closer": {"__typename": "Commit", "abbreviatedOid": "9f8e7d6", "messageHeadline": "Fix the bug", "url": "https://github.com/x/y/commit/9f8e7d6", "repository": {"nameWithOwner": "x/y"}}}),
                closed_by(Closer::Commit {
                    commit: LinkedCommit {
                        repository: Some("x/y".into()),
                        abbreviated_oid: "9f8e7d6".into(),
                        headline: "Fix the bug".into(),
                        url: "https://github.com/x/y/commit/9f8e7d6".into(),
                    },
                }),
            ),
            (
                "ClosedEvent",
                json!({"closer": {"__typename": "PullRequest", "number": 12, "title": "Item 12", "url": "https://github.com/o/r/pull/12", "repository": {"nameWithOwner": "o/r"}}}),
                closed_by(Closer::PullRequest {
                    pull_request: LinkedSubject {
                        kind: LinkedSubjectKind::PullRequest,
                        number: 12,
                        title: "Item 12".into(),
                        repository: None,
                        url: "https://github.com/o/r/pull/12".into(),
                    },
                }),
            ),
            (
                "ClosedEvent",
                json!({"closer": {"__typename": "PullRequest", "number": 4, "title": "Item 4", "url": "https://github.com/x/y/pull/4", "repository": {"nameWithOwner": "x/y"}}}),
                closed_by(Closer::PullRequest {
                    pull_request: LinkedSubject {
                        kind: LinkedSubjectKind::PullRequest,
                        number: 4,
                        title: "Item 4".into(),
                        repository: Some("x/y".into()),
                        url: "https://github.com/x/y/pull/4".into(),
                    },
                }),
            ),
            (
                "ClosedEvent",
                json!({"closer": {"__typename": "ProjectV2"}}),
                closed_by_nothing(),
            ),
            ("ClosedEvent", json!({"closer": null}), closed_by_nothing()),
            (
                "MarkedAsDuplicateEvent",
                json!({"isCrossRepository": false, "duplicate": linked_side("PullRequest", "PR_7", 7, "o/r"), "canonical": linked_side("Issue", "I_34", 34, "o/r")}),
                EventKind::MarkedAsDuplicate {
                    side: DuplicateSide::Duplicate,
                    other: linked_issue(34, None),
                },
            ),
            (
                "MarkedAsDuplicateEvent",
                json!({"isCrossRepository": true, "duplicate": linked_side("Issue", "I_5", 5, "x/y"), "canonical": linked_side("PullRequest", "PR_7", 7, "o/r")}),
                EventKind::MarkedAsDuplicate {
                    side: DuplicateSide::Canonical,
                    other: linked_issue(5, Some("x/y")),
                },
            ),
            (
                "UnmarkedAsDuplicateEvent",
                json!({"isCrossRepository": false, "duplicate": linked_side("PullRequest", "PR_7", 7, "o/r"), "canonical": linked_side("Issue", "I_34", 34, "o/r")}),
                EventKind::UnmarkedAsDuplicate {
                    side: DuplicateSide::Duplicate,
                    other: linked_issue(34, None),
                },
            ),
            (
                "UnmarkedAsDuplicateEvent",
                json!({"isCrossRepository": false, "duplicate": linked_side("Issue", "I_5", 5, "o/r"), "canonical": linked_side("PullRequest", "PR_7", 7, "o/r")}),
                EventKind::UnmarkedAsDuplicate {
                    side: DuplicateSide::Canonical,
                    other: linked_issue(5, None),
                },
            ),
            (
                "HeadRefDeletedEvent",
                json!({"headRefName": "feature/login"}),
                EventKind::HeadRefDeleted {
                    ref_name: "feature/login".into(),
                },
            ),
            (
                "HeadRefRestoredEvent",
                json!({"pullRequest": {"headRefName": "feature/login"}}),
                EventKind::HeadRefRestored {
                    ref_name: "feature/login".into(),
                },
            ),
            (
                "LockedEvent",
                json!({"lockReason": "OFF_TOPIC"}),
                EventKind::Locked {
                    reason: Some(LockReason::OffTopic),
                },
            ),
            (
                "LockedEvent",
                json!({"lockReason": "RESOLVED"}),
                EventKind::Locked {
                    reason: Some(LockReason::Resolved),
                },
            ),
            (
                "LockedEvent",
                json!({"lockReason": "SPAM"}),
                EventKind::Locked {
                    reason: Some(LockReason::Spam),
                },
            ),
            (
                "LockedEvent",
                json!({"lockReason": "TOO_HEATED"}),
                EventKind::Locked {
                    reason: Some(LockReason::TooHeated),
                },
            ),
            (
                "LockedEvent",
                json!({"lockReason": null}),
                EventKind::Locked { reason: None },
            ),
            (
                "LockedEvent",
                json!({"lockReason": "SOMETHING_NEW"}),
                EventKind::Locked { reason: None },
            ),
            ("UnlockedEvent", json!({}), EventKind::Unlocked),
            (
                "AutoMergeEnabledEvent",
                json!({"enabler": {"login": "alice"}}),
                EventKind::AutoMergeEnabled {
                    method: AutoMergeMethod::Merge,
                },
            ),
            (
                "AutoSquashEnabledEvent",
                json!({"enabler": {"login": "alice"}}),
                EventKind::AutoMergeEnabled {
                    method: AutoMergeMethod::Squash,
                },
            ),
            (
                "AutoRebaseEnabledEvent",
                json!({"enabler": {"login": "alice"}}),
                EventKind::AutoMergeEnabled {
                    method: AutoMergeMethod::Rebase,
                },
            ),
            (
                "AutoMergeDisabledEvent",
                json!({"disabler": {"login": "alice"}, "reason": "A new commit was pushed."}),
                EventKind::AutoMergeDisabled {
                    reason: Some("A new commit was pushed.".into()),
                },
            ),
            (
                "AutoMergeDisabledEvent",
                json!({"disabler": null, "reason": null}),
                EventKind::AutoMergeDisabled { reason: None },
            ),
            (
                "TransferredEvent",
                json!({"fromRepository": {"nameWithOwner": "acme/old-home"}}),
                EventKind::Transferred {
                    from_repository: Some("acme/old-home".into()),
                },
            ),
            (
                "TransferredEvent",
                json!({"fromRepository": null}),
                EventKind::Transferred {
                    from_repository: None,
                },
            ),
            ("PinnedEvent", json!({}), EventKind::Pinned),
            ("UnpinnedEvent", json!({}), EventKind::Unpinned),
            (
                "AddedToProjectV2Event",
                json!({"project": {"title": "Roadmap", "url": "https://github.com/orgs/acme/projects/1"}}),
                EventKind::AddedToProject { project: roadmap() },
            ),
            (
                "RemovedFromProjectV2Event",
                json!({"project": {"title": "Roadmap", "url": "https://github.com/orgs/acme/projects/1"}}),
                EventKind::RemovedFromProject { project: roadmap() },
            ),
            (
                "ProjectV2ItemStatusChangedEvent",
                json!({"project": {"title": "Roadmap", "url": "https://github.com/orgs/acme/projects/1"}, "previousStatus": "Todo", "status": "In Progress"}),
                EventKind::ProjectStatusChanged {
                    project: roadmap(),
                    previous_status: "Todo".into(),
                    status: "In Progress".into(),
                },
            ),
            (
                "ConvertedFromDraftEvent",
                json!({"project": {"title": "Roadmap", "url": "https://github.com/orgs/acme/projects/1"}}),
                EventKind::ConvertedFromDraft { project: roadmap() },
            ),
            (
                "ParentIssueAddedEvent",
                json!({"parent": linked_side("Issue", "I_9", 9, "o/r")}),
                EventKind::ParentIssueAdded {
                    parent: linked_issue(9, None),
                },
            ),
            (
                "ParentIssueRemovedEvent",
                json!({"parent": linked_side("Issue", "I_5", 5, "x/y")}),
                EventKind::ParentIssueRemoved {
                    parent: linked_issue(5, Some("x/y")),
                },
            ),
            (
                "SubIssueAddedEvent",
                json!({"subIssue": linked_side("Issue", "I_9", 9, "o/r")}),
                EventKind::SubIssueAdded {
                    sub_issue: linked_issue(9, None),
                },
            ),
            (
                "SubIssueRemovedEvent",
                json!({"subIssue": linked_side("Issue", "I_5", 5, "x/y")}),
                EventKind::SubIssueRemoved {
                    sub_issue: linked_issue(5, Some("x/y")),
                },
            ),
            (
                "IssueTypeAddedEvent",
                json!({"issueType": {"name": "Bug"}}),
                EventKind::IssueTypeAdded {
                    issue_type: "Bug".into(),
                },
            ),
            (
                "IssueTypeRemovedEvent",
                json!({"issueType": {"name": "Bug"}}),
                EventKind::IssueTypeRemoved {
                    issue_type: "Bug".into(),
                },
            ),
            (
                "IssueTypeChangedEvent",
                json!({"issueType": {"name": "Feature"}, "prevIssueType": {"name": "Bug"}}),
                EventKind::IssueTypeChanged {
                    issue_type: "Feature".into(),
                    previous_issue_type: "Bug".into(),
                },
            ),
            (
                "IssueFieldAddedEvent",
                json!({"issueField": {"__typename": "IssueFieldText", "name": "Owner team"}, "value": "Platform"}),
                EventKind::IssueFieldAdded {
                    field: "Owner team".into(),
                    value: "Platform".into(),
                },
            ),
            (
                "IssueFieldAddedEvent",
                json!({"issueField": {"__typename": "IssueFieldMultiSelect", "name": "Platforms"}, "options": [{"name": "macOS"}, {"name": "Linux"}]}),
                EventKind::IssueFieldAdded {
                    field: "Platforms".into(),
                    value: "macOS, Linux".into(),
                },
            ),
            (
                "IssueFieldChangedEvent",
                json!({"issueField": {"__typename": "IssueFieldSingleSelect", "name": "Priority"}, "previousOptions": [{"name": "Low"}], "newOptions": [{"name": "High"}]}),
                EventKind::IssueFieldChanged {
                    field: "Priority".into(),
                    previous_value: Some("Low".into()),
                    value: Some("High".into()),
                },
            ),
            (
                "IssueFieldChangedEvent",
                json!({"issueField": {"__typename": "IssueFieldNumber", "name": "Estimate"}, "previousValue": null, "newValue": "5"}),
                EventKind::IssueFieldChanged {
                    field: "Estimate".into(),
                    previous_value: None,
                    value: Some("5".into()),
                },
            ),
            (
                "IssueFieldRemovedEvent",
                json!({"issueField": {"__typename": "IssueFieldSingleSelect", "name": "Priority"}, "options": [{"name": "High"}]}),
                EventKind::IssueFieldRemoved {
                    field: "Priority".into(),
                    value: Some("High".into()),
                },
            ),
            (
                "BlockedByAddedEvent",
                json!({"blockingIssue": linked_side("Issue", "I_9", 9, "o/r")}),
                EventKind::BlockedByAdded {
                    blocking_issue: linked_issue(9, None),
                },
            ),
            (
                "BlockedByRemovedEvent",
                json!({"blockingIssue": linked_side("Issue", "I_5", 5, "x/y")}),
                EventKind::BlockedByRemoved {
                    blocking_issue: linked_issue(5, Some("x/y")),
                },
            ),
            (
                "BlockingAddedEvent",
                json!({"blockedIssue": linked_side("Issue", "I_9", 9, "o/r")}),
                EventKind::BlockingAdded {
                    blocked_issue: linked_issue(9, None),
                },
            ),
            (
                "BlockingRemovedEvent",
                json!({"blockedIssue": linked_side("Issue", "I_5", 5, "x/y")}),
                EventKind::BlockingRemoved {
                    blocked_issue: linked_issue(5, Some("x/y")),
                },
            ),
            (
                "ConvertedToDiscussionEvent",
                json!({"discussion": {"number": 34, "title": "Talk", "url": "https://github.com/o/r/discussions/34"}}),
                EventKind::ConvertedToDiscussion {
                    discussion: LinkedDiscussion {
                        number: 34,
                        title: "Talk".into(),
                        url: "https://github.com/o/r/discussions/34".into(),
                    },
                },
            ),
            (
                "CommentDeletedEvent",
                json!({"deletedCommentAuthor": {"login": "octocat"}}),
                EventKind::CommentDeleted {
                    author: Some("octocat".into()),
                },
            ),
            (
                "CommentDeletedEvent",
                json!({"deletedCommentAuthor": null}),
                EventKind::CommentDeleted { author: None },
            ),
            (
                "UserBlockedEvent",
                json!({"blockedUser": {"login": "octocat"}, "blockDuration": "THREE_DAYS"}),
                EventKind::UserBlocked {
                    user: "octocat".into(),
                    duration: BlockDuration::ThreeDays,
                },
            ),
            (
                "UserBlockedEvent",
                json!({"blockedUser": {"login": "octocat"}, "blockDuration": "PERMANENT"}),
                EventKind::UserBlocked {
                    user: "octocat".into(),
                    duration: BlockDuration::Permanent,
                },
            ),
            (
                "DeployedEvent",
                json!({"deployment": {"environment": "Preview"}}),
                EventKind::Deployed {
                    environment: "Preview".into(),
                },
            ),
            (
                "DeploymentEnvironmentChangedEvent",
                json!({"deploymentStatus": {"environment": "Production"}}),
                EventKind::DeploymentEnvironmentChanged {
                    environment: "Production".into(),
                },
            ),
            (
                "IssueCommentPinnedEvent",
                json!({"issueComment": {"url": "https://github.com/o/r/issues/1#issuecomment-5"}}),
                EventKind::CommentPinned {
                    comment_url: "https://github.com/o/r/issues/1#issuecomment-5".into(),
                },
            ),
            (
                "IssueCommentUnpinnedEvent",
                json!({"issueComment": {"url": "https://github.com/o/r/issues/1#issuecomment-6"}}),
                EventKind::CommentUnpinned {
                    comment_url: "https://github.com/o/r/issues/1#issuecomment-6".into(),
                },
            ),
            (
                "AddedToMergeQueueEvent",
                json!({"enqueuer": {"login": "alice"}}),
                EventKind::AddedToMergeQueue,
            ),
            (
                "RemovedFromMergeQueueEvent",
                json!({"reason": "failed status checks"}),
                EventKind::RemovedFromMergeQueue {
                    reason: Some("failed status checks".into()),
                },
            ),
            (
                "AddedToStackEvent",
                json!({"stackNumber": 12}),
                EventKind::AddedToStack {
                    stack_number: Some(12),
                },
            ),
            (
                "RemovedFromStackEvent",
                json!({"stackNumber": null}),
                EventKind::RemovedFromStack { stack_number: None },
            ),
            (
                "BaseRefDeletedEvent",
                json!({"baseRefName": "release/1.0"}),
                EventKind::BaseRefDeleted {
                    ref_name: Some("release/1.0".into()),
                },
            ),
            (
                "BaseRefForcePushedEvent",
                json!({"ref": {"name": "main"}, "beforeCommit": {"abbreviatedOid": "aaaaaaa"}, "afterCommit": {"abbreviatedOid": "bbbbbbb"}}),
                EventKind::BaseRefForcePushed {
                    ref_name: Some("main".into()),
                    before_oid: Some("aaaaaaa".into()),
                    after_oid: Some("bbbbbbb".into()),
                },
            ),
            (
                "AutomaticBaseChangeSucceededEvent",
                json!({"oldBase": "feature/a", "newBase": "main"}),
                EventKind::AutomaticBaseChangeSucceeded {
                    old_base: "feature/a".into(),
                    new_base: "main".into(),
                },
            ),
            (
                "AutomaticBaseChangeFailedEvent",
                json!({"oldBase": "feature/a", "newBase": "main"}),
                EventKind::AutomaticBaseChangeFailed {
                    old_base: "feature/a".into(),
                    new_base: "main".into(),
                },
            ),
            (
                "CrossReferencedEvent",
                json!({"isCrossRepository": false, "willCloseTarget": false, "source": linked_side("Issue", "I_9", 9, "o/r")}),
                EventKind::CrossReferenced {
                    source: LinkedSubject {
                        kind: LinkedSubjectKind::Issue,
                        number: 9,
                        title: "Item 9".into(),
                        repository: None,
                        url: "https://github.com/o/r/issues/9".into(),
                    },
                    source_state: None,
                    source_close_reason: None,
                    will_close_target: false,
                },
            ),
            (
                "CrossReferencedEvent",
                json!({"isCrossRepository": true, "willCloseTarget": true, "source": linked_side("PullRequest", "PR_4", 4, "x/y")}),
                EventKind::CrossReferenced {
                    source: LinkedSubject {
                        kind: LinkedSubjectKind::PullRequest,
                        number: 4,
                        title: "Item 4".into(),
                        repository: Some("x/y".into()),
                        url: "https://github.com/x/y/issues/4".into(),
                    },
                    source_state: None,
                    source_close_reason: None,
                    will_close_target: true,
                },
            ),
            (
                "ReferencedEvent",
                json!({"isCrossRepository": false, "commitRepository": {"nameWithOwner": "o/r"}, "referencedCommit": referenced_commit("o/r")}),
                EventKind::Referenced {
                    commit: LinkedCommit {
                        repository: None,
                        abbreviated_oid: "1a2b3c4".into(),
                        headline: "Fix the bug".into(),
                        url: "https://github.com/o/r/commit/1a2b3c4".into(),
                    },
                    author: Some(ConversationAuthor {
                        login: "ada".into(),
                        avatar_url: "https://avatars.githubusercontent.com/u/1".into(),
                        is_bot: false,
                        association: None,
                    }),
                    author_name: Some("Ada".into()),
                },
            ),
            (
                "ReferencedEvent",
                json!({"isCrossRepository": true, "commitRepository": {"nameWithOwner": "x/y"}, "referencedCommit": referenced_commit("x/y")}),
                EventKind::Referenced {
                    commit: LinkedCommit {
                        repository: Some("x/y".into()),
                        abbreviated_oid: "1a2b3c4".into(),
                        headline: "Fix the bug".into(),
                        url: "https://github.com/x/y/commit/1a2b3c4".into(),
                    },
                    author: Some(ConversationAuthor {
                        login: "ada".into(),
                        avatar_url: "https://avatars.githubusercontent.com/u/1".into(),
                        is_bot: false,
                        association: None,
                    }),
                    author_name: Some("Ada".into()),
                },
            ),
        ];
        for (typename, fields, expected) in cases {
            let mut node = event_node(typename, "EV_1");
            for (key, value) in fields.as_object().unwrap() {
                node[key] = value.clone();
            }
            let conversation = normalize_pull_request(&meta(), pull_request(json!({}), vec![node]));
            assert_eq!(kind_of(&conversation), expected, "{typename}");
        }
    }

    #[test]
    fn should_give_a_cross_reference_the_state_of_a_source_that_ended() {
        let issue_source = |state: &str, reason: Option<&str>| {
            let mut side = linked_side("Issue", "I_9", 9, "o/r");
            side["issueState"] = json!(state);
            side["stateReason"] = json!(reason);
            side
        };
        let pull_request_source = |state: &str| {
            let mut side = linked_side("PullRequest", "PR_9", 9, "o/r");
            side["pullRequestState"] = json!(state);
            side
        };
        let cases = [
            (
                pull_request_source("MERGED"),
                Some(SubjectState::Merged),
                None,
            ),
            (
                pull_request_source("CLOSED"),
                Some(SubjectState::Closed),
                None,
            ),
            (pull_request_source("OPEN"), None, None),
            (
                issue_source("CLOSED", Some("COMPLETED")),
                Some(SubjectState::Closed),
                Some(CloseReason::Completed),
            ),
            (
                issue_source("CLOSED", Some("NOT_PLANNED")),
                Some(SubjectState::Closed),
                Some(CloseReason::NotPlanned),
            ),
            (issue_source("OPEN", Some("REOPENED")), None, None),
        ];
        for (source, state, reason) in cases {
            let node = subject_event("CrossReferencedEvent", "source", source.clone());
            let conversation = normalize_issue(&meta(), issue("OPEN", vec![node]));
            let EventKind::CrossReferenced {
                source_state,
                source_close_reason,
                ..
            } = kind_of(&conversation)
            else {
                panic!("expected a cross-reference");
            };
            assert_eq!(
                (source_state, source_close_reason),
                (state, reason),
                "{source}"
            );
        }
    }

    fn closed_by(closer: Closer) -> EventKind {
        EventKind::Closed {
            close_reason: None,
            closer: Some(closer),
            duplicate_of: None,
        }
    }

    fn closed_by_nothing() -> EventKind {
        EventKind::Closed {
            close_reason: None,
            closer: None,
            duplicate_of: None,
        }
    }

    /// The issue `linked_side("Issue", ..)` builds, as the DTO.
    fn linked_issue(number: i64, repository: Option<&str>) -> LinkedSubject {
        let name = repository.unwrap_or("o/r");
        LinkedSubject {
            kind: LinkedSubjectKind::Issue,
            number,
            title: format!("Item {number}"),
            repository: repository.map(str::to_owned),
            url: format!("https://github.com/{name}/issues/{number}"),
        }
    }

    fn roadmap() -> LinkedProject {
        LinkedProject {
            title: "Roadmap".into(),
            url: "https://github.com/orgs/acme/projects/1".into(),
        }
    }

    fn referenced_commit(repository: &str) -> Value {
        json!({
            "abbreviatedOid": "1a2b3c4", "messageHeadline": "Fix the bug",
            "url": format!("https://github.com/{repository}/commit/1a2b3c4"),
            "author": {"name": "Ada", "user": {"login": "ada", "avatarUrl": "https://avatars.githubusercontent.com/u/1"}},
        })
    }

    #[test]
    fn should_drop_a_reference_event_without_its_other_side() {
        let nodes = [
            ("CrossReferencedEvent", json!({"source": null})),
            (
                "CrossReferencedEvent",
                json!({"source": {"__typename": "Repository", "id": "R_1"}}),
            ),
            (
                "CrossReferencedEvent",
                json!({"source": {"__typename": "PullRequest", "id": "PR_5"}}),
            ),
            ("ReferencedEvent", json!({"referencedCommit": null})),
        ];
        for (typename, fields) in nodes {
            let mut node = event_node(typename, "EV_1");
            for (key, value) in fields.as_object().unwrap() {
                node[key] = value.clone();
            }
            let conversation = normalize_issue(&meta(), issue("OPEN", vec![node]));
            assert_eq!(conversation.items.len(), 1, "{typename}");
        }
    }

    #[test]
    fn should_name_the_conversation_a_closed_issue_duplicates() {
        let cases = [
            (
                "closed as a duplicate of an issue here",
                Some("DUPLICATE"),
                linked_side("Issue", "I_34", 34, "o/r"),
                Some(linked_issue(34, None)),
            ),
            (
                "closed as a duplicate of an issue elsewhere",
                Some("DUPLICATE"),
                linked_side("Issue", "I_5", 5, "x/y"),
                Some(linked_issue(5, Some("x/y"))),
            ),
            (
                "a target GitHub returns for a close that is not a duplicate",
                Some("COMPLETED"),
                linked_side("Issue", "I_34", 34, "o/r"),
                None,
            ),
            (
                "a target GitHub withholds",
                Some("DUPLICATE"),
                json!({"__typename": "Issue", "id": "I_8"}),
                None,
            ),
        ];
        for (name, reason, target, expected) in cases {
            let mut node = closed_node("CE_1", "2026-11-15T12:00:00Z", reason);
            node["duplicateOf"] = target;
            let conversation = normalize_issue(&meta(), issue("CLOSED", vec![node]));
            match kind_of(&conversation) {
                EventKind::Closed { duplicate_of, .. } => {
                    assert_eq!(duplicate_of, expected, "{name}")
                }
                other => panic!("expected a closed event, got {other:?}"),
            }
        }
    }

    #[test]
    fn should_drop_a_duplicate_event_without_a_usable_other_side() {
        let this = |id: &str| linked_side("PullRequest", id, 7, "o/r");
        let cases = [
            ("canonical withheld", this("PR_7"), Value::Null),
            ("duplicate withheld", Value::Null, this("PR_7")),
            (
                "other side of an unknown type",
                this("PR_7"),
                json!({"__typename": "Repository", "id": "R_1"}),
            ),
            (
                "neither side is this conversation",
                linked_side("Issue", "I_1", 1, "o/r"),
                linked_side("Issue", "I_2", 2, "o/r"),
            ),
        ];
        for (name, duplicate, canonical) in cases {
            for typename in ["MarkedAsDuplicateEvent", "UnmarkedAsDuplicateEvent"] {
                let mut node = event_node(typename, "EV_1");
                node["duplicate"] = duplicate.clone();
                node["canonical"] = canonical.clone();
                let conversation =
                    normalize_pull_request(&meta(), pull_request(json!({}), vec![node]));
                assert_eq!(conversation.items.len(), 1, "{typename}: {name}");
            }
        }
    }

    #[test]
    fn should_keep_a_closed_event_whose_closer_lacks_its_fields() {
        let closers = [
            json!({"__typename": "Commit"}),
            json!({"__typename": "PullRequest", "number": 3}),
            json!({"__typename": "SomethingNew"}),
        ];
        for closer in closers {
            let mut node = closed_node("CE_1", "2026-11-15T12:00:00Z", Some("COMPLETED"));
            node["closer"] = closer;
            let conversation = normalize_issue(&meta(), issue("CLOSED", vec![node]));
            assert_eq!(
                kind_of(&conversation),
                EventKind::Closed {
                    close_reason: Some(CloseReason::Completed),
                    closer: None,
                    duplicate_of: None,
                }
            );
        }
    }

    #[test]
    fn should_give_a_dismissed_review_the_state_it_had_before() {
        let review = |id: &str| {
            json!({
                "__typename": "PullRequestReview", "id": id, "state": "DISMISSED",
                "bodyHTML": "", "createdAt": "2026-11-15T09:00:00Z", "author": author_json("alice"),
            })
        };
        let dismissal = |review_id: &str, state: &str| {
            let mut node = event_node("ReviewDismissedEvent", "RD_1");
            node["previousReviewState"] = json!(state);
            node["review"] = json!({"id": review_id, "author": {"login": "alice"}});
            node
        };
        // The dismissal sits after the review in GitHub's order and may come from a later page,
        // so the state must not depend on which comes first.
        let nodes = vec![
            review("PRR_1"),
            review("PRR_2"),
            dismissal("PRR_1", "CHANGES_REQUESTED"),
            dismissal("PRR_3", "APPROVED"),
        ];
        let conversation = normalize_pull_request(&meta(), pull_request(json!({}), nodes));
        let states: Vec<_> = conversation
            .items
            .iter()
            .filter_map(|item| match item {
                ConversationItem::Entry(entry) if entry.kind == EntryKind::Review => {
                    Some((entry.id.as_str(), entry.previous_review_state.as_deref()))
                }
                _ => None,
            })
            .collect();
        assert_eq!(
            states,
            [("PRR_1", Some("CHANGES_REQUESTED")), ("PRR_2", None)]
        );
    }

    #[test]
    fn should_drop_a_project_event_whose_project_is_hidden_or_off_github() {
        let off_github = json!({"title": "Roadmap", "url": "https://evil.example/projects/1"});
        for (typename, project) in [
            ("AddedToProjectV2Event", Value::Null),
            ("RemovedFromProjectV2Event", Value::Null),
            ("ProjectV2ItemStatusChangedEvent", Value::Null),
            ("ConvertedFromDraftEvent", Value::Null),
            ("AddedToProjectV2Event", off_github),
        ] {
            let mut node = event_node(typename, "EV_1");
            node["project"] = project;
            node["previousStatus"] = json!("Todo");
            node["status"] = json!("Done");
            let conversation = normalize_issue(&meta(), issue("OPEN", vec![node]));
            assert_eq!(conversation.items.len(), 1, "{typename}");
        }
    }

    #[test]
    fn should_drop_an_issue_structure_event_whose_other_side_is_hidden() {
        let nameless_field = json!({"__typename": "IssueFieldFuture"});
        for (typename, key, value) in [
            ("ParentIssueAddedEvent", "parent", Value::Null),
            ("SubIssueRemovedEvent", "subIssue", Value::Null),
            ("IssueTypeAddedEvent", "issueType", Value::Null),
            ("IssueFieldAddedEvent", "issueField", nameless_field),
            ("IssueFieldAddedEvent", "issueField", Value::Null),
        ] {
            let mut node = event_node(typename, "EV_1");
            node[key] = value;
            node["value"] = json!("Platform");
            let conversation = normalize_issue(&meta(), issue("OPEN", vec![node]));
            assert_eq!(conversation.items.len(), 1, "{typename}");
        }
    }

    #[test]
    fn should_drop_a_blocking_or_housekeeping_event_without_what_its_row_names() {
        let off_github = json!({"number": 34, "title": "Talk", "url": "https://evil.example/d/34"});
        for (typename, key, value) in [
            ("BlockedByAddedEvent", "blockingIssue", Value::Null),
            ("BlockingRemovedEvent", "blockedIssue", Value::Null),
            ("ConvertedToDiscussionEvent", "discussion", Value::Null),
            ("ConvertedToDiscussionEvent", "discussion", off_github),
            ("UserBlockedEvent", "blockedUser", Value::Null),
            ("UserBlockedEvent", "blockDuration", json!("ONE_YEAR")),
        ] {
            let mut node = event_node(typename, "EV_1");
            node["blockedUser"] = json!({"login": "octocat"});
            node["blockDuration"] = json!("ONE_DAY");
            node[key] = value;
            let conversation = normalize_issue(&meta(), issue("OPEN", vec![node]));
            assert_eq!(conversation.items.len(), 1, "{typename} {key}");
        }
    }

    #[test]
    fn should_drop_a_deployment_or_pin_event_without_what_its_row_names() {
        for (typename, key, value) in [
            ("DeployedEvent", "deployment", json!({"environment": null})),
            (
                "DeploymentEnvironmentChangedEvent",
                "deploymentStatus",
                Value::Null,
            ),
            ("IssueCommentPinnedEvent", "issueComment", Value::Null),
            (
                "IssueCommentUnpinnedEvent",
                "issueComment",
                json!({"url": "https://evil.example/c/1"}),
            ),
        ] {
            let mut node = event_node(typename, "EV_1");
            node[key] = value;
            let conversation = normalize_issue(&meta(), issue("OPEN", vec![node]));
            assert_eq!(conversation.items.len(), 1, "{typename}");
        }
    }

    #[test]
    fn should_drop_a_branch_event_without_its_branch_name() {
        for (typename, fields) in [
            ("HeadRefDeletedEvent", json!({})),
            ("HeadRefRestoredEvent", json!({"pullRequest": null})),
        ] {
            let mut node = event_node(typename, "EV_1");
            for (key, value) in fields.as_object().unwrap() {
                node[key] = value.clone();
            }
            let conversation = normalize_issue(&meta(), issue("OPEN", vec![node]));
            assert_eq!(conversation.items.len(), 1, "{typename}");
        }
    }

    #[test]
    fn should_name_the_user_who_turned_auto_merge_on_or_off_or_queued_over_the_actor() {
        for (typename, key) in [
            ("AutoMergeEnabledEvent", "enabler"),
            ("AutoMergeDisabledEvent", "disabler"),
            ("AddedToMergeQueueEvent", "enqueuer"),
        ] {
            let mut named = event_node(typename, "EV_1");
            named[key] = json!({"login": "alice"});
            let mut unnamed = event_node(typename, "EV_2");
            unnamed[key] = Value::Null;
            let mut nobody = event_node(typename, "EV_3");
            nobody[key] = Value::Null;
            nobody["actor"] = Value::Null;
            let conversation = normalize_pull_request(
                &meta(),
                pull_request(json!({}), vec![named, unnamed, nobody]),
            );
            let actors: Vec<_> = conversation.items[1..]
                .iter()
                .map(|item| event_of(item).actor.clone())
                .collect();
            assert_eq!(actors, [Some("alice".into()), Some("bob".into()), None]);
        }
    }

    #[test]
    fn should_keep_the_avatar_of_the_user_named_in_an_event() {
        let mut merged = event_node("MergedEvent", "EV_1");
        merged["actor"] = author_json("bob");
        let mut queued = event_node("AddedToMergeQueueEvent", "EV_2");
        queued["actor"] = author_json("bob");
        queued["enqueuer"] = author_json("alice");
        let conversation =
            normalize_pull_request(&meta(), pull_request(json!({}), vec![merged, queued]));
        let events: Vec<_> = conversation.items[1..].iter().map(event_of).collect();
        assert_eq!(events[0].actor.as_deref(), Some("bob"));
        assert_eq!(
            events[0].actor_avatar_url.as_deref(),
            Some("https://avatars.githubusercontent.com/bob")
        );
        assert_eq!(events[1].actor.as_deref(), Some("alice"));
        assert_eq!(
            events[1].actor_avatar_url.as_deref(),
            Some("https://avatars.githubusercontent.com/alice")
        );
    }

    #[test]
    fn should_flag_an_event_caused_by_a_bot() {
        for (typename, is_bot) in [("Bot", true), ("User", false)] {
            let mut labeled = event_node("LabeledEvent", "EV_1");
            labeled["label"] = json!({"name": "dependencies", "color": "0366d6"});
            labeled["actor"] = json!({"__typename": typename, "login": "dependabot"});
            let conversation =
                normalize_pull_request(&meta(), pull_request(json!({}), vec![labeled]));
            assert_eq!(event_of(&conversation.items[1]).actor_is_bot, is_bot);
        }
    }

    #[test]
    fn should_normalize_a_review_request_with_a_null_reviewer() {
        let node = subject_event("ReviewRequestedEvent", "requestedReviewer", Value::Null);
        let conversation = normalize_pull_request(&meta(), pull_request(json!({}), vec![node]));
        assert_eq!(
            kind_of(&conversation),
            EventKind::ReviewRequested { subject: None }
        );
    }

    #[test]
    fn should_nest_review_replies_under_their_thread_starter_without_repeating_the_diff() {
        let review = json!({
            "__typename": "PullRequestReview", "id": "PRR_1", "state": "COMMENTED",
            "bodyHTML": "", "createdAt": "2026-11-15T11:00:00Z",
            "author": author_json("dave"),
            "comments": {"nodes": [
                {"id": "RC_1", "bodyHTML": "<p>start</p>", "author": {"login": "dave"}, "path": "src/a.rs",
                 "diffHunk": "@@ -1 +1 @@\n-old\n+new", "createdAt": "2026-11-15T11:01:00Z"},
                {"id": "RC_2", "bodyHTML": "<p>reply</p>", "author": {"login": "erin"}, "path": "src/a.rs",
                 "diffHunk": "@@ -1 +1 @@\n-old\n+new", "replyTo": {"id": "RC_1"},
                 "createdAt": "2026-11-15T11:02:00Z"},
                {"id": "RC_3", "bodyHTML": "<p>elsewhere</p>", "author": {"login": "erin"}, "path": "src/b.rs",
                 "diffHunk": "@@ -1 +1 @@\n-x\n+y", "replyTo": {"id": "RC_9"},
                 "createdAt": "2026-11-15T11:03:00Z"},
            ]},
        });
        let conversation = normalize_pull_request(&meta(), pull_request(json!({}), vec![review]));
        let review = entry_of(&conversation.items[1]);
        assert_eq!(review.children.len(), 2);
        let starter = entry_of(&review.children[0]);
        assert!(starter.diff_hunk.is_some());
        assert_eq!(starter.children.len(), 1);
        let reply = entry_of(&starter.children[0]);
        assert_eq!(reply.id, "RC_2");
        assert_eq!(reply.path, None);
        assert_eq!(reply.diff_hunk, None);
        let orphan = entry_of(&review.children[1]);
        assert_eq!(orphan.id, "RC_3");
        assert!(orphan.diff_hunk.is_some());
    }

    #[test]
    fn should_add_only_the_thread_replies_the_timeline_left_out() {
        let review = json!({
            "__typename": "PullRequestReview", "id": "PRR_1", "state": "COMMENTED",
            "bodyHTML": "", "createdAt": "2026-11-15T11:00:00Z", "author": author_json("dave"),
            "comments": {"nodes": [
                {"id": "RC_1", "bodyHTML": "<p>start</p>", "path": "src/a.rs", "diffHunk": "@@ -1 +1 @@"},
                {"id": "RC_2", "bodyHTML": "<p>same review</p>", "replyTo": {"id": "RC_1"}},
                {"id": "RC_3", "bodyHTML": "<p>no replies</p>", "path": "src/b.rs"},
            ]},
        });
        let mut conversation =
            normalize_pull_request(&meta(), pull_request(json!({}), vec![review]));
        let threads = serde_json::from_value(json!([
            {"comments": {"nodes": [
                {"id": "RC_1", "bodyHTML": "<p>start</p>"},
                {"id": "RC_2", "bodyHTML": "<p>same review</p>"},
                {"id": "RC_4", "bodyHTML": "<p>later</p><script>x</script>", "author": author_json("erin"),
                 "createdAt": "2026-11-15T12:00:00Z", "state": "SUBMITTED"},
                {"id": "RC_5", "bodyHTML": "<p>my draft</p>", "state": "PENDING"},
            ]}},
            {"comments": {"nodes": [{"id": "RC_3", "bodyHTML": "<p>no replies</p>"}]}},
        ]))
        .unwrap();

        add_thread_replies(&mut conversation, threads);

        let review = entry_of(&conversation.items[1]);
        let starter = entry_of(&review.children[0]);
        let ids: Vec<&str> = starter.children.iter().map(ConversationItem::id).collect();
        assert_eq!(ids, ["RC_2", "RC_4"]);
        let reply = entry_of(&starter.children[1]);
        assert_eq!(reply.body_html.as_str(), "<p>later</p>");
        assert_eq!(reply.author.as_ref().unwrap().login, "erin");
        assert_eq!(reply.created_at, "2026-11-15T12:00:00Z");
        assert!(entry_of(&review.children[1]).children.is_empty());
    }

    #[test]
    fn should_normalize_assignments_for_a_user_and_a_bot_on_an_issue_and_a_pull_request() {
        for assignee in [
            json!({"__typename": "User", "login": "alice"}),
            json!({"__typename": "Bot", "login": "alice"}),
        ] {
            let node = subject_event("AssignedEvent", "assignee", assignee);
            let issue = normalize_issue(&meta(), issue("OPEN", vec![node.clone()]));
            let pull = normalize_pull_request(&meta(), pull_request(json!({}), vec![node]));
            for conversation in [issue, pull] {
                assert_eq!(
                    kind_of(&conversation),
                    EventKind::Assigned {
                        subject: Some("alice".to_owned())
                    }
                );
            }
        }
    }

    #[test]
    fn should_normalize_an_assignment_with_a_null_assignee() {
        let node = subject_event("AssignedEvent", "assignee", Value::Null);
        let conversation = normalize_issue(&meta(), issue("OPEN", vec![node]));
        assert_eq!(
            kind_of(&conversation),
            EventKind::Assigned { subject: None }
        );
    }

    fn commit_node(id: &str, headline: &str, committed_date: &str, author: Value) -> Value {
        json!({
            "__typename": "PullRequestCommit", "id": id,
            "commit": {
                "abbreviatedOid": "1a2b3c4", "messageHeadline": headline,
                "url": "https://github.com/o/r/commit/1a2b3c4", "committedDate": committed_date,
                "author": author,
            },
        })
    }

    fn approval(id: &str, created_at: &str, teams: &[&str]) -> Value {
        json!({
            "__typename": "PullRequestReview", "id": id, "state": "APPROVED", "bodyHTML": "",
            "createdAt": created_at, "author": author_json("dave"),
            "onBehalfOf": {"nodes": teams.iter().map(|team| json!({"combinedSlug": team})).collect::<Vec<_>>()},
            "comments": {"nodes": []},
        })
    }

    fn linked_side(typename: &str, id: &str, number: i64, repository: &str) -> Value {
        json!({
            "__typename": typename, "id": id, "number": number, "title": format!("Item {number}"),
            "url": format!("https://github.com/{repository}/issues/{number}"),
            "repository": {"nameWithOwner": repository},
        })
    }

    fn link_node(typename: &str, source: Value, subject: Value, cross: bool) -> Value {
        json!({
            "__typename": typename, "id": "CN_1", "createdAt": "2026-11-15T09:00:00Z",
            "actor": {"login": "carol"}, "isCrossRepository": cross,
            "source": source, "subject": subject,
        })
    }

    /// A merged pull request whose timeline holds commits, a force-push, two approvals on behalf of a
    /// team, and a linked issue. GitHub returns timeline items in timeline order; a commit's committed
    /// date can be older than the items before it, and the order must still hold.
    #[test]
    fn should_keep_a_pull_request_timeline_in_the_order_github_returns_it() {
        let nodes = vec![
            event_node("ReadyForReviewEvent", "RFR_1"),
            link_node(
                "ConnectedEvent",
                linked_side("PullRequest", "PR_7", 7, "o/r"),
                linked_side("Issue", "I_3", 3, "o/r"),
                false,
            ),
            subject_event(
                "ReviewRequestedEvent",
                "requestedReviewer",
                json!({"__typename": "Team", "combinedSlug": "acme/mobile"}),
            ),
            approval("PRR_1", "2026-11-15T13:00:00Z", &["acme/mobile"]),
            json!({
                "__typename": "HeadRefForcePushedEvent", "id": "FP_1", "createdAt": "2026-11-15T14:00:00Z",
                "actor": {"login": "carol"}, "ref": {"name": "fix-it"},
                "beforeCommit": {"abbreviatedOid": "aaaaaaa"}, "afterCommit": {"abbreviatedOid": "bbbbbbb"},
            }),
            commit_node(
                "PRC_1",
                "Merge main and resolve conflicts",
                "2026-11-15T08:00:00Z",
                json!({"name": "Carol", "user": author_json("carol")}),
            ),
            approval("PRR_2", "2026-11-15T15:00:00Z", &["acme/mobile"]),
            merged_node("ME_1", "2026-11-15T16:00:00Z"),
            closed_node("CE_1", "2026-11-15T16:00:00Z", None),
        ];
        let conversation = normalize_pull_request(&meta(), pull_request(json!({}), nodes));
        let ids: Vec<&str> = conversation
            .items
            .iter()
            .map(ConversationItem::id)
            .collect();
        assert_eq!(
            ids,
            [
                "post", "RFR_1", "CN_1", "EV_1", "PRR_1", "FP_1", "PRC_1", "PRR_2", "ME_1"
            ]
        );
        assert_eq!(
            entry_of(&conversation.items[4]).on_behalf_of,
            ["acme/mobile"]
        );
        assert_eq!(
            event_of(&conversation.items[5]).kind,
            EventKind::HeadRefForcePushed {
                ref_name: Some("fix-it".to_owned()),
                before_oid: Some("aaaaaaa".to_owned()),
                after_oid: Some("bbbbbbb".to_owned()),
            }
        );
        let ConversationItem::Commit(commit) = &conversation.items[6] else {
            panic!("expected a commit");
        };
        assert_eq!(commit.headline, "Merge main and resolve conflicts");
        assert_eq!(commit.author.as_ref().unwrap().login, "carol");
        assert_eq!(commit.created_at, "2026-11-15T08:00:00Z");
    }

    #[test]
    fn should_name_a_commit_author_without_an_account_and_keep_its_link_on_github() {
        let nodes = vec![
            commit_node(
                "PRC_1",
                "Fix",
                "2026-11-15T08:00:00Z",
                json!({"name": "Some Author", "user": null}),
            ),
            json!({
                "__typename": "PullRequestCommit", "id": "PRC_2",
                "commit": {
                    "abbreviatedOid": "9f9f9f9", "messageHeadline": "Elsewhere",
                    "url": "https://evil.example.com/commit/9f9f9f9",
                    "committedDate": "2026-11-15T09:00:00Z", "author": null,
                },
            }),
        ];
        let conversation = normalize_pull_request(&meta(), pull_request(json!({}), nodes));
        let commits: Vec<&ConversationCommit> = conversation.items[1..]
            .iter()
            .map(|item| match item {
                ConversationItem::Commit(commit) => commit,
                _ => panic!("expected a commit"),
            })
            .collect();
        assert_eq!(commits[0].author, None);
        assert_eq!(commits[0].author_name.as_deref(), Some("Some Author"));
        assert_eq!(commits[0].url, "https://github.com/o/r/commit/1a2b3c4");
        assert_eq!(commits[1].author_name, None);
        assert_eq!(commits[1].url, meta().html_url);
    }

    fn commit_with_rollup(id: &str, rollup: Value) -> Value {
        json!({
            "__typename": "PullRequestCommit", "id": id,
            "commit": {
                "abbreviatedOid": "1a2b3c4", "messageHeadline": "Fix",
                "url": "https://github.com/o/r/commit/1a2b3c4",
                "committedDate": "2026-11-15T08:00:00Z", "author": null,
                "statusCheckRollup": rollup,
            },
        })
    }

    #[test]
    fn should_keep_each_commits_check_state_and_read_a_null_rollup_as_none() {
        let nodes = vec![
            commit_with_rollup("PRC_1", json!({"state": "FAILURE"})),
            commit_with_rollup("PRC_2", json!({"state": "SUCCESS"})),
            commit_with_rollup("PRC_3", json!({"state": "PENDING"})),
            commit_with_rollup("PRC_4", json!({"state": "ERROR"})),
            commit_with_rollup("PRC_5", json!({"state": "EXPECTED"})),
            commit_with_rollup("PRC_6", Value::Null),
        ];
        let conversation = normalize_pull_request(&meta(), pull_request(json!({}), nodes));
        let states: Vec<Option<CheckRollupState>> = conversation.items[1..]
            .iter()
            .map(|item| match item {
                ConversationItem::Commit(commit) => commit.check_state,
                _ => panic!("expected a commit"),
            })
            .collect();
        assert_eq!(
            states,
            vec![
                Some(CheckRollupState::Failure),
                Some(CheckRollupState::Success),
                Some(CheckRollupState::Pending),
                Some(CheckRollupState::Error),
                Some(CheckRollupState::Expected),
                None,
            ]
        );
    }

    #[test]
    fn should_link_the_other_side_of_a_connected_or_disconnected_event() {
        let this = || linked_side("Issue", "I_7", 7, "o/r");
        let pull = || linked_side("PullRequest", "PR_9", 9, "o/r");
        let foreign = || linked_side("PullRequest", "PR_4", 4, "x/y");
        let withheld = json!({"__typename": "PullRequest", "id": "PR_5"});
        let linked = |kind, number: i64, repository: Option<&str>, url: &str| LinkedSubject {
            kind,
            number,
            title: format!("Item {number}"),
            repository: repository.map(str::to_owned),
            url: url.to_owned(),
        };
        let cases = [
            (
                link_node("ConnectedEvent", pull(), this(), false),
                Some(EventKind::Connected {
                    linked: linked(
                        LinkedSubjectKind::PullRequest,
                        9,
                        None,
                        "https://github.com/o/r/issues/9",
                    ),
                }),
            ),
            (
                link_node("DisconnectedEvent", this(), pull(), false),
                Some(EventKind::Disconnected {
                    linked: linked(
                        LinkedSubjectKind::PullRequest,
                        9,
                        None,
                        "https://github.com/o/r/issues/9",
                    ),
                }),
            ),
            (
                link_node("ConnectedEvent", foreign(), this(), true),
                Some(EventKind::Connected {
                    linked: linked(
                        LinkedSubjectKind::PullRequest,
                        4,
                        Some("x/y"),
                        "https://github.com/x/y/issues/4",
                    ),
                }),
            ),
            (link_node("ConnectedEvent", withheld, this(), false), None),
        ];
        for (node, expected) in cases {
            let conversation = normalize_issue(&meta(), issue("OPEN", vec![node]));
            let actual = conversation
                .items
                .get(1)
                .map(|item| event_of(item).kind.clone());
            assert_eq!(actual, expected);
        }
    }

    #[test]
    fn should_normalize_a_force_push_whose_commits_are_gone() {
        let node = json!({
            "__typename": "HeadRefForcePushedEvent", "id": "FP_1", "createdAt": "2026-11-15T14:00:00Z",
            "actor": {"login": "carol"}, "ref": null, "beforeCommit": null, "afterCommit": null,
        });
        let conversation = normalize_pull_request(&meta(), pull_request(json!({}), vec![node]));
        assert_eq!(
            kind_of(&conversation),
            EventKind::HeadRefForcePushed {
                ref_name: None,
                before_oid: None,
                after_oid: None,
            }
        );
    }

    fn discussion(closed: bool, comments: Vec<Value>) -> RawDiscussion {
        serde_json::from_value(json!({
            "id": "D_1", "title": "Roadmap", "number": 3, "url": "https://github.com/o/r/discussions/3",
            "bodyHTML": "<p>plan</p><script>x()</script>", "createdAt": "2026-11-14T09:00:00Z",
            "closed": closed, "author": author_json("carol"),
            "comments": {"pageInfo": {"hasNextPage": false, "endCursor": null}, "nodes": comments},
        }))
        .unwrap()
    }

    fn discussion_comment(id: &str, total: Option<i64>, replies: Vec<Value>) -> Value {
        json!({
            "id": id, "bodyHTML": format!("<p>{id}</p>"), "createdAt": "2026-11-15T10:00:00Z",
            "author": author_json("alice"),
            "replies": {"totalCount": total, "nodes": replies},
        })
    }

    fn reply(id: &str) -> Value {
        json!({
            "id": id, "bodyHTML": "<p>re</p>", "createdAt": "2026-11-15T11:00:00Z",
            "author": author_json("bob"),
        })
    }

    #[test]
    fn should_normalize_a_discussion_with_comments_and_nested_replies() {
        let conversation = normalize_discussion(
            &meta(),
            discussion(
                false,
                vec![
                    discussion_comment("DC_1", Some(2), vec![reply("DR_1"), reply("DR_2")]),
                    discussion_comment("DC_2", None, vec![]),
                ],
            ),
        );
        assert_eq!(conversation.kind, ConversationKind::Discussion);
        assert_eq!(conversation.state, Some(ConversationState::Open));
        assert_eq!(conversation.number, Some(7));
        assert_eq!(
            conversation.html_url,
            "https://github.com/o/r/discussions/3"
        );
        assert_eq!(conversation.items.len(), 3);
        let post = entry_of(&conversation.items[0]);
        assert_eq!(post.kind, EntryKind::Post);
        assert_eq!(post.body_html.as_str(), "<p>plan</p>");
        let first = entry_of(&conversation.items[1]);
        assert_eq!(first.kind, EntryKind::Comment);
        assert_eq!(first.id, "DC_1");
        assert!(!first.truncated);
        assert_eq!(first.children.len(), 2);
        let nested = entry_of(&first.children[1]);
        assert_eq!(nested.kind, EntryKind::Comment);
        assert_eq!(nested.id, "DR_2");
        assert!(entry_of(&conversation.items[2]).children.is_empty());
    }

    #[test]
    fn should_mark_a_discussion_comment_with_more_than_fifty_replies_truncated() {
        let truncated = |total: i64| {
            let conversation = normalize_discussion(
                &meta(),
                discussion(false, vec![discussion_comment("DC_1", Some(total), vec![])]),
            );
            entry_of(&conversation.items[1]).truncated
        };
        assert!(truncated(51));
        assert!(!truncated(50));
    }

    #[test]
    fn should_keep_the_labels_and_their_colors_in_order() {
        let label = |name: &str, color: &str| ConversationLabel {
            name: name.to_owned(),
            color: color.to_owned(),
        };
        let cases = [
            (
                json!({"nodes": [{"name": "bug", "color": "d73a4a"}, null, {"name": "ADR", "color": "6B23C9"}]}),
                vec![label("bug", "d73a4a"), label("ADR", "6B23C9")],
            ),
            (json!({"nodes": []}), vec![]),
            (Value::Null, vec![]),
        ];
        for (labels, expected) in cases {
            let raw = || serde_json::from_value(labels.clone()).unwrap();
            let issue = RawIssue {
                labels: raw(),
                ..issue("OPEN", vec![])
            };
            let pull_request = RawPullRequest {
                labels: raw(),
                ..pull_request(json!({}), vec![])
            };
            let discussion = RawDiscussion {
                labels: raw(),
                ..discussion(false, vec![])
            };
            assert_eq!(normalize_issue(&meta(), issue).labels, expected);
            assert_eq!(
                normalize_pull_request(&meta(), pull_request).labels,
                expected
            );
            assert_eq!(normalize_discussion(&meta(), discussion).labels, expected);
        }
    }

    #[test]
    fn should_mark_a_closed_discussion_closed() {
        let conversation = normalize_discussion(&meta(), discussion(true, vec![]));
        assert_eq!(conversation.state, Some(ConversationState::Closed));
    }

    fn commit(author: Value) -> RawCommit {
        serde_json::from_value(json!({
            "messageHeadline": "Fix crash", "messageBodyHTML": "<p>details</p><script>x()</script>",
            "url": "https://github.com/o/r/commit/abc123", "committedDate": "2026-11-14T09:00:00Z",
            "author": author,
            "comments": {"nodes": [{
                "bodyHTML": "<p>nice</p>", "createdAt": "2026-11-15T10:00:00Z",
                "author": {"login": "alice"},
            }]},
        }))
        .unwrap()
    }

    #[test]
    fn should_normalize_a_commit_with_comments_and_a_null_author_user() {
        let conversation = normalize_commit(&meta(), commit(json!({"user": null}))).unwrap();
        assert_eq!(conversation.kind, ConversationKind::Commit);
        assert_eq!(conversation.title, "Fix crash");
        assert_eq!(conversation.number, None);
        assert_eq!(conversation.state, None);
        assert_eq!(
            conversation.html_url,
            "https://github.com/o/r/commit/abc123"
        );
        let post = entry_of(&conversation.items[0]);
        assert_eq!(post.kind, EntryKind::Post);
        assert_eq!(post.author, None);
        assert_eq!(post.created_at, "2026-11-14T09:00:00Z");
        assert_eq!(post.body_html.as_str(), "<p>details</p>");
        let comment = entry_of(&conversation.items[1]);
        assert_eq!(comment.kind, EntryKind::Comment);
        assert_eq!(comment.id, "commit-0");
        assert_eq!(comment.author.as_ref().unwrap().login, "alice");
    }

    #[test]
    fn should_use_the_commit_author_user_and_reject_a_non_commit_object() {
        let with_user = normalize_commit(
            &meta(),
            commit(json!({"user": {"login": "carol", "avatarUrl": "https://a/carol"}})),
        )
        .unwrap();
        assert_eq!(
            entry_of(&with_user.items[0]).author.as_ref().unwrap().login,
            "carol"
        );
        let not_a_commit: RawCommit = serde_json::from_value(json!({})).unwrap();
        assert!(normalize_commit(&meta(), not_a_commit).is_none());
    }

    fn release(overrides: Value) -> RawRelease {
        let mut value = json!({
            "name": "Version 1", "tag_name": "v1.0.0",
            "html_url": "https://github.com/o/r/releases/tag/v1.0.0",
            "body_html": "<p>notes</p><script>x()</script>",
            "author": {"login": "carol", "avatar_url": "https://a/carol"},
            "published_at": "2026-11-14T09:00:00Z", "created_at": "2026-11-13T09:00:00Z",
        });
        for (key, replacement) in overrides.as_object().unwrap() {
            value[key] = replacement.clone();
        }
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn should_normalize_a_release_as_a_single_post() {
        let conversation = normalize_release(&meta(), release(json!({})), "notification title");
        assert_eq!(conversation.kind, ConversationKind::Release);
        assert_eq!(conversation.title, "Version 1");
        assert_eq!(conversation.number, None);
        assert_eq!(conversation.state, None);
        assert_eq!(
            conversation.html_url,
            "https://github.com/o/r/releases/tag/v1.0.0"
        );
        assert_eq!(conversation.items.len(), 1);
        let post = entry_of(&conversation.items[0]);
        assert_eq!(post.kind, EntryKind::Post);
        assert_eq!(post.body_html.as_str(), "<p>notes</p>");
        assert_eq!(post.created_at, "2026-11-14T09:00:00Z");
        let author = post.author.as_ref().unwrap();
        assert_eq!(author.login, "carol");
        assert_eq!(author.avatar_url, "https://a/carol");
    }

    #[test]
    fn should_title_a_release_by_name_then_tag_then_notification_title() {
        let title = |overrides: Value| {
            normalize_release(&meta(), release(overrides), "notification title").title
        };
        assert_eq!(title(json!({"name": ""})), "v1.0.0");
        assert_eq!(title(json!({"name": null})), "v1.0.0");
        assert_eq!(
            title(json!({"name": null, "tag_name": null})),
            "notification title"
        );
    }

    #[test]
    fn should_date_a_release_by_created_at_without_published_at() {
        let conversation =
            normalize_release(&meta(), release(json!({"published_at": null})), "title");
        assert_eq!(
            entry_of(&conversation.items[0]).created_at,
            "2026-11-13T09:00:00Z"
        );
    }

    /// The `isMinimized` and `minimizedReason` fields merged into a node, as GitHub returns them.
    fn with_minimized(mut node: Value, flags: &Value) -> Value {
        for (key, value) in flags.as_object().unwrap() {
            node[key] = value.clone();
        }
        node
    }

    fn minimized_cases() -> Vec<(Value, Option<Minimized>)> {
        vec![
            (
                json!({"isMinimized": true, "minimizedReason": "off-topic"}),
                Some(Minimized {
                    reason: Some("off-topic".to_owned()),
                }),
            ),
            (
                json!({"isMinimized": true, "minimizedReason": null}),
                Some(Minimized { reason: None }),
            ),
            (json!({"isMinimized": false, "minimizedReason": null}), None),
            // The flag decides, not the reason.
            (
                json!({"isMinimized": false, "minimizedReason": "spam"}),
                None,
            ),
            (json!({}), None),
        ]
    }

    #[test]
    fn should_carry_the_minimized_reason_only_for_a_minimized_entry_of_every_kind() {
        for (flags, expected) in minimized_cases() {
            let issue_comment = with_minimized(comment_node("IC_1", "<p>hi</p>"), &flags);
            let conversation = normalize_issue(&meta(), issue("OPEN", vec![issue_comment]));
            assert_eq!(
                entry_of(&conversation.items[1]).minimized,
                expected,
                "issue comment {flags}"
            );

            let review = with_minimized(
                json!({
                    "__typename": "PullRequestReview", "id": "PRR_1", "state": "COMMENTED",
                    "bodyHTML": "<p>review</p>", "createdAt": "2026-11-15T11:00:00Z",
                    "author": author_json("dave"),
                    "comments": {"totalCount": 2, "nodes": [
                        with_minimized(json!({
                            "id": "RC_1", "bodyHTML": "<p>here</p>", "author": author_json("dave"),
                            "path": "src/a.rs", "createdAt": "2026-11-15T11:00:00Z",
                        }), &flags),
                        json!({
                            "id": "RC_2", "bodyHTML": "<p>plain</p>", "author": author_json("dave"),
                            "path": "src/b.rs", "createdAt": "2026-11-15T11:00:00Z",
                        }),
                    ]},
                }),
                &flags,
            );
            let conversation =
                normalize_pull_request(&meta(), pull_request(json!({}), vec![review]));
            let review = entry_of(&conversation.items[1]);
            assert_eq!(review.minimized, expected, "review {flags}");
            assert_eq!(
                entry_of(&review.children[0]).minimized,
                expected,
                "review comment {flags}"
            );
            // Each review comment follows its own flag, not its review's.
            assert_eq!(entry_of(&review.children[1]).minimized, None);

            let reply_node = with_minimized(reply("DR_1"), &flags);
            let comment = with_minimized(
                discussion_comment("DC_1", Some(1), vec![reply_node]),
                &flags,
            );
            let conversation = normalize_discussion(&meta(), discussion(false, vec![comment]));
            let comment = entry_of(&conversation.items[1]);
            assert_eq!(comment.minimized, expected, "discussion comment {flags}");
            assert_eq!(
                entry_of(&comment.children[0]).minimized,
                expected,
                "reply {flags}"
            );

            let mut raw = commit(json!({"user": null}));
            let node: RawDiscussionNode = serde_json::from_value(with_minimized(
                json!({"id": "CC_1", "bodyHTML": "<p>nice</p>", "createdAt": "2026-11-15T10:00:00Z"}),
                &flags,
            ))
            .unwrap();
            raw.comments = Some(RawCommitComments {
                nodes: Some(vec![Some(node)]),
            });
            let conversation = normalize_commit(&meta(), raw).unwrap();
            assert_eq!(
                entry_of(&conversation.items[1]).minimized,
                expected,
                "commit comment {flags}"
            );
        }
    }
}
