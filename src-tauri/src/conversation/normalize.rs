//! Turns GraphQL issue, pull request, discussion, and commit responses and the REST release
//! response into the `Conversation` DTO. Every HTML body passes through `sanitize_html`.

use serde::Deserialize;

use super::sanitize::sanitize_html;
use crate::dto::{
    Conversation, ConversationAuthor, ConversationBranch, ConversationEntry, ConversationEvent,
    ConversationItem, ConversationKind, ConversationState, EntryKind, EventKind, EventTag,
};
use crate::github::graphql::close_reason;

const GITHUB_PREFIX: &str = "https://github.com/";
/// The review comment count the query fetches. A review with more shows "More on GitHub".
pub const REVIEW_COMMENT_LIMIT: i64 = 50;
/// The reply count the discussion query fetches per comment. A comment with more shows "More on
/// GitHub".
pub const DISCUSSION_REPLY_LIMIT: i64 = 50;

/// What the thread row supplies.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThreadMeta {
    pub thread_id: String,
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
}

#[derive(Debug, Deserialize)]
pub struct RawActor {
    pub login: String,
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
    #[serde(rename = "bodyHTML")]
    pub body_html: Option<String>,
    pub path: Option<String>,
    pub diff_hunk: Option<String>,
    /// The first comment of the thread this one answers. GitHub points every reply at the thread's first comment.
    pub reply_to: Option<RawReplyTo>,
    pub created_at: Option<String>,
    pub author: Option<RawAuthor>,
}

