---
date: 2026-12-04
status: accepted
amends:
  - 2026-11-18-local-bookmarks.md
  - 2026-11-28-action-queue.md
amended-by:
  - 2026-12-19-quiet-housekeeping-updates.md
---

# ADR: Learn Done from the done listing

## Context

A thread marked Done in the app disappeared and came back a few minutes later. The `DELETE` reached GitHub and GitHub recorded the Done, but the app read Done from the wrong signal.

The app treated "absent from `GET /notifications?all=true`" as Done. After a successful `DELETE` it deleted an unbookmarked thread's row ([Local bookmarks](2026-11-18-local-bookmarks.md#decision)). GitHub keeps listing a done thread in `all=true`, with `unread: false`, the same as a thread that is only read. Once the 30 s hold on recently done threads ended (`2026-11-28-action-queue.md`, decision 8), the next poll whose page 1 changed found no row and inserted the thread as new. A bookmarked done row came back too, because every upsert reset `is_done`. And the hourly reconcile never learned about Done on github.com, because a done thread is almost never missing from every page.

What GitHub does, observed on 2026-12-04 with a classic token (details in `docs/api-notes.md`):

- `all=true` lists a done thread.
- `all=true&is_done=false` lists it too. GitHub ignores the filter, although the REST docs say it excludes done threads.
- `all=true&is_done=true` lists only done threads, and answers `If-None-Match` with `304`.
- Done does not change the thread's `updated_at`.

The decision also rests on one fact that has not been checked against the API: new activity on a done thread takes it out of the `is_done=true` listing and moves its `updated_at`. GitHub's web inbox does this, moving a done thread back to the inbox on new activity, and GitHub's docs describe Done without stating the API side.

## Decision

1. **Done keeps the row, hidden.** When GitHub confirms a Done, the app sets `is_done = 1` on the row, bookmarked or not, and clears its attention events. An unbookmarked row also drops its cached conversation. This covers a successful `DELETE` and a thread in the done listing (`threads::mark_done_on_github_in_tx`).
2. **A thread GitHub no longer lists is deleted.** After a complete walk of `all=true`, an unlisted unbookmarked row is deleted, done or not, and an unlisted bookmarked row is hidden (`threads::drop_unlisted_in_tx`). GitHub drops old notifications after a few months, so this bounds the hidden rows. "Missing means Done" is gone.
3. **Relisting respects Done.** `all=true` showing a done row with the same `updated_at` changes nothing. A newer `updated_at` revives it: it shows again and counts as new, so it can alert.
4. **The done listing marks threads done.** Every sync reads `all=true&is_done=true` before `all=true` in the same tick (`apply::apply_done_page`). A listed visible row is hidden, a listed unknown thread becomes a hidden row, and a listing older than the stored `updated_at` is skipped. The done state lives in the database, because the next tick may get a `304`.
5. **Page coverage.** Both listings use `per_page=50` and sort by `updated_at` descending, so a done thread on page `k` of `all=true` is within the first `k` pages of the done listing. A poll fetches as many done pages as `all=true` pages. A reconcile walks the whole done listing. The done listing's ETag is stored in `account.poll_done_etag`.
6. **The 30 s hold stays.** A poll that fetched before a `DELETE` and applies after it can carry newer activity and revive the thread by rule 3. The hold still covers that race.

This amends the Done rule of `2026-11-18-local-bookmarks.md`: an unbookmarked done thread keeps a hidden row instead of being deleted. It amends `2026-11-28-action-queue.md`: the local write after a successful `DELETE` hides the row, and the 30 s hold guards against a stale poll, not against a missing row.

## Alternatives considered

| Option                                    | Status   | Reason                                                                                                                     |
| ----------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------- |
| Keep "missing from `all=true` means Done" | Rejected | GitHub keeps listing done threads in `all=true`, so the signal almost never fires and a thread Done in the app comes back. |
| Poll `all=true&is_done=false`             | Rejected | GitHub ignores the filter and lists done threads anyway.                                                                   |
| Local Done marker only, no done listing   | Rejected | Fixes Done from the app but never learns about Done on github.com.                                                         |
| Longer hold on recently done threads      | Rejected | Only delays the return. The next changed page 1 after the hold still brings the thread back.                               |

## Consequences

- A quiet poll costs two requests: the done listing's page 1, then `all=true`, both conditional.
- Done on github.com reaches the app at the next poll when the thread is on done page 1, which is where a recently updated thread sits. Done does not move `updated_at`, so a thread further down the done listing waits for the hourly reconcile or Launch.
- The first reconcile walks the whole done listing and stores a hidden row per done thread. For a large history that is a few dozen extra requests once.
- Threads that came back before this change disappear at the first reconcile.
- Every reader of `thread` must treat `is_done = 1 AND bookmarked = 0` as hidden. Such rows did not exist before.

## Revisit when

- New activity on a done thread does not take it out of the done listing. Reading the done listing would then hide real new activity, and the app should fall back to the local Done marker only.
- GitHub starts honoring `is_done=false`. The poll could then read one listing of threads that are not done.
