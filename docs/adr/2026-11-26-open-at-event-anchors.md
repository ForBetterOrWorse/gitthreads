---
date: 2026-11-26
status: accepted
---

# ADR: Where Open on GitHub lands

## Context

"Open on GitHub" can scroll the github.com page to an event by adding a `#fragment` to the thread's address. Users want each Need attention item to open at its own event, and a thread with new activity to open at its first new event.

What GitHub's GraphQL reference offers, read on 2026-11-26:

- `IssueComment`, `PullRequestReview`, `PullRequestReviewComment`, and `DiscussionComment` have a `url` whose fragment points at the comment or review (`#issuecomment-<id>`, `#pullrequestreview-<id>`, `#discussion_r<id>`, `#discussioncomment-<id>`). The activity check already reads these nodes, so the fragment costs nothing extra.
- `ReviewRequestedEvent` and `AssignedEvent` have only `id` (a node id), `actor`, `createdAt`, and the reviewer or assignee. They have no `url`, `resourcePath`, `databaseId`, or `fullDatabaseId`.

On github.com a review request is anchored as `#event-<number>` (for example `…/pull/822#event-34370542825`). That number is the event's numeric id, which the REST timeline (`GET /repos/{owner}/{repo}/issues/{number}/timeline`) returns along with a `node_id` that matches the GraphQL `id`.

## Decision

- **Thread:** opens at the first new comment, review, review comment, or discussion reply while the "New since you last read" divider shows for it, and at the top otherwise.
- **Mentioned you and Mentioned your team items:** open at the earliest comment in the item, which is the first comment with that mention created after the anchor.
- **Review requests and Assigned items:** open at the top of the page.
- No request is added for anchors. Fragments come only from the `url` fields the activity check already reads.

## Alternatives considered

| Option                                                                                          | Outcome  | Reason                                                                                                                                                       |
| ----------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| REST timeline request for threads with a new review request or assignment, matched by `node_id` | Rejected | One more REST request per such thread, and it is unclear how much landing on the event helps the user. The app keeps API calls to what classification needs. |
| Decode the numeric id from the GraphQL node id                                                  | Rejected | The node id format is undocumented and can change without notice.                                                                                            |
| Open review request and assignment items at the thread's first new event                        | Rejected | That event can be unrelated to the item, which is more confusing than the top of the page.                                                                   |

## Consequences

- A review request or assignment item opens at the top, and the user scrolls to the event.
- The `#event-` anchor format is taken from one observed link and is unused, so it needs no live check.

## Revisit when

GitHub's GraphQL API gives `ReviewRequestedEvent` and `AssignedEvent` a `url`, `databaseId`, or `fullDatabaseId`.
