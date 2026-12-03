---
date: 2026-11-30
status: accepted
amended-by:
  - 2026-12-04-search-by-number.md
---

# ADR: Conversation content search

## Context

The search field in the thread list (`src/components/thread-list/search-box.tsx`) matches thread titles only. `matchesQuery` in `src/inbox/select-items.ts` checks that every lowercased query term is part of `thread.title`, in the webview, over the thread list already in memory.

Users may expect search to match content too. GitHub's filter bar on a repository's Issues and Pull requests pages matches the title, body, and comments when the query has no `in:` qualifier. GitHub's notification inbox does not: its custom filters support no full-text search, not even of titles (GitHub Docs, read 2026-11-30).

Content search only makes sense if it covers everything the conversation pane shows: the opening post, comments, reviews, review comments, and discussion replies. Searching only the opening post was rejected for that reason.

The app holds no full conversation text for most threads:

- **Notifications list.** `GET /notifications` carries the title, repository, reason, `updated_at`, and the subject URL. It has no body and no comments.
- **Activity checks** (`src-tauri/src/sync/activity_check.rs`). A full check runs only on a thread with activity after its anchor (the time the user last read it). It reads the opening post and the last 25 timeline items to find attention events, then stores only `latest_comment_body`. A state check reads state and authorship and no text.
- **Conversation fetch** (`src-tauri/src/conversation/fetch.rs`). The app fetches the whole conversation, every timeline page, only when the user opens a thread, and caches it in the `conversation` table until the thread's `updated_at` changes.

So content search needs new API calls either way.

## Options compared

**A. Download every conversation in the background.** A prefetcher runs the conversation queries for every thread that is not Done and has a conversation, and writes the existing `conversation` cache. Every cache write, from the prefetcher or from opening a thread, also updates a local SQLite FTS5 index. The bundled SQLite enables FTS5 (`libsqlite3-sys` 0.38.2 build flags). The trigram tokenizer keeps today's substring matching for terms of three or more characters. A Rust command returns matching thread ids, which the UI combines with its title match, so bodies stay out of the `Thread` list that every `inbox-changed` resends.

- **Cost (predicted, unmeasured).** About 1 GraphQL point per thread, plus about 1 per extra timeline page, from the 5,000-point hourly budget that sync and the activity checks share. A 1,000-thread inbox is about 1,000 points once. After that, each thread whose `updated_at` changes costs about 1 point again.
- **Gains.** Instant local results, offline search, and instant opening of any thread, since its conversation is already cached.
- **Costs.** A one-time backlog after first sign-in, during which only titles match. Tens of MB of local storage for a large inbox. The prefetch must yield budget to the activity checks so Need attention stays current.

**B. GitHub's search API.** Each query goes to `GET /search/issues` (and GraphQL `search` for discussions, whose point cost is unconfirmed).

- **Cost.** Its own bucket of 30 requests per minute, separate from the GraphQL budget. One request per search, up to 10 to page through the 1,000-result cap.
- **Why it falls short.** No qualifier scopes a search to the user's notification threads or to a list of issue numbers. The app would search the repositories behind the notifications and keep the results that match a thread. A common word in a busy repository matches thousands of issues, results come back by relevance, and the 1,000-result cap can drop a matching thread. A query is also limited to 256 characters (not counting qualifiers) and five `AND`, `OR`, or `NOT` operators. Results need the network and take seconds.

## Decision

Search stays title-only for now. If content search is built, it uses option A, because only a local index gives complete results. The open question is whether the background download is worth its share of the GraphQL budget.

## Revisit when

- The real point cost of `IssueConversation` and `PullRequestConversation` across a typical inbox is measured (the `rateLimit.cost` field on each query), and the steady-state cost per hour of updated threads is known.
- Users ask for content search, or the inbox gains a feature that already needs full conversations cached for every thread.

## Consequences

- Search matches thread titles only. The field's label, "Search thread titles", says so, and the `/` shortcut finds the field by that label (`SEARCH_FIELD_SELECTOR` in `src/hooks/use-keyboard-shortcuts.ts`).
- No new API calls, storage, or index.

## Sources

- GitHub Docs, [Filtering and searching issues and pull requests](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/filtering-and-searching-issues-and-pull-requests), read 2026-11-30.
- GitHub Docs, [Searching issues and pull requests](https://docs.github.com/en/search-github/searching-on-github/searching-issues-and-pull-requests), read 2026-11-30.
- GitHub Docs, [Inbox filters](https://docs.github.com/en/subscriptions-and-notifications/reference/inbox-filters), read 2026-11-30.
- GitHub Docs, [REST API endpoints for search](https://docs.github.com/en/rest/search/search?apiVersion=2022-11-28), read 2026-11-30.
- GitHub Docs, [Rate limits and query limits for the GraphQL API](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api), read 2026-11-30.
