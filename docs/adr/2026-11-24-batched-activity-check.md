---
date: 2026-11-24
status: accepted
amended-by: [2026-12-07-split-failed-batches.md, 2026-12-07-narrow-requeues.md, 2026-12-13-read-back-to-anchor.md]
---

# ADR: Batched activity check

## Context

Need attention lists events aimed at the user: mentions, team mentions, review requests, assignments, approval requests, and security alerts. A notification says only that a thread changed. It does not say which event changed it, so GitThreads reads each updated thread's conversation to find its events and their categories.

The check runs on every updated issue, pull request, and discussion. The earlier latest-comment check ran only on mention reasons, so GraphQL requests rise by about the inverse of the mention share. A full check reads the last 25 timeline items (10 review comments and 10 discussion comments, with replies). Those windows are not final.

A first sign-in and every team change queue every live checkable thread, so a large inbox produces a backlog. Until a thread is checked, it has no attention events. Most of the backlog is read threads. GitHub sets a thread's `updated_at` for each event that notifies the user, so a thread not updated after its anchor (the time the user last read it) has no event after the anchor, and a timeline read would keep nothing from it. Those threads need only their authorship and state.

GitHub's GraphQL point formula, read on the rate limits page on 2026-11-24, counts one request per connection per parent and divides the total by 100, with a minimum of 1 point per query. By that formula:

- `IssueActivity` for one thread is 1 + 25 = 26 requests, about 1 point.
- `DiscussionActivity` for one thread is 1 + 10 = 11 requests.
- A batch of 10 threads is one query. Its cost rounds up as a whole, so it predicts about 3 points.
- A state check selects no connection, so a `StateBatch` of 100 threads predicts 1 point.

These are predictions. The app does not log `rateLimit.cost` yet, so the measurements are still to run in GitHub's GraphQL Explorer. GitHub's secondary limit is 2,000 points per minute (rate limits page, read 2026-11-25).

## Decision

GitThreads checks thread activity in GraphQL batches, by read state:

1. **Two checks, one query per chunk.** Each thread takes one of two checks:
   - The full check, for a thread whose anchor is `None` (never read) or whose `updated_at` is after its anchor (`ThreadRef::needs_events`). `GitHubClient::activity_batch` sends one aliased `ActivityBatch` query per 10 threads (`QUERY_CHUNK`). Each alias reads one thread with the `IssueActivityFields.graphql` or `DiscussionActivityFields.graphql` fragment.
   - The state check, for every other thread. `GitHubClient::state_batch` sends one aliased `StateBatch` query per 100 threads (`STATE_CHUNK`) with the `IssueStateFields.graphql` or `DiscussionStateFields.graphql` fragment. The fragment reads authorship and state and no timeline.

   Per-alias errors stay scoped to their thread.

2. **Drain by points.** `run_checks` in `sync/activity_check.rs` takes the queue in rounds of 100 threads (`ROUND_LIMIT`), newest first, one request at a time. The run ends at the first of these:
   - the queue is empty
   - the app is stopping
   - the remaining GraphQL budget is below 200 (`MIN_BUDGET`)
   - the run has spent 500 points (`RUN_POINT_CEILING`, a quarter of the secondary limit)
   - the run deadline has passed

   The deadline is the tick's start plus the poll interval. The run does not check it before its first request, so every run makes progress. A 60 s poll interval, counted from each tick's start, drives the ticks. No fixed number of threads limits a tick.

3. **Requeue.** A first sign-in and every team change run `threads::requeue_all`, which clears `checked_for` on every non-Done thread. The drain then works through the backlog in one run, and the next tick continues from the newest unchecked thread when a stop ended it.
4. **Lookups first.** Discussion-number lookups for a round run before the round's first batch. An offline or rate-limited lookup ends the run before any batch is sent.

Predicted cost, unmeasured: a first sign-in with 625 checkable threads, 50 of them unread, is 5 full requests (about 3 points each) and 6 state requests (1 point each), about 21 points, done in seconds. A 10,000-thread inbox with 3,000 unread threads is about 300 full requests (900 points) and 70 state requests, done in two ticks.

## Alternatives considered

| Option                                          | Outcome  | Reason                                                                                                                                                                                                                |
| ----------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One query per thread                            | Rejected | Each query is a separate request with its own rate-limit cost, so a batch of threads costs more round trips for the same data.                                                                                        |
| Latest-comment check on mention reasons only    | Rejected | Review requests, assignments, and approvals need the thread's events, not its last comment. The old check cannot find them.                                                                                           |
| `timelineItems(since:)` to fetch only new items | Rejected | The GraphQL reference does not say whether `since` filters by created or updated time. The check fetches the last N items and compares `createdAt` with the anchor.                                                   |
| A fixed number of threads per tick              | Rejected | The cap made a first sign-in with a 625-thread inbox take about 25 minutes, though GitHub's budget had room, and a full check of a read thread keeps nothing.                                                         |
| Running the checks on their own task            | Rejected | Alerts compare a baseline captured before the tick with the state after it, so checks that finish outside the tick would raise their alerts late or never. The run deadline keeps the checks inside the tick instead. |

## Consequences

- **Gray icon while unchecked.** Until its check runs, a PR or issue has no state, so its row shows the default gray subject icon. A closed PR can look unchanged until its check runs, which the drain makes a matter of seconds after a sign-in or team change (predicted). The team considered a loading indicator in every list, authored threads first in the check queue, and a shorter backlog. On 2026-11-25 the user judged the gray default fine and asked for no change and no indicator, so the default stays.
- **Drain length.** Each run stops at 500 points or at the deadline, and the next tick continues. Conversation loads in the same minute also lower the remaining budget, so a run can stop early. The cost is delay.
- **Alerts wait for the tick's end.** `settle` flushes list updates and raises alerts when the tick ends. The deadline bounds the tick to about the poll interval during any drain.
- **Window limits.** A mention or review request outside the newest 25 timeline items of a full check is missed, and an event older than the window at first check is never stored. Conversations load only the newest items, so an attention event on a later review comment can show as "This activity is no longer available." on the item panel.
- **No latest comment from a state check.** A state check leaves `latest_comment_body` alone, so a thread that only state checks have read has none, and the MCP `get_thread` returns `null` for it.
- **Cost is a prediction.** The 3-point estimate per full batch and the 1-point estimate per state batch rest on GitHub's formula. The real costs are measured before the chunk sizes, the windows, or the point ceiling change.

## Decision log

The decisions this ADR holds, by date. A change to any of them goes in a new ADR.

- 2026-11-24: batched activity check, requeue on first sign-in and team change.
- 2026-11-25: unchecked PR and issue rows keep the gray default icon, no loading indicator.
- 2026-11-25: a state check with no timeline read for threads with no activity after their anchor, a drain of the queue by a point budget with no fixed per-tick limit, and a run deadline at the tick's start plus the poll interval. Running the checks on their own task was rejected.
