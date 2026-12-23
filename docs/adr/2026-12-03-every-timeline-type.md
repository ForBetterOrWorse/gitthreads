---
date: 2026-12-03
status: accepted
amends:
  - 2026-12-03-conversation-timeline-items.md
amended-by:
  - 2026-12-24-review-thread-replies.md
---

# ADR: Every timeline type

## Context

`2026-12-03-conversation-timeline-items.md` lists the item types the conversation queries request through stage 3, and sets the scope as "grows toward what GitHub's page shows". That is open-ended. A pane that leaves items out looks complete when it is not, and the reader is misled about what happened on the thread.

An audit of the public schema and of GitHub's page on 2026-12-03 gave the full picture:

- `PullRequestTimelineItemsItemType` has 82 values. `IssueTimelineItemsItemType` has 51, and all 51 are also in the pull request enum. (The earlier ADR states 80 and 49. The numbers here are the ones the audit counted.)
- The `PullRequestTimelineItems` union has 80 members and `IssueTimelineItems` has 51. Two enum values, `ARCHIVED_EVENT` and `UNARCHIVED_EVENT`, have no union member.
- After stages 1 and 2, the queries request 22 types for pull requests and 12 for issues. 48 types GitHub's page may draw are still missing, and 12 are deliberately left out.
- Rows already shown omit details GitHub's row shows: the closer and the duplicate target on a closed row, the commit and branch on a merged row, and the review state a dismissed review had.
- GitHub changes the timeline enums and unions without a version number. The explicit `itemTypes` list never requests a type GitHub adds later, and a new member of a union the parser reads (`ReferencedSubject`, `IssueOrPullRequest`, `Closer`) drops its row because the query has no fragment for it. In 2026 the enums and unions changed six times.

## Decision

1. **Every timeline item type GitHub's page draws gets a row, and each row carries the details GitHub's row shows.** The scope is "everything GitHub draws", not "more over time". The queries keep the explicit `itemTypes` list, and it grows to cover that scope.
2. **Stage 3 adds these types.**
   - References: `CROSS_REFERENCED_EVENT`, `REFERENCED_EVENT`.
   - Branch deletion and restore: `HEAD_REF_DELETED_EVENT`, `HEAD_REF_RESTORED_EVENT`.
   - Locks: `LOCKED_EVENT`, `UNLOCKED_EVENT`.
   - Auto-merge: `AUTO_MERGE_ENABLED_EVENT`, `AUTO_MERGE_DISABLED_EVENT`, `AUTO_SQUASH_ENABLED_EVENT`, `AUTO_REBASE_ENABLED_EVENT`.
   - Transfers and pins: `TRANSFERRED_EVENT`, `PINNED_EVENT`, `UNPINNED_EVENT`.
   - Duplicates: `MARKED_AS_DUPLICATE_EVENT`, `UNMARKED_AS_DUPLICATE_EVENT`.
3. **Stage 4 adds these types.**
   - Projects v2: `ADDED_TO_PROJECT_V2_EVENT`, `REMOVED_FROM_PROJECT_V2_EVENT`, `PROJECT_V2_ITEM_STATUS_CHANGED_EVENT`, `CONVERTED_FROM_DRAFT_EVENT`.
   - Issue structure: `PARENT_ISSUE_ADDED_EVENT`, `PARENT_ISSUE_REMOVED_EVENT`, `SUB_ISSUE_ADDED_EVENT`, `SUB_ISSUE_REMOVED_EVENT`, `ISSUE_TYPE_ADDED_EVENT`, `ISSUE_TYPE_CHANGED_EVENT`, `ISSUE_TYPE_REMOVED_EVENT`, `ISSUE_FIELD_ADDED_EVENT`, `ISSUE_FIELD_CHANGED_EVENT`, `ISSUE_FIELD_REMOVED_EVENT`.
   - Merge queue, stack, and base branch: `ADDED_TO_MERGE_QUEUE_EVENT`, `REMOVED_FROM_MERGE_QUEUE_EVENT`, `ADDED_TO_STACK_EVENT`, `REMOVED_FROM_STACK_EVENT`, `BASE_REF_DELETED_EVENT`, `BASE_REF_FORCE_PUSHED_EVENT`, `AUTOMATIC_BASE_CHANGE_SUCCEEDED_EVENT`, `AUTOMATIC_BASE_CHANGE_FAILED_EVENT`.
   - Blocking and housekeeping: `BLOCKED_BY_ADDED_EVENT`, `BLOCKED_BY_REMOVED_EVENT`, `BLOCKING_ADDED_EVENT`, `BLOCKING_REMOVED_EVENT`, `CONVERTED_TO_DISCUSSION_EVENT`, `COMMENT_DELETED_EVENT`, `USER_BLOCKED_EVENT`.
   - Deployments and pinned comments: `DEPLOYED_EVENT`, `DEPLOYMENT_ENVIRONMENT_CHANGED_EVENT`, `ISSUE_COMMENT_PINNED_EVENT`, `ISSUE_COMMENT_UNPINNED_EVENT`.
4. **Rows already shown gain the details GitHub's row shows.**
   - A closed row names the closer (a commit or a pull request) and, for a duplicate, the issue it duplicates.
   - A merged row names the merge commit and the branch merged into.
   - A dismissed review keeps the state it had ("previously requested changes").
   - The resolved state of review threads is added only if reading it adds no real query cost. The change is measured first (nodes added to the query, and the change in query size). If the cost is real, the resolved state stays a known gap.
