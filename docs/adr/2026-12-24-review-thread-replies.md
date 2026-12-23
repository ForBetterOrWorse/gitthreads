---
date: 2026-12-24
status: accepted
amends: [2026-12-03-every-timeline-type.md]
---

# ADR: Review thread replies

## Context

The conversation pane read inline review comments only from the reviews in a pull request's timeline. GitHub puts a reply sent on its own in a separate review and leaves that review out of the timeline, so the pane never showed the reply. `2026-12-03-every-timeline-type.md` found every thread inside a review row, but that holds for a thread's first comment, not for its later replies.

## Decision

1. **Replies come from `PullRequest.reviewThreads`.** The normalizer puts each reply the timeline left out under its thread's first comment.
2. **They have their own paged query, `PullRequestReviewThreads`.** It is sent after the timeline pages, and only when the timeline has an inline review comment.
3. **A failed threads request fails the whole fetch.** The result is cached, so saving it without the replies would hide them until the thread updates.
4. **Pending comments are skipped.** They are the user's own unsent drafts.

## Alternatives considered

- **Select `reviewThreads` in the timeline query.** It would repeat on every timeline page and make the slow pages that `2026-12-04-long-thread-paging.md` made smaller heavier again.
- **Request the `PULL_REQUEST_REVIEW_THREAD` timeline type.** The app would depend on how the timeline places threads, which is the behavior that dropped the replies.

## Consequences

- Opening a pull request with inline review comments sends at least one more request, at an estimated 1 point.
- The activity check still reads reviews from the timeline alone, so a reply sent on its own does not count as a real update or a mention there (`docs/behavior.md`, known gaps).
