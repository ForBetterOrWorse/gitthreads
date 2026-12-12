---
date: 2026-11-28
status: accepted
amended-by:
  - 2026-12-04-done-from-done-listing.md
  - 2026-12-12-queued-change-retries.md
---

# ADR: Action queue

## Context

GitHub's REST notification calls take one thread per request: `PATCH` and `DELETE /notifications/threads/{id}`, and `PUT /notifications/threads/{id}/subscription`. `PUT /notifications` and `PUT /repos/{owner}/{repo}/notifications` mark everything, or a whole repository, read up to a time, which would touch threads the user did not select. The public GraphQL schema has no mark-read or mark-done mutation (docs.github.com, read 2026-11-27). A selection of 40 threads is 40 requests.

GitHub's best-practices page asks for serial mutating requests, at least 1 s apart, and suggests a queue (read 2026-11-27).

The old action code spaced its requests 1 s apart only inside one call. Separate calls ran at the same time, so opening five unread threads quickly sent five `PATCH` requests together. A guard set in memory (`AppState.pending_done`) kept a poll from bringing back a thread whose `DELETE` was in flight. It did not cover read or subscription changes, and it was lost on quit.

## Decision

A triage action records what the user wants, and one worker sends the difference later.

1. **Desired state per thread.** Table `action_queue` holds one row per thread: `want_read`, `want_done`, `want_ignored`, and the state GitHub had when the row began (`base_unread`, `base_ignored`). A later action on the same thread changes only its own field and keeps the base. The row lives in SQLite, so a relaunch sends what an earlier session left.
2. **Send the difference.** `requests_for` compares wanted with base. Read then unread sends nothing, because unread never goes to GitHub. Read then done sends one `DELETE`. Unsubscribe then Subscribe sends nothing.
3. **Overlay on read.** `threads::list_for_ui` and `unread_item_count` join the queue and show the wanted state without writing the thread row. The screen, the badge, and the Mark as read counts change at once.
4. **Local write after success.** The worker runs the local write (`mark_read_local`, `mark_done_local`, `set_unsubscribed`) only after GitHub accepts the request, then rebases or deletes the row.
5. **One serial worker, about 1 s debounce.** Each change sets the row's `due_at` to now plus 1 s, so an accidental toggle can cancel it. The worker sends one request at a time, at least 1 s after the previous one, oldest `due_at` first and thread id second, so a bulk action sends in thread-id order.
6. **A refusal deletes the row.** Deleting it reverts the overlay. The worker emits `actions-failed` with the reverted rows, and the UI shows its failure banner.
7. **Rate limit, offline, and a rejected sign-in pause the worker.** Every row stays. A rate limit holds until GitHub's resume time. Offline and sign-in pauses end on the poller's next successful sync or a new action. None of them fails an action.
8. **Sync leaves queued Done threads alone.** The poller skips the ids queued as done, and the ids whose `DELETE` succeeded in the last 30 s, each time it applies a page or finishes a reconcile.
9. **Sign-out sends first.** Sign out with queued rows opens a dialog that sends them and signs out when the queue is empty. Sign out and erase all data sends nothing.

## Alternatives considered

| Option                                                         | Outcome  | Reason                                                                                                                                                                                                                  |
| -------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Keep per-action spacing, with a pending set for Done only      | Rejected | Spacing inside one call does nothing for separate calls, and GitHub's limit covers all of them. The in-memory set protected only Done, and it did not survive a quit.                                                   |
| Write the local row when the action is queued                  | Rejected | `mark_done_local` deletes an unbookmarked thread row and its conversation. After a refusal the app could not bring the row back. The overlay leaves the row untouched, so deleting the queue entry is the whole revert. |
| Wait before marking a thread read when it opens, with no queue | Rejected | There is no batch call, so the wait sends the same number of requests. It saves no calls, and it delays the read state for every open. It also leaves Done and subscription changes without a queue.                    |

## Consequences

- **The screen changes at once, GitHub about 1 s later.** A toggle inside that window sends nothing. A refusal can arrive seconds later, and the row then returns with a failure banner.
- **A bulk action takes time.** Forty requests take at least 40 s. The user can keep working, because the overlay already shows the result.
- **Quitting can leave rows queued.** The next launch sends them. Sign out is the one exit that drops them, and the dialog exists to send them first.
- **Sign out takes a dialog when rows are queued.** It waits up to 10 s. Offline or paused, it offers Try again and Sign out anyway at once. Sign out anyway drops the rest, and GitHub never gets those changes.
- **Sync and the queue share one guard.** The poller reads the queued Done ids under the database lock, so a Done queued between a poll's fetch and its write cannot slip past.
- **Queued rows are not user data.** Backup export leaves `action_queue` out, and erase deletes it with the database.
