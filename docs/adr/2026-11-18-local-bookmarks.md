---
date: 2026-11-18
status: accepted
amended-by:
  - 2026-11-26-local-data-retention.md
  - 2026-12-04-done-from-done-listing.md
---

# ADR: Local bookmarks

## Context

GitHub's notifications inbox on github.com has a "Save" action and a Saved view (`is:saved`). Users rely on it to keep a thread they want to come back to after marking it done.

GitHub's API has no way to do this, checked on 2026-11-18:

- The [notifications REST endpoints](https://docs.github.com/en/rest/activity/notifications) are `GET`/`PUT /notifications`, `GET`/`PATCH`/`DELETE /notifications/threads/{thread_id}`, the thread subscription endpoints, and the per-repository list and mark-read endpoints. None of them saves or unsaves a thread, and none filters by saved state.
- The GraphQL API has no notifications objects.
- A [community discussion](https://github.com/orgs/community/discussions/50224) describes an undocumented endpoint behind the web UI that needs a different kind of credential. GitThreads uses only documented endpoints.

## Decision

GitThreads keeps its own bookmarks, stored only on this Mac.

- Storage: `thread.bookmarked` and `thread.bookmarked_at` in `src-tauri/src/db/migrations/0001_initial.sql`.
- Commands: `set_bookmarked(ids, bookmarked)` in `src-tauri/src/commands/inbox.rs` calls `actions::set_bookmarked` and sends no request to GitHub.
- Done rule: marking a bookmarked thread done keeps its row with `is_done = 1`, so the Bookmarked view still lists it. An unbookmarked thread's row is deleted (`db/threads.rs`).
- Agents: the MCP `list_threads` tool accepts `view: 'bookmarked'` (read only).

Bookmarks and GitHub's Saved list are separate. Threads saved on github.com do not appear in Bookmarked, and bookmarks do not appear on github.com.

## Alternatives considered

| Option                             | Outcome  | Reason                                                                                            |
| ---------------------------------- | -------- | ------------------------------------------------------------------------------------------------- |
| Use GitHub's Saved state           | Blocked  | No documented API. This is the preferred option once one exists.                                  |
| Call the web UI's private endpoint | Rejected | Undocumented, needs a different credential, and can change or disappear without notice.           |
| No bookmarks                       | Rejected | Done removes a thread from the inbox, and users need a way to keep the threads they come back to. |

## Consequences

- Bookmarks exist only on this Mac. They do not sync to github.com or to another computer.
- Signing out keeps the database and every bookmark. Sign out and erase inbox removes the signed-in account's bookmarks and the rest of its data from this computer. Export and import back bookmarks up (`2026-11-26-local-data-retention.md`).

## Replacing bookmarks with GitHub's Saved state

When GitHub adds a documented API for saved notifications:

1. Map bookmark and unbookmark to GitHub's save and unsave, and build the Bookmarked view from GitHub's saved list.
2. Offer a one-time move of existing local bookmarks to GitHub's saved state, then drop the `bookmarked` and `bookmarked_at` columns.
3. Drop the done rule's bookmark exception if GitHub keeps saved threads after they are marked done.
4. Mark this ADR Superseded and link the new one.

## Revisit when

GitHub's API can save a notification, unsave one, and list saved notifications.

## Decision log

The decisions this ADR holds, by date. A change to any of them goes in a new ADR.

- 2026-11-26: [Local data retention and backup](2026-11-26-local-data-retention.md) makes sign-out keep the database, so bookmarks survive it, and adds Sign out and erase inbox and a JSON backup.
