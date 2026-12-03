---
date: 2026-12-03
status: accepted
---

# ADR: Conversation timeline items

## Context

The conversation pane exists so the user can follow a thread without opening GitHub. Its timeline came from `timelineItems(itemTypes: [...])` in `src-tauri/src/github/queries/PullRequestConversation.graphql` and `IssueConversation.graphql`, which asked for seven item types on pull requests (`ISSUE_COMMENT`, `PULL_REQUEST_REVIEW`, `MERGED_EVENT`, `CLOSED_EVENT`, `REOPENED_EVENT`, `REVIEW_REQUESTED_EVENT`, `ASSIGNED_EVENT`) and four on issues. Every other type never reached the app. A merged pull request whose GitHub page showed commits (one of them a merge commit between two approvals), a force-push, "marked this pull request as ready for review", a linked issue, and approvals "on behalf of" a team showed only the review requests, the approvals without their team, and the merge.

GitHub's schema has 80 `PullRequestTimelineItemsItemType` values and 49 `IssueTimelineItemsItemType` values. They carry different data: a commit has a hash, a headline, and an author who may have no account; a force-push has a branch and two commits; a link event has another issue or pull request.

Constraints:

- The activity check (`IssueActivityFields.graphql`) reads the last 25 timeline items of a changed thread to find attention events. A type added there takes a slot an attention event could use.
- `EventKind` in `src-tauri/src/dto.rs` was a flat enum, with `subject` and `close_reason` fields on `ConversationEvent` that only some kinds used.
- A cached conversation (`conversation.payload_json`) was reused while the thread's `updated_at` matched, so a conversation cached before a new item type existed would keep showing the old timeline. The only guard was a check in `conversation/fetch.rs` that refetched a pull request whose review comments lacked `diffHunk`.

## Decision

1. **The conversation queries list item types explicitly, and the list grows toward what GitHub's page shows.** The pull request query adds `PULL_REQUEST_COMMIT`, `HEAD_REF_FORCE_PUSHED_EVENT`, `READY_FOR_REVIEW_EVENT`, `CONVERT_TO_DRAFT_EVENT`, `CONNECTED_EVENT`, and `DISCONNECTED_EVENT`; the issue query adds the two link events. Reviews read `onBehalfOf(first: 10) { nodes { combinedSlug } }`. Later steps add labels, milestones, title and base-branch changes, unassignments, removed review requests, dismissed reviews, cross-references, head-branch deletion and restore, locks, auto-merge, duplicates, transfers, and pins. Types GitHub's page does not draw (`SUBSCRIBED_EVENT`, `MENTIONED_EVENT`, `UNSUBSCRIBED_EVENT`) are never requested.
2. **The activity check keeps its own list.** None of the added types raises attention, so `IssueActivityFields.graphql` is unchanged.
3. **An event carries its own data.** `EventKind` is a serde enum tagged by `event`, flattened into `ConversationEvent`, with fields per kind (`Closed { close_reason }`, `ReviewRequested { subject }`, `HeadRefForcePushed { ref_name, before_oid, after_oid }`, `Connected { linked: LinkedSubject }`, and so on). ts-rs emits a TypeScript union the UI narrows on `event.event`.
4. **A commit is its own timeline item.** `ConversationItem::Commit(ConversationCommit)` holds the author (account or author-line name), headline, short hash, URL, and commit date. The pane draws one condensed row per commit, in GitHub's order. Each commit keeps its own id, because the "N hidden items" runs, Load more focus, and the "New since you last read" divider all work per item id. GitHub's "added N commits" heading over a run of commits is left for later: it can be drawn at render time over neighboring commit rows without merging their ids.
5. **The timeline keeps the order GitHub returns.** Nothing sorts by date. A commit has only `committedDate`, which can be older than the items before it.
6. **A cached conversation records the normalizer format it was written in.** Migration `0002_conversation_format.sql` adds `conversation.format` (default `0`). `fetch_conversation` reuses a cache only when `format` equals `CONVERSATION_FORMAT` in `conversation/normalize.rs`, which this change sets to `1`. The `diffHunk` check is removed.

## Alternatives considered

- **Remove the `itemTypes` filter.** A node of a type with no fragment still takes one of the 100 slots of a page and comes back as `{ __typename }`, so long pull requests would page more for nothing, and the app would still need a fragment and a renderer per type. It would also pull in the types GitHub's page hides.
- **Add the new types to the activity check too.** Commits alone can fill a 25-item window and push out the comment that should raise attention.
- **Keep a flat `EventKind` and add optional fields to `ConversationEvent`.** Each kind would set a different subset of nullable fields, and nothing would stop a mismatch between the kind and its fields. Every new kind would widen every event.
- **Group consecutive commits into one item in Rust.** It would give the group one id, which breaks attention-item collapsing, focus after Load more, and the divider for a commit inside the group. Grouping at render time has none of these problems and stays open.
- **Bump `CHECK_VERSION` to drop every cached conversation.** It also requeues every thread for a full activity check, a burst of API calls, to fix a cache the next open would refresh anyway.
- **Detect an old payload by its shape**, as the `diffHunk` check did. Each new field needs a new guess, and a payload that lacks an item type looks like a conversation that has none.

## Consequences

- A pull request with many commits costs more pages to load: each page holds 100 items, and each commit is one. Reading `onBehalfOf` on each review also raises the point cost of a page, which `docs/live-checks.md` records.
- After an upgrade, each conversation is fetched again on its first open. Until then, a cached payload from an older format that no longer parses shows nothing offline, and MCP returns no conversation for it.
- A new event kind touches `normalize.rs`, `dto.rs`, the regenerated bindings, `conversation-timeline.tsx`, the mock server's `graphql-shapes.ts`, and `docs/features.md`. A change that would leave older caches incomplete bumps `CONVERSATION_FORMAT`.
- The new shapes come from the public schema. `docs/live-checks.md` ("Pull request timeline items") holds the check against the live API.
