---
date: 2026-12-04
status: accepted
amended-by: [2026-12-05-retry-limits.md]
---

# ADR: Long thread paging

## Context

The conversation pane fetches a thread's whole timeline before it shows anything new (`fetch_pages` in `src-tauri/src/conversation/fetch.rs`). `PullRequestConversation` and `DiscussionConversation` read 100 items per page, and each item nests up to 50 review comments or replies, all with `bodyHTML`. A long discussion (133 comments and 305 replies) failed on its first open and loaded on a manual retry. GitHub ends a request that takes more than 10 seconds and answers `502` or `504`, and a timeout also takes extra points from the hour's rate limit. A failed page failed the whole fetch, so the retry started again from page one.

The cause is inferred from the query shape and GitHub's documented limit. Mock mode cannot reproduce GitHub's timeout, so the failing response was not recorded.

## Options compared

- **Smaller pages, fetched in full (chosen).** The pane still shows the whole thread, after a few more requests. Each request adds a fraction of a second, so a long thread that loads today can take a second or two longer.
- **Load more button.** The first view is fast, but the reader has to ask for the rest. Search over conversation content and the "New since you last read" divider would see only part of the thread.
- **Show pages as they arrive.** The same full thread, with the first comments sooner. It changes the fetch command into a stream and the cache into partial payloads, which is more than the failure needs. It stays open as a follow-up if long threads still feel slow.
- **Keep 100 per page and only retry.** A page that timed out once is likely to time out again unless GitHub has cached it.

## Decision

1. `PullRequestConversation` and `DiscussionConversation` read 30 items per page. `IssueConversation` keeps 100, because its items nest nothing.
2. A page that fails with a transient error (no answer in time, a `5xx`, or an untyped GraphQL error) is sent once more, and the pages already fetched are kept. Other errors fail the fetch at once.
3. The cursor-loop guard rises to 200 pages, so a thread of up to 6,000 items still loads whole.

## Consequences

- Long pull requests and discussions take more requests: about five for a thread of 133 comments instead of two.
- A thread that fails twice in a row on the same page still shows the error with Try again.
- A client timeout still reports as `offline`, since `transport_error` maps timeouts and connection failures to the same error.
