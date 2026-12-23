---
date: 2026-12-24
status: accepted
supersedes: [2026-12-23-draft-flag-every-poll.md]
amends: [2026-12-21-check-status-every-poll.md]
---

# ADR: Read the draft flag only with check status

## Context

A list row shows a different icon for a draft than for a pull request that is ready for review. The author can switch between the two at any time.

The activity check reads the draft flag for each thread whose `updated_at` moved. Whether a draft change moves it is unmeasured: `2026-12-19-quiet-housekeeping-updates.md` lists a draft change among the events that do, and `2026-12-23-draft-flag-every-poll.md` found that GitHub's docs don't say.

The constraint is GitHub's rate limit. A GraphQL request costs at least 1 point, so asking about fewer pull requests saves points only when it removes a whole request.

## Decision

1. **The check status request still reads the draft flag.** It adds no cost to a request.
2. **It asks only about pull requests that have a check status,** the set in decision 2 of `2026-12-21-check-status-every-poll.md`: open, not Done, and opened by the user or in a repository they can write to. No request exists only for a draft icon.
3. **The draft flag is metadata, not an update,** under the same rule as the check status.

## Alternatives considered

- **Ask about every open pull request the list can show.** It keeps every draft icon current. Its cost is a request on every poll for an inbox where no pull request has a check status, and one more for each further 100 pull requests, all for an icon. `2026-12-23-draft-flag-every-poll.md` rejected the narrower set because the icon can stay wrong in a repository the user only follows. That was outweighed: it matters only if a draft change leaves `updated_at` as it is, the next update corrects the icon, and the user has no checks to act on there. Rejected.
- **Run the activity check for every open pull request on a timer.** It would read timelines to learn one flag. Rejected.

## Consequences

- A poll sends no check status request when no listed pull request has a check status. Otherwise it sends one per 100 that do.
- For a pull request with a check status, a draft change takes up to about a minute to show while the window shows.
- Any other pull request's draft flag updates when its thread does. If GitHub doesn't move `updated_at` on a draft change, a pull request the user can only read keeps its old icon, in the row and the conversation header, until its next update.

## Revisit when

- A draft change turns out not to move the notification's `updated_at`, and stale draft icons matter.