5. **These types are excluded, each for a stated reason.**
   - `SUBSCRIBED_EVENT`, `MENTIONED_EVENT`, `UNSUBSCRIBED_EVENT`: GitHub's page does not draw them. They were absent from the page data of about 170 old public issue threads. A "mentioned this" row on GitHub is a cross-reference.
   - `ARCHIVED_EVENT`, `UNARCHIVED_EVENT`: the enum has the values, but neither union has an object type for them, so there are no fields to read. Each audit re-checks this. If an `ArchivedEvent` type appears, it joins stage 4.
   - `PULL_REQUEST_REVIEW_THREAD`: a thread already shows inside its review row. On about 60 thread rows across 10 public pull requests, every thread sat inside a review row, and GitHub draws no row of its own. The resolved marker is a detail of the review row (decision 4).
   - `PULL_REQUEST_COMMIT_COMMENT_THREAD`: GitHub no longer draws commit comments in the pull request timeline, and its API stopped returning them (GitHub changelog, 2022-08-03).
   - `PULL_REQUEST_REVISION_MARKER`: GitHub draws "new changes since you last viewed" only for a signed-in viewer after their own review, and signed-out pages draw none. The commits it points at are already rows, and the "New since you last read" divider covers the rest. This was not observed signed in.
   - `ADDED_TO_PROJECT_EVENT`, `REMOVED_FROM_PROJECT_EVENT`, `MOVED_COLUMNS_IN_PROJECT_EVENT`, `CONVERTED_NOTE_TO_ISSUE_EVENT`: classic project events. GitHub retired classic projects, the schema marks their `project`, `projectCard`, and `databaseId` fields deprecated, and no public thread in the audit showed one. The audit could not confirm that GitHub's page draws them.
6. **An event whose other side is hidden or deleted gets no row.** A cross-reference from a private repository the token cannot read, or from a deleted issue, comes back with a `null` side. The row is dropped, with no placeholder. This matches the owner's experience that GitHub's page hides these references from a viewer without access. The audit could not check it, because a hidden reference looks the same signed out as one that never existed, and GitHub's documentation on autolinked references and linking pull requests says nothing about it. If GitHub draws a generic row for some type (for example, "added this to a project" for a private project), that type matches GitHub's wording instead of being dropped.
7. **A monthly workflow watches GitHub's GraphQL changelog.** It reads the changelog entries dated after the last one a maintainer handled and fails when one changes a timeline enum or union the app depends on (the two item type enums, the two timeline unions, `ReferencedSubject`, `IssueOrPullRequest`, `Closer`), or announces the removal of a field the queries read. A failed run tells a maintainer to run the audit for the named type and either add the type or record an exclusion. The changelog's enum entries are malformed: the `<code>` tags wrap the words "was added to enum" and the enum name sits outside them. Matching therefore cannot be limited to `<code>` content.
8. **Minimized comments and reviews collapse as on GitHub.** GitHub's `isMinimized` and `minimizedReason` fields decide when a comment, review, or review comment collapses and what line replaces its body. The reason is kept as GitHub's string, so a value GitHub adds later still shows.
9. **A project event is one line of text.** It shows the project's title from the event ("added this to Roadmap"). The app does not fetch projects or show them anywhere else.

## Alternatives considered

- **Leave the explicit `itemTypes` list and request every type with no filter.** GitHub would then return types the app has no fragment for as `{ __typename }`, and each one takes a slot of a 100-item page. The app would still need a fragment and a renderer per type. It would also pull in the types GitHub's page hides. The list stays, and the changelog watch covers the types it cannot see.
- **A placeholder row for a hidden or deleted reference.** It would show that something happened, but GitHub's page shows nothing, and a row that says "a reference you cannot see" gives the reader nothing to act on.
- **A row for each review thread.** Threads already show inside their review rows, and GitHub draws no separate row. A second row would repeat the same comments.
- **Include the classic project events.** They cost four more types, fragments, and renderers for events GitHub no longer produces, and the audit found no public example of one. If GitHub's page draws them for old threads, a later ADR can add them.
- **Fetch the project for a project event.** It adds a query and a place to show projects, for a row that reads fine with the title the event already carries.
- **Check the whole schema each month instead of the changelog.** A full diff of the schema is larger and noisier. The changelog lists only what changed, with dates.
- **Keep the open-ended scope and add types as users ask.** Each missing type is a gap the user cannot see, so waiting for a report leaves the pane misleading until someone notices.

## Consequences

- Timelines get longer, so a conversation loads more pages. Each page holds 100 items, and each item counts. The stage 3 and stage 4 queries each raise the point cost of a page, and each stage re-checks the query's node count.
- Each stage bumps `CONVERSATION_FORMAT`, so every cached conversation refetches on its next open. The activity check (`IssueActivityFields.graphql`) is unchanged, as decided in the earlier ADR.
- The changelog check needs upkeep. A maintainer must handle each hit and move its recorded date forward, or the monthly run keeps failing. GitHub's GraphQL API has no version, so the date of the newest changelog entry handled is the app's only marker.
- A union member GitHub adds can arrive weeks after its enum value. The check flags the enum change first, but the row cannot appear until the union has the member.
- Some details GitHub's page shows are not in the schema and cannot be added: "as code owners" and "due to automatic review settings" on review requests, and the check summary on the merged row.
- A project row names a project the user cannot open from the app. Hidden references drop silently, so a thread can show fewer events than a reader with more access sees on GitHub.

## Revisit when

- GitHub adds an `ArchivedEvent` or `UnarchivedEvent` object type to the unions.
- A public thread shows GitHub drawing a classic project event, or a row for a hidden reference.
- Reading the resolved state of review threads turns out to cost little, after it was left out.
