---
date: 2026-12-12
status: accepted
amends:
  - 2026-11-28-action-queue.md
---

# ADR: Queued changes retry instead of being refused

## Context

The action queue (`2026-11-28-action-queue.md`, decision 6) deleted a row on any `4xx` or `5xx`, reverted the overlay, and showed a "Try again later" banner per thread. That treated server trouble as final, while the sync retries the same trouble by itself. Auto-done, which the app starts, reused the path and showed the user a failure for something they never pressed.

GitHub's REST docs (notifications, read 2026-12-11) list only `204` for "Mark a thread as done". "Mark a thread as read" and both subscription endpoints list `403` without saying when. So apart from a thread that no longer exists, no refusal tells the app that a retry can't work.

## Decision

1. **Not found drops the row quietly.** GitHub no longer has the thread, so there is nothing to tell the user.
2. **Every other failure keeps the row and retries.** Server errors, `403`, other HTTP errors, and a response the app can't read keep the wanted state on screen. The row is held and sent again after the next good sync, so retries follow the sync's backoff. There is no separate timer and no retry limit.
3. **A failure counts only on a good sync.** While the sync fails, the sync's own banner states the cause, and the queue does not resend.
4. **One notice after three failed sends** (the first send and two resends), with the time of the next sync. It names the user's action kinds, or auto-done, or both together.
5. **Auto-done's Done is recorded as auto-done's.** A user action on the row makes it the user's. A failing auto-done Done lists its thread again, so the user still sees it, and the thread stays out of alerts.

## Alternatives considered

| Option                                                | Outcome  | Reason                                                                                                                                                         |
| ----------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Keep refusing `403` and other `4xx`, retry only `5xx` | Rejected | GitHub documents no `4xx` for these endpoints that means "never". A refusal would revert the user's change on an error a later retry may get through.          |
| Retry on a timer of the queue's own                   | Rejected | A second schedule would send while the sync is failing and could add load during GitHub trouble. Following the sync keeps one backoff for all GitHub requests. |
| Stop after a number of retries                        | Rejected | Nothing would replace the change, so the user would have to redo it. The notice tells the user it is still pending.                                            |

## Consequences

- A change GitHub never accepts stays queued and on screen, with the notice showing, until it goes through or the user changes it.
- Sign-out with only held rows left stops waiting at once and offers to sign out anyway.
- `action_queue` gains `failures`, `held`, and `by_auto_done`.
