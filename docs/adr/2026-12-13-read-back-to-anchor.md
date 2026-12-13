---
date: 2026-12-13
status: accepted
amends: [2026-11-24-batched-activity-check.md]
---

# ADR: Read back to the anchor

## Context

A full activity check reads the last 25 timeline items of an issue or pull request, or the last 10 comments of a discussion (`2026-11-24-batched-activity-check.md`). A busy thread can get more new items than that between two reads. The check then misses any mention, team mention, review request, or assignment older than the window, even one after the thread's anchor. Auto-done reads the stored mentions, so it can mark such a thread Done though it mentions the user.

The check already knew when this happened. `window_start` holds the oldest item read when GitHub has older ones, and Open on GitHub skipped the first-new-comment link when that time was after the anchor. Nothing read the missing items.

## Decision

1. **Read earlier pages only when the window starts after the anchor.** The `ActivityBatch` query is unchanged, so a thread with fewer new items than the window costs nothing more. Its page fragments also read `startCursor`. When GitHub has older items and the oldest item read is after the anchor, `GitHubClient::activity_batch` reads the page before the cursor. It repeats until the window reaches the anchor or GitHub has no older items. A never-read thread has no anchor and reads back as far as the page limit allows.
2. **One `ActivityPages` query per round of pages.** Each query holds every thread of the batch that still needs a page, one alias per thread, with the cursor as a variable. Each page reads 50 top-level items with the same fragments as the first read (`IssueTimelinePage`, `PullRequestTimelinePage`, `DiscussionCommentPage`), so the two reads cannot drift apart.
3. **At most 4 earlier pages per thread** (`MAX_EARLIER_PAGES`). With the first window, a check reads back up to 225 timeline items or 210 discussion comments. Past that, `window_start` stays set, as before.
4. **The pages belong to the batch's request.** The drain's stops (budget, point ceiling, deadline) apply between batches, not between pages. An outer error on a page query fails the whole batch, so the drain treats it like a failed `ActivityBatch`: offline and rate limits end the run with the threads unchecked, and server errors split the batch. An error on one thread's page keeps what was read for that thread.
5. **`CHECK_VERSION` goes to 4,** so the next launch rechecks every live thread with the new reads.

## Alternatives considered

| Option                                    | Outcome  | Reason                                                                                                                                                                                                                                                       |
| ----------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A larger first window, such as 100 items  | Rejected | Every full check would pay about four times the points, though most threads have a few new items. A thread busier than the new window would still miss events.                                                                                               |
| No page limit                             | Rejected | A never-read pull request with thousands of items would page its whole history on a first sign-in. Four pages cover the threads a user can follow.                                                                                                           |
| Checking the drain's stops between pages  | Rejected | A stop between pages leaves a thread half read. Storing it would lose the events further back for good, because the thread is then marked checked. Leaving it queued would refetch the first window. The page limit already bounds a batch to five requests. |
| `timelineItems(since:)` to skip old items | Rejected | It does not help a never-read thread, which has no anchor, and the GraphQL reference does not say whether `since` filters by created or updated time.                                                                                                        |

## Consequences

- A thread with more than 25 new items (10 for a discussion) since the anchor gets its mentions, review requests, and assignments, up to the page limit.
- A batch with such threads sends up to four more requests. Each costs about 6 points for 10 pull requests by GitHub's formula, unmeasured. The run's point ceiling can overshoot by that much, because the drain checks it between batches.
- Review comments and discussion replies still read only their last 10, and nothing pages them.
- The conversation loads every page, so the item panel shows an event found on an earlier page.
