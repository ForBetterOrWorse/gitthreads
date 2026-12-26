---
date: 2026-12-27
status: accepted
amends: [2026-12-15-github-changelog-feed.md, 2026-11-26-local-data-retention.md]
---

# ADR: Back up bookmarked news posts

## Context

News posts have no backup entry, because GitHub's own pages keep every post and only the read and done flags would be lost (`2026-12-15-github-changelog-feed.md`). A bookmark on a post changes that. It is the user's own choice, stored only on the user's computer. The feeds list only recent posts, so the app can't fetch an older bookmarked post again.

## Decision

1. **A done post's row stays while it is bookmarked.** Without a bookmark, it is still deleted once it is older than the check's window.
2. **A backup holds each bookmarked post whole,** body included. Other posts stay out of backups, for the reason above.
3. **Import treats a post as untrusted input.** It accepts only links to GitHub's blog hosts, and sanitizes the body with the policy for feed posts.
4. **Import adds and never overwrites.** A post already stored keeps its content and its done flag, and gets the bookmark.

## Alternatives considered

- **No backup of post bookmarks.** Export promises the user's bookmarks, so the loss would show only after an import, when it is too late. Rejected.
- **Only the post's id and link.** The file stays small, but an old post would have no body to show, because no feed lists it. Rejected.

## Consequences

- The backup file grows by the size of each bookmarked post, usually a few kilobytes.
- A bookmark removed after an export comes back on import, as it does for threads.
