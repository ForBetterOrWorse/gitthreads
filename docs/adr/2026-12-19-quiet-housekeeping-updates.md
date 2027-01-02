---
date: 2026-12-19
status: accepted
amends: [2026-12-04-done-from-done-listing.md]
amended-by: [2026-12-23-recheck-keeps-history.md, 2027-01-02-backup-version-support.md]
---

# ADR: Keep housekeeping updates quiet

## Context

GitHub moves a thread's `updated_at` and marks it unread for every event that notifies the user, and many of those events ask nothing of them: a label change, a project or milestone change, a title or body edit, a cross-reference, a draft or ready-for-review change, a review request or assignment aimed at someone else. In the app each one marked the thread unread, moved it to the top, brought a Done thread back, raised an alert, and counted in the badge.

The app learns what an update was only from the activity check (`2026-11-24-batched-activity-check.md`), which runs after the poll that listed the thread. Judging an update needs the check's result, so the poll alone can't tell housekeeping from a real update.

## Decision

1. **A real update is a closed list.** A comment, a review, a push, a merge, close, or reopen, and a review request or assignment that names the user. Everything else is housekeeping and never marks a thread unread, moves it up, brings it back from Done, alerts, or counts in the badge.
2. **A thread has its own activity time.** `thread.activity_at` is GitHub's `updated_at` of the last notification in which the check found a real update. Lists sort by it and rows show it. `updated_at` stays GitHub's value, because the conversation cache and the check queue key on it.
3. **Unread is derived.** A thread is unread when `local_unread` is set, or when GitHub reports it unread and the user never read it or `activity_at` is after the anchor (`COALESCE(unread_since, last_read_at)`). GitHub's `unread` is stored as sent. One SQL fragment drives the list, the badge count, alert rows, and the unread flag of approval and security alert items.
4. **A thread waits for its check.** An issue, pull request, or discussion whose `activity_at` is empty is left out of lists, counts, alerts, and MCP until its check runs. Other subjects (CI, releases, commits, security alerts, invitations) can't be checked and get `activity_at = updated_at` at poll time. A row inserted as Done gets it at insert. A thread therefore never shows unread and then flips back to read.
5. **Only new update events count.** The check moves `activity_at` only for an update event the store didn't already hold, so a recheck after a label change doesn't move the thread.
6. **Fail open.** When the check can't tell whether there was a real update, it counts as one. That covers a timeline window that starts after the anchor, a thread-scoped error, the third failure on one thread, and a skipped thread. Showing a thread that only had a label change costs less than hiding a real update.
7. **Pushes come from the head commit.** The check compares the pull request's `headRefOid` with the stored `head_oid`. A change by someone other than the user is a `pushed` update stamped with the head commit's `committedDate`, or with `updated_at` when that date is before the anchor. Timeline commit items stay out of the check's query, because they would fill its 25-item window and hide the comments that Auto-done's "opened, no reply" rules read. Push times are approximate.
8. **GitHub keeps its own unread state.** A thread with only housekeeping shows as read in the app, and the app doesn't mark it read on GitHub. GitHub's web inbox shows it unread until the user opens it in the app after a real update.
9. **Done relisting amends rule 3 of `2026-12-04-done-from-done-listing.md`.** A Done issue, pull request, or discussion with a newer `updated_at` waits for its check (`revive_pending`) and comes back only on a real update. A Done thread the check can't read comes back, by rule 6. A Done thread of another subject comes back at once, as before. A Done thread that gets only housekeeping returns to GitHub's web inbox but stays Done in the app.
10. **Team review requests never raise unread.** A "Requested your team's review" item keeps its list and its read state inside that list, but doesn't mark the thread unread, count in the badge or in Need attention's count, or alert. Its alert setting is removed, and a backup holding that setting's key fails validation.

## Alternatives considered

| Option                                                        | Status           | Reason                                                                                                                                                                               |
| ------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Show a thread at once and correct it after the check          | Rejected         | A thread would show unread, alert, and count in the badge, then flip to read a few seconds later.                                                                                    |
| Overwrite `updated_at` with the last real update's time       | Rejected         | The conversation cache and the check queue compare `updated_at` with GitHub's, so a thread would refetch and recheck on every poll.                                                  |
| Read pushes from timeline commit items                        | Rejected         | Commits fill the 25-item window, so a busy pull request would push the comments and review events out of it and block Auto-done's "opened, no reply" rules.                          |
| Queue a read on GitHub when the check finds only housekeeping | Rejected for now | It would keep GitHub's web inbox in step, as Auto-done queues Done. It writes to GitHub on a judgment the app made alone, so it waits until the rule has proven itself in daily use. |

## Consequences

- A new thread shows a few seconds after the poll that found it, once its check has run. When a run stops early (point budget, deadline), or GitHub is offline or rate limited, held threads wait for the next run, which can be until the rate limit resets.
- After a `CHECK_VERSION` reset the inbox starts empty and fills as checks run, and the first check counts every event after the anchor as new.
- The web inbox and the app can disagree: GitHub shows a thread unread that the app shows read. The user can clear it on github.com or by opening the thread in the app after a real update.
- Every reader of `thread` for the unread state must use the shared fragment and treat an empty `activity_at` as hidden.
- The window's "new notifications" list holds the threads that became visible in a tick, including a thread whose check just ran and a Done thread the check revived.

## Revisit when

- The app queues a read on GitHub for housekeeping-only threads.
- GitHub's notification `reason` or timeline starts to tell housekeeping from a real update, so the check isn't needed to judge it.
