---
date: 2026-12-21
status: accepted
amended-by: [2026-12-23-draft-flag-every-poll.md, 2026-12-24-draft-flag-with-checks.md, 2026-12-24-ci-lookup-order.md]
---

# ADR: Fetch check status on every poll

## Context

A list row shows whether a pull request's checks pass, fail, or still run, so the user can pick the pull request that needs them without opening each one.

A check that finishes does not move the pull request's `updated_at`. GitHub's notification listing therefore stays the same, and the activity check, which reads a thread once per `updated_at`, never sees the new result. A status read only with the activity check would show "running" long after the checks ended.

GitHub combines the checks of a commit into one state, `statusCheckRollup.state`. One GraphQL request can read it for 100 pull requests. By GitHub's point formula that request costs a predicted 1 to 2 points. The live cost is unmeasured. A user has 5,000 GraphQL points an hour.

## Decision

1. **The poller asks for check statuses after every good poll**, once the activity and branch checks have run. It sends one request per 100 pull requests and stores one word per pull request: passing, failing, or running. A head commit with no checks has no status.
2. **Only pull requests the user can act on get a status.** Those are open pull requests, drafts included, that are not Done and that the user opened or can write to. Write access is read from the base repository, because a fork's head repository says nothing about the base.
3. **A hidden window skips the request.** The first good poll after the window shows runs it. "Hidden" means the same as in `2026-12-17-status-check-while-hidden.md`.
4. **The status is metadata, not an update.** A change writes only the status. It never marks the thread unread, moves it, adds an update type, counts in the dock badge, or raises a desktop alert.
5. **A failed run keeps the stored statuses.** The next good poll asks again.

## Alternatives considered

- **Read the status with the activity check.** It needs no extra request. The activity check runs only when a thread's `updated_at` moves, and a finished check doesn't move it, so the status would go stale with nothing to correct it. Rejected.
- **Share one request with the PR checks section.** The section needs every check's name, result, and times, and the row needs one word. Reading every check of every listed pull request on each poll would fetch far more than the list shows. Rejected. The section keeps its own request on open (`2026-12-05-pr-checks.md`).
- **Show counts, such as "4/6".** GitHub can return a count per state in the same request. The combined state already answers whether the pull request needs the user. Left out, and possible later without another request.

## Consequences

- A poll that finds nothing new is no longer free while the window shows and at least one pull request qualifies. At one poll a minute with up to 100 such pull requests, that is a predicted 60 to 120 points an hour.
- A new result takes up to about a minute to show, because a check that finishes right after a poll shows on the next one.
- When a hidden window shows, its rows keep the results from before it was hidden until the next good poll, however long it was hidden.
- A pull request in a repository the user can only read shows no status, unless the user opened it.

## Revisit when

- GitHub moves `updated_at`, or sends a push signal, when a pull request's checks finish.
- The status starts to feed something outside the window, such as a desktop alert. Decision 3 would then leave it out of date.
