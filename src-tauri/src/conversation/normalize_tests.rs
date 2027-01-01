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
    let state = |overrides| normalize_pull_request(&meta(), pull_request(overrides, vec![])).state;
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
        ("ArchivedEvent", json!({}), EventKind::Archived),
        ("UnarchivedEvent", json!({}), EventKind::Unarchived),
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
            let conversation = normalize_pull_request(&meta(), pull_request(json!({}), vec![node]));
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
        let conversation = normalize_pull_request(&meta(), pull_request(json!({}), vec![labeled]));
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
    let mut conversation = normalize_pull_request(&meta(), pull_request(json!({}), vec![review]));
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
    let conversation = normalize_release(&meta(), release(json!({"published_at": null})), "title");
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
        let conversation = normalize_pull_request(&meta(), pull_request(json!({}), vec![review]));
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
