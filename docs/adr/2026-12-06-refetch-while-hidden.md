---
date: 2026-12-06
status: accepted
---

# Hold an open thread's refetch while the window is hidden

## Context

While the window is unfocused, a sync applies at once, and an open thread whose `updatedAt` moved fetches its conversation again. A busy pull request left open costs one full multi-page fetch per update, even when nobody can see the window. Mail clients and GitHub keep an open view current through pushed updates, which are cheap; here each refresh is a GraphQL fetch of every page.

## Decision

While the main window is hidden (minimized, hidden by the app on close, or reported hidden by the page), an open thread holds the refetch an update would cause and fetches once, for the newest update, when the window shows again. A visible window keeps refreshing at once whether or not it is focused. A thread switch and a thread's first fetch are never held.

## Alternatives considered

- **Hold while unfocused.** Saves more, but a window that is visible and unfocused (a second monitor, or beside another app) would show a stale thread with no sign of it. Browsers throttle a page only when it is hidden, never when it is merely unfocused.
- **Never hold.** Keeps every open thread current at the cost of a full fetch per update that nobody sees.
- **Fetch only the new tail of a long thread.** Would make each refresh cheap enough to keep, but cursor stability with item filters is unverified and edits to older items would stop refreshing. It stays an open item that needs a live API check.

## Consequences

- On returning to the window, the older copy shows for a moment before the refetch lands.
- On Windows and Linux, a window fully covered but not minimized still refreshes, because those systems do not tell the page (`docs/platform-notes.md`, "Hidden window signals").

## Revisit when

- Refreshing a thread becomes cheap (a tail-only fetch, or a push channel), so holding saves little.
