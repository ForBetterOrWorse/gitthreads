---
date: 2026-12-25
status: accepted
amends: [2026-11-24-batched-activity-check.md]
---

# ADR: Run Auto-done rules on read threads

## Context

A thread the user read after its last update gets a state check, which reads no events (`2026-11-24-batched-activity-check.md`). Auto-done ran only after a full check. So a closed issue the user read on github.com before the app's check stayed in the inbox though it matched a rule. Read status is not part of any rule.

A state check doesn't read mentions, review requests, assignments, or replies, and the store never held the ones the user read on GitHub first. For an open thread, one of those may still wait for the user, and no new notification will say so. A merged or closed thread is finished, and a mention the user has not seen makes the thread unread, which gets a full check that stores it.

GitHub's rate limit constrains the fix. By its formula, a full check costs up to 5 points per 10 threads, and a state check 1 or 2 per 100. A recheck of the whole inbox is mostly read threads.

## Decision

1. **A state check settles a merged or closed thread.** After it stores the thread's state, `auto_done::apply_after_state_check` lets the rules decide from what is stored.
2. **An open thread that a rule may cover gets a full check in the same run,** and the rules decide after it. A rule may cover it when it matches, the thread had activity since the rule was turned on, and nothing stored holds it back. An unknown opening counts as recent, because only a full check reads it. The thread stays queued until then, so a run that ends early tries it again on the next tick.
3. **That full check reads back past the anchor,** up to the usual page limit, and holds the open thread back for what it asks of the user, read or not. Only what the user cleared is left out. The events from before the anchor are not stored, so Need attention doesn't list them.
4. **On a merged or closed thread, a mention counts only while Need attention lists it.** The user can see why the thread stays, and clears the mention to let it go. The branch check, check status, CI lookups, and Delete branch act only on merged and closed threads and decide from the same stored mentions, so every path gives one answer.

## Alternatives considered

| Option                                                               | Outcome  | Reason                                                                                                                                                                                        |
| -------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A full check for every read thread                                   | Rejected | A recheck of 200 read threads would cost up to 100 points, mostly for threads no rule covers                                                                                                  |
| Rules on the state check alone, for every thread                     | Rejected | An open thread could be hidden while a request the user read still waits for them                                                                                                             |
| Rules on read threads only when merged or closed                     | Rejected | Rules for open threads would depend on read status, which is not part of any rule                                                                                                             |
| Hold back merged and closed threads for a mention read on GitHub too | Rejected | Each place that learns of a merge would need its own full check, for a mention the user has already read on finished work. The thread would stay with nothing in Need attention to explain it |

## Consequences

- The cost follows how many open read threads a rule may cover, not the size of the inbox. With no rule On, nothing changes.
- An open possible match gets two checks, and a busy one also reads earlier pages.
- An open thread kept only for a request the user read on GitHub has no item to clear, so it stays until the user marks it Done.
- A user who reads a mention on GitHub and means to reply later gets no reminder once the thread is merged or closed and a rule marks it Done.
- A new mention on a Done thread still brings it back, because GitHub updates the notification and the thread gets a full check.
