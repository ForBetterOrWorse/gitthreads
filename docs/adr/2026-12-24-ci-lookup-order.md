---
date: 2026-12-24
status: accepted
amends:
  - 2026-12-24-ci-pull-request-lookup.md
  - 2026-12-21-check-status-every-poll.md
---

# ADR: Cheap question first for CI notifications

## Context

A pull request's CI notifications show on its row, so the app looks up the pull request of every CI notification. GitHub opens one thread per run, so there are many, and each lookup spends the user's rate limits.

The runs of a branch cost one REST request per branch. GraphQL answers which pull requests use many branches in one request, and many branches have none.

A CI notification does not change when its pull request is merged or closed, or when a check finishes. GitHub does not move a pull request's notification when the user merges it (`docs/api-notes.md`). The app already sends two requests that see these changes: the check status request, and the PR checks request that runs on every open of a pull request.

## Decision

1. **A lookup asks in order of cost,** and stops at the first step that settles the answer:
   1. One GraphQL request asks which pull requests use the waiting branches.
   2. A branch with none is done, with no runs request.
   3. The app reads the branch's runs, one REST request per branch, to find the run's commit. Only the runs say whether a pull request started one, which a fork's pull request needs.
   4. A pull request of the branch that a stored notification already names for the same commit is reused.
   5. With no pull request left after the fork rule, the lookup stops.
   6. With exactly one whose head is the commit, the app uses it.
   7. Otherwise the app asks GitHub about the commit.
2. **A saved conversation follows the pull request's own update time.** The PR checks answer carries that time. When it is newer than the saved copy's, the app loads the conversation again. Opening a CI row otherwise uses the saved copy, as any thread does.
3. **Check status settles failed runs, and carries a merged or closed state to the row and to Auto-done.** A passing result settles a failure, so it stops counting as unread.

Decisions 1 and 2 here amend decisions 1 and 6 of `2026-12-24-ci-pull-request-lookup.md`. Decision 3 amends decision 4 of `2026-12-21-check-status-every-poll.md`: the status still never marks a thread unread, moves it, or raises an alert, but it can now lower the count. The check status request also runs before the branch check, so a merge it learns of gets its branch answer in the same sync.

## Alternatives considered

- **Keep looking for a pull request opened after its run failed.** It needs its own schedule and extra requests, for a run that already has a row. Rejected.
- **Read branch details in every check status request.** It could double the request's cost near 100 pull requests, for an answer needed once per merge. Rejected.
- **Ask for check status less often.** GitHub sends no signal when a check finishes, so failures would stay counted and row marks would go stale. Rejected.

## Consequences

- A branch that no pull request uses costs no runs request during sync. Opening its notification reads the runs then.
- A run that failed before its pull request was opened keeps its own row.
- The check status now feeds the dock badge, which shows outside the window, while the request still waits for a visible window. A passing result can only quiet a failure. An old result therefore leaves a failure counted too long, and never hides one.
