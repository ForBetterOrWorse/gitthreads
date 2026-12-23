---
date: 2026-12-23
status: superseded
amends: [2026-12-21-check-status-every-poll.md]
superseded-by: [2026-12-24-draft-flag-with-checks.md]
---

# ADR: Read the draft flag on every poll

## Context

A list row shows a different icon for a draft than for a pull request that is ready for review. The author can switch between the two at any time.

The app read the draft flag only in the activity check, which runs when the thread's `updated_at` moves. GitHub's docs don't say whether a draft change moves it (checked 2026-12-23). When it doesn't, a pull request opened as ready and then marked as draft keeps its open icon, so the app shouldn't depend on that move.

The check status request already runs on every good poll and reads up to 100 pull requests at a time. The draft flag is a plain field on the same object, so by GitHub's point formula it adds no cost to a request.

## Decision

1. **The check status request also reads the draft flag.** There is no second request.
2. **It asks about every open pull request the list can show,** including Done ones that are bookmarked. This replaces the set in decision 2 of `2026-12-21-check-status-every-poll.md` for asking only. Which pull requests have a check status stays as decided there.
3. **The draft flag is metadata, not an update,** under the same rule as the check status.

## Alternatives considered

- **Add the flag but keep asking only about pull requests the user opened or can write to.** It costs nothing extra. The icon would stay wrong in every repository the user only follows. Rejected.
- **Run the activity check for every open pull request on a timer.** It would read timelines to learn one flag. Rejected.

## Consequences

- A draft change takes up to about a minute to show while the window shows. A hidden window catches up on the first good poll after it shows.
- Each further 100 open pull requests in the list cost a predicted 1 to 2 points per poll, or 60 to 120 of the 5,000 GraphQL points an hour. The live cost is unmeasured.
- An inbox with any open pull request sends this request on every poll while the window shows.

## Revisit when

- GitHub documents that a draft change moves the notification's `updated_at`.
