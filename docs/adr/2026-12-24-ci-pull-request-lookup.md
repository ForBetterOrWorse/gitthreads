---
date: 2026-12-24
status: accepted
amends:
  - 2026-12-04-ci-run-matching.md
  - 2026-12-07-stored-ci-run-match.md
amended-by:
  - 2026-12-24-ci-lookup-order.md
---

# ADR: Pull request lookup for CI notifications

## Context

A CI notification names a workflow and a branch. It names no pull request, and neither does a workflow run in a form the app can trust: a run's `pull_requests` array lists unrelated pull requests (`docs/api-notes.md`). A user who gets a failed run for a pull request has to work out which one from the branch name.

GitHub does answer the question for a commit: GraphQL lists the pull requests that contain it, and the ones with a given head branch.

## Decision

1. **The link step asks GitHub for the pull request of the matched run's commit,** in one GraphQL query per commit (`CommitPullRequests`). It stores the pull request's number, title, author, and state with the thread.
2. **A pull request counts only when its head branch is the notification's branch.** GitHub also names the merged pull request that brought a commit to the default branch, and a run on the default branch is not that pull request's.
3. **A pull request from a fork counts only when a pull request started a run of the commit.** A fork's branch can share its name with a branch of the repository.
4. **The app uses the answer only when exactly one pull request fits.** Otherwise the thread stays a workflow run.
5. **The check status request also asks about these pull requests,** and reads their state. A CI notification never updates when its pull request does, so nothing else would tell the app about a merge.
6. **Opening such a thread always fetches the conversation,** for the same reason: the thread's `updated_at` can't say that a saved copy is out of date.

## Alternatives considered

- **Read the run's `pull_requests` array.** It costs nothing more, and it is wrong on some runs.
- **REST `GET /repos/{owner}/{repo}/commits/{sha}/pulls`.** It returns the same pull requests, but not whether the user can write to the repository.
- **Match against the pull requests already in the inbox.** It misses every pull request without a thread, and a notification listing carries no head branch.

## Consequences

- Each new CI thread whose run is found costs 1 GraphQL point more.
- Whether a run belongs in Your PRs follows from who opened the pull request, when the app knows it.
- The columns are derived data. A backup does not carry them, and the next sync rebuilds them.
