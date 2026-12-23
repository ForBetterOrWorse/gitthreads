---
date: 2026-12-24
status: accepted
amends: [2026-12-03-every-timeline-type.md, 2026-11-24-batched-activity-check.md]
---

# ADR: Review thread replies

## Context

The conversation pane read inline review comments only from the reviews in a pull request's timeline. GitHub puts a reply sent on its own in a separate review and leaves that review out of the timeline, so the pane never showed the reply. `2026-12-03-every-timeline-type.md` found every thread inside a review row, but that holds for a thread's first comment, not for its later replies.

The activity check read reviews from the same timeline. When such a reply was a thread's only new activity, the check found no real update, so the thread stayed read or Done, raised no alert, and a mention in the reply was missed.

## Decision

1. **Replies come from `PullRequest.reviewThreads`.** The normalizer puts each reply the timeline left out under its thread's first comment.
2. **They have their own paged query, `PullRequestReviewThreads`.** It is sent after the timeline pages, and only when the timeline has an inline review comment.
3. **A conversation whose threads request fails still shows, with a warning, and is not saved.** The request is sent once more after a passing failure. A saved copy counts as current, so saving it without the replies would hide them until the thread updates. The thread stays unread, because a missing reply may be what is new.
4. **Pending comments are skipped.** They are the user's own unsent drafts.
5. **The activity check reads the replies from `PullRequest.reviews(last: 15)`,** in the same `ActivityBatch` query, next to the timeline. It uses only a review that has no body and no verdict, holds nothing but replies, and is absent from the timeline items read. So no review counts twice.
6. **Each such reply counts as a comment, under its own id and link.** The conversation shows the reply and never the review around it, so an event for the review would lead nowhere.

## Alternatives considered

- **Select `reviewThreads` in the timeline query.** It would repeat on every timeline page and make the slow pages that `2026-12-04-long-thread-paging.md` made smaller heavier again.
- **Request the `PULL_REQUEST_REVIEW_THREAD` timeline type.** The app would depend on how the timeline places threads, which is the behavior that dropped the replies.
- **Find new replies through `reviewThreads(last:)`.** Its order is not documented. If it follows when a thread started, a new reply on an old thread falls outside the window.
- **Read every review from `reviews` and none from the timeline.** It would cost no extra point, but it needs a second cursor to page back to the anchor. Every review would also depend on the order of `reviews`, which GitHub does not document.
- **Fail the whole fetch.** A reader would lose the full conversation because a few replies did not load.

## Consequences

- Opening a pull request with inline review comments sends at least one more request, at an estimated 1 point.
- A full batch of 10 pull requests costs an estimated 4 points instead of 3.
- The activity check does not page the reviews, so it misses a reply older than the latest 15 reviews.
- The check depends on `reviews` listing these replies in time order. A GraphQL query on one public pull request returned them that way (2026-12-24). If that changes, the check misses them, and nothing else changes.