#[derive(Debug, Deserialize)]
pub struct RawReplyTo {
    pub id: Option<String>,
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
    pub created_at: Option<String>,
    pub author: Option<RawAuthor>,
    pub actor: Option<RawActor>,
    pub requested_reviewer: Option<RawSubject>,
    pub assignee: Option<RawSubject>,
    pub state: Option<String>,
    /// Only a `ClosedEvent` on an issue carries a meaningful value.
    pub state_reason: Option<String>,
    pub comments: Option<RawReviewComments>,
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
    pub title: String,
    pub number: Option<i64>,
    pub state: String,
    pub state_reason: Option<String>,
    pub url: Option<String>,
    #[serde(rename = "bodyHTML")]
    pub body_html: Option<String>,
    pub created_at: Option<String>,
    pub author: Option<RawAuthor>,
    pub timeline_items: Timeline,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawHeadRef {
    pub id: String,
    pub name: String,
    pub target: Option<RawTarget>,
}

#[derive(Debug, Deserialize)]
pub struct RawTarget {
    pub oid: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawHeadRepository {
    pub name_with_owner: String,
    pub default_branch_ref: Option<RawBranchName>,
}

#[derive(Debug, Deserialize)]
pub struct RawBranchName {
    pub name: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawPullRequest {
    pub title: String,
    pub number: Option<i64>,
    pub state: String,
    pub is_draft: bool,
    pub merged: bool,
    pub url: Option<String>,
    #[serde(rename = "bodyHTML")]
    pub body_html: Option<String>,
    pub created_at: Option<String>,
    pub author: Option<RawAuthor>,
    pub head_ref_oid: Option<String>,
    pub head_ref: Option<RawHeadRef>,
    pub head_repository: Option<RawHeadRepository>,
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
    pub created_at: Option<String>,
    pub author: Option<RawAuthor>,
    pub replies: Option<RawReplies>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawDiscussion {
    pub title: String,
    pub number: Option<i64>,
    pub url: Option<String>,
    #[serde(rename = "bodyHTML")]
    pub body_html: Option<String>,
    pub created_at: Option<String>,
    #[serde(default)]
    pub closed: bool,
    pub author: Option<RawAuthor>,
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

fn author(raw: Option<RawAuthor>) -> Option<ConversationAuthor> {
    raw.map(|raw| ConversationAuthor {
        avatar_url: raw
            .avatar_url
            .unwrap_or_else(|| format!("{GITHUB_PREFIX}{}.png", raw.login)),
        login: raw.login,
    })
}

fn html(body: Option<String>) -> String {
    sanitize_html(&body.unwrap_or_default())
}

fn html_url(meta: &ThreadMeta, api_url: Option<String>) -> String {
    api_url
        .filter(|url| url.starts_with(GITHUB_PREFIX))
        .unwrap_or_else(|| meta.html_url.clone())
}

fn entry(kind: EntryKind, id: String, body: Option<String>) -> ConversationEntry {
    ConversationEntry {
        kind,
        id,
        author: None,
        created_at: String::new(),
        body_html: html(body),
        review_state: None,
        path: None,
        diff_hunk: None,
        truncated: false,
        children: Vec::new(),
    }
}

fn post(
    id: &str,
    body: Option<String>,
    created_at: Option<String>,
    raw_author: Option<RawAuthor>,
) -> ConversationItem {
    ConversationItem::Entry(ConversationEntry {
        author: author(raw_author),
        created_at: created_at.unwrap_or_default(),
        ..entry(EntryKind::Post, id.to_owned(), body)
    })
}

fn event_kind(typename: &str) -> Option<EventKind> {
    match typename {
        "MergedEvent" => Some(EventKind::Merged),
        "ClosedEvent" => Some(EventKind::Closed),
        "ReopenedEvent" => Some(EventKind::Reopened),
        "ReviewRequestedEvent" => Some(EventKind::ReviewRequested),
        "AssignedEvent" => Some(EventKind::Assigned),
        _ => None,
    }
}

fn review_comments(review_id: &str, raw: RawReviewComments) -> (Vec<ConversationItem>, bool) {
    let nodes: Vec<RawReviewComment> = raw.nodes.into_iter().flatten().flatten().collect();
    let truncated = raw
        .total_count
        .is_some_and(|total| total > REVIEW_COMMENT_LIMIT);
    let mut children: Vec<ConversationEntry> = Vec::new();
    for (index, comment) in nodes.into_iter().enumerate() {
        // A reply whose thread starter is not in this review (it sits in another review, or past the fetched page) stays a comment of its own, with its file and diff.
        let starter = comment
            .reply_to
            .and_then(|reply_to| reply_to.id)
            .and_then(|id| children.iter().position(|child| child.id == id));
        let item = ConversationEntry {
            author: author(comment.author),
            created_at: comment.created_at.unwrap_or_default(),
            // A reply under its starter leaves out the file and diff the starter already shows.
            path: comment.path.filter(|_| starter.is_none()),
            diff_hunk: comment.diff_hunk.filter(|_| starter.is_none()),
            ..entry(
                EntryKind::Comment,
                comment
                    .id
                    .unwrap_or_else(|| format!("{review_id}-comment-{index}")),
                comment.body_html,
            )
        };
        match starter {
            Some(position) => children[position]
                .children
                .push(ConversationItem::Entry(item)),
            None => children.push(item),
        }
    }
    (
        children.into_iter().map(ConversationItem::Entry).collect(),
        truncated,
    )
}

/// What a timeline belongs to. Only an issue's closed event carries a close reason.
#[derive(Clone, Copy, PartialEq, Eq)]
enum TimelineSubject {
    Issue,
    PullRequest,
}

fn timeline_item(subject: TimelineSubject, node: RawNode) -> Option<ConversationItem> {
    let id = node.id.unwrap_or_default();
    let created_at = node.created_at.unwrap_or_default();
    if let Some(event) = event_kind(&node.typename) {
        return Some(ConversationItem::Event(ConversationEvent {
            tag: EventTag::Event,
            id,
            event,
            actor: node.actor.map(|actor| actor.login),
            subject: node
                .requested_reviewer
                .or(node.assignee)
                .and_then(|subject| subject.login.or(subject.combined_slug)),
            close_reason: if subject == TimelineSubject::Issue && event == EventKind::Closed {
                close_reason(node.state_reason.as_deref())
            } else {
                None
            },
            created_at,
        }));
    }
    match node.typename.as_str() {
        "IssueComment" => Some(ConversationItem::Entry(ConversationEntry {
            author: author(node.author),
            created_at,
            ..entry(EntryKind::Comment, id, node.body_html)
        })),
        "PullRequestReview" => {
            let (children, truncated) = node
                .comments
                .map(|comments| review_comments(&id, comments))
                .unwrap_or_default();
            Some(ConversationItem::Entry(ConversationEntry {
                author: author(node.author),
                created_at,
                review_state: node.state,
                truncated,
                children,
                ..entry(EntryKind::Review, id, node.body_html)
            }))
        }
        _ => None,
    }
}

fn timeline_items(subject: TimelineSubject, timeline: Timeline) -> Vec<ConversationItem> {
    timeline
        .nodes
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|node| timeline_item(subject, node))
        .collect()
}

/// GitHub records a merge as a merged event and a closed event with the same timestamp, and shows
/// only the merge.
fn drop_closed_events_at_merge(items: &mut Vec<ConversationItem>) {
    let merged_at: Vec<String> = items
        .iter()
        .filter_map(|item| match item {
            ConversationItem::Event(event) if event.event == EventKind::Merged => {
                Some(event.created_at.clone())
            }
            _ => None,
        })
        .collect();
    items.retain(|item| match item {
        ConversationItem::Event(event) if event.event == EventKind::Closed => {
            !merged_at.contains(&event.created_at)
        }
        _ => true,
    });
}

pub fn normalize_issue(meta: &ThreadMeta, issue: RawIssue) -> Conversation {
    let state = if issue.state.eq_ignore_ascii_case("CLOSED") {
        ConversationState::Closed
    } else {
        ConversationState::Open
    };
    let mut items = vec![post(
        "post",
        issue.body_html,
        issue.created_at,
        issue.author,
    )];
    items.extend(timeline_items(TimelineSubject::Issue, issue.timeline_items));
    let close_reason = match state {
        ConversationState::Closed => close_reason(issue.state_reason.as_deref()),
        _ => None,
    };
    Conversation {
        thread_id: meta.thread_id.clone(),
        kind: ConversationKind::Issue,
        title: issue.title,
        number: meta.subject_number.or(issue.number),
        state: Some(state),
        close_reason,
        html_url: html_url(meta, issue.url),
        items,
        branch: None,
        fetched_for_updated_at: meta.fetched_for_updated_at.clone(),
    }
}

/// The head branch is deletable only when the pull request is merged, the branch still exists,
/// no commit landed after the merge (the branch tip equals `headRefOid`), and it is not the head
/// repository's default branch.
fn branch(pull_request: &RawPullRequest) -> Option<ConversationBranch> {
    if !pull_request.merged {
        return None;
    }
    let head_ref = pull_request.head_ref.as_ref()?;
    let tip = head_ref.target.as_ref()?.oid.as_str();
    if pull_request.head_ref_oid.as_deref() != Some(tip) {
        return None;
    }
    let repository = pull_request.head_repository.as_ref()?;
    let default_branch = repository
        .default_branch_ref
        .as_ref()
        .map(|branch| branch.name.as_str());
    if default_branch == Some(head_ref.name.as_str()) {
        return None;
    }
    Some(ConversationBranch {
        name: head_ref.name.clone(),
        ref_id: head_ref.id.clone(),
        repo_name_with_owner: repository.name_with_owner.clone(),
    })
}

pub fn normalize_pull_request(meta: &ThreadMeta, pull_request: RawPullRequest) -> Conversation {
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
    )];
    items.extend(timeline_items(
        TimelineSubject::PullRequest,
        pull_request.timeline_items,
    ));
    drop_closed_events_at_merge(&mut items);
    Conversation {
        thread_id: meta.thread_id.clone(),
        kind: ConversationKind::PullRequest,
        title: pull_request.title,
        number: meta.subject_number.or(pull_request.number),
        state: Some(state),
        close_reason: None,
        html_url: html_url(meta, pull_request.url),
        items,
        branch,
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
                author: author(node.author),
                created_at: node.created_at.unwrap_or_default(),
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
        items,
        branch: None,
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
        items,
        branch: None,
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
        items: vec![post("post", release.body_html, published, release.author)],
        branch: None,
        fetched_for_updated_at: meta.fetched_for_updated_at.clone(),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;
    use crate::dto::CloseReason;

    fn meta() -> ThreadMeta {
        ThreadMeta {
            thread_id: "t1".to_owned(),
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

    fn event_ids(conversation: &Conversation) -> Vec<(EventKind, String)> {
        conversation
            .items
            .iter()
            .filter_map(|item| match item {
                ConversationItem::Event(event) => Some((event.event, event.id.clone())),
                ConversationItem::Entry(_) => None,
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
            "title": "Crash on start", "number": 7, "state": state, "stateReason": state_reason,
            "url": "https://github.com/o/r/issues/7",
            "bodyHTML": "<p>It <b>crashes</b></p><script>x()</script>",
            "createdAt": "2026-11-14T09:00:00Z", "author": author_json("carol"),
            "timelineItems": timeline(nodes),
        }))
        .unwrap()
    }

    fn pull_request(overrides: Value, nodes: Vec<Value>) -> RawPullRequest {
        let mut value = json!({
            "title": "Fix it", "number": 7, "state": "MERGED", "isDraft": false, "merged": true,
            "url": "https://github.com/o/r/pull/7", "bodyHTML": "<p>Fixes it</p>",
            "createdAt": "2026-11-14T09:00:00Z", "author": author_json("carol"),
            "headRefName": "fix-it", "headRefOid": "abc123",
            "headRef": {"id": "REF_1", "name": "fix-it", "target": {"oid": "abc123"}},
            "headRepository": {"nameWithOwner": "o/r", "defaultBranchRef": {"name": "main"}},
            "timelineItems": timeline(nodes),
        });
        for (key, replacement) in overrides.as_object().unwrap() {
            value[key] = replacement.clone();
        }
        serde_json::from_value(value).unwrap()
    }

    fn entry_of(item: &ConversationItem) -> &ConversationEntry {
        match item {
            ConversationItem::Entry(entry) => entry,
            ConversationItem::Event(_) => panic!("expected an entry"),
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
        assert_eq!(post.body_html, "<p>It <b>crashes</b></p>");
        assert_eq!(post.author.as_ref().unwrap().login, "carol");
        let comment = entry_of(&conversation.items[1]);
        assert_eq!(comment.kind, EntryKind::Comment);
        assert_eq!(comment.id, "IC_1");
        let events: Vec<EventKind> = conversation.items[2..]
            .iter()
            .map(|item| match item {
                ConversationItem::Event(event) => event.event,
                ConversationItem::Entry(_) => panic!("expected an event"),
            })
            .collect();
        assert_eq!(events, [EventKind::Closed, EventKind::Reopened]);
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
        let body = &entry_of(&conversation.items[1]).body_html;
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
        match &conversation.items[2] {
            ConversationItem::Event(event) => assert_eq!(event.event, EventKind::Merged),
            ConversationItem::Entry(_) => panic!("expected an event"),
        }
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
    fn should_set_the_branch_only_for_a_merged_pull_request_with_a_live_branch() {
        let live = normalize_pull_request(&meta(), pull_request(json!({}), vec![]));
        assert_eq!(
            live.branch,
            Some(ConversationBranch {
                name: "fix-it".to_owned(),
                ref_id: "REF_1".to_owned(),
                repo_name_with_owner: "o/r".to_owned(),
            })
        );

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
            ("not merged", json!({"state": "OPEN", "merged": false})),
            ("no head repository", json!({"headRepository": null})),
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
        match &conversation.items[1] {
            ConversationItem::Event(event) => event.close_reason,
            ConversationItem::Entry(_) => panic!("expected an event"),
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
    fn should_give_other_issue_events_no_close_reason() {
        let nodes = vec![json!({
            "__typename": "ReopenedEvent", "id": "RE_1", "createdAt": "2026-11-15T12:00:00Z",
            "actor": {"login": "bob"}, "stateReason": "COMPLETED",
        })];
        let conversation = normalize_issue(&meta(), issue("OPEN", nodes));
        assert_eq!(close_reason_of(&conversation), None);
    }

    #[test]
    fn should_drop_the_closed_event_that_a_merge_records_at_the_same_time() {
        let nodes = vec![
            merged_node("ME_1", "2026-11-15T12:00:00Z"),
            closed_node("CE_1", "2026-11-15T12:00:00Z", Some("COMPLETED")),
        ];
        let conversation = normalize_pull_request(&meta(), pull_request(json!({}), nodes));
        assert_eq!(
            event_ids(&conversation),
            [(EventKind::Merged, "ME_1".to_owned())]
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
                (EventKind::Closed, "CE_1".to_owned()),
                (EventKind::Reopened, "RE_1".to_owned()),
                (EventKind::Merged, "ME_1".to_owned()),
            ]
        );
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

    fn subject_of(conversation: &Conversation) -> (EventKind, Option<String>) {
        match &conversation.items[1] {
            ConversationItem::Event(event) => (event.event, event.subject.clone()),
            ConversationItem::Entry(_) => panic!("expected an event"),
        }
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
                subject_of(&conversation),
                (EventKind::ReviewRequested, Some(expected.to_owned()))
            );
        }
    }

    #[test]
    fn should_normalize_a_review_request_with_a_null_reviewer() {
        let node = subject_event("ReviewRequestedEvent", "requestedReviewer", Value::Null);
        let conversation = normalize_pull_request(&meta(), pull_request(json!({}), vec![node]));
        assert_eq!(
            subject_of(&conversation),
            (EventKind::ReviewRequested, None)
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
                    subject_of(&conversation),
                    (EventKind::Assigned, Some("alice".to_owned()))
                );
            }
        }
    }

    #[test]
    fn should_normalize_an_assignment_with_a_null_assignee() {
        let node = subject_event("AssignedEvent", "assignee", Value::Null);
        let conversation = normalize_issue(&meta(), issue("OPEN", vec![node]));
        assert_eq!(subject_of(&conversation), (EventKind::Assigned, None));
    }

    #[test]
    fn should_give_state_events_no_subject() {
        let conversation = normalize_issue(
            &meta(),
            issue("OPEN", vec![event_node("ClosedEvent", "CE_1")]),
        );
        assert_eq!(subject_of(&conversation), (EventKind::Closed, None));
    }

    fn discussion(closed: bool, comments: Vec<Value>) -> RawDiscussion {
        serde_json::from_value(json!({
            "title": "Roadmap", "number": 3, "url": "https://github.com/o/r/discussions/3",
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
        assert_eq!(post.body_html, "<p>plan</p>");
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
        assert_eq!(post.body_html, "<p>details</p>");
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
        assert_eq!(post.body_html, "<p>notes</p>");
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
}
