---
date: 2026-12-04
status: accepted
amends:
  - 2026-11-30-conversation-content-search.md
---

# ADR: Search by number

## Context

The search field in the thread list matched thread titles only (`2026-11-30-conversation-content-search.md`). A user who knows a pull request or issue number, such as `#71865` from a commit message or a chat, could not find that thread by it. Every `Thread` already carries `number` (`src/ipc/bindings/Thread.ts`), and the row shows it as `#71865`, so matching it needs no new data or API calls.

## Options compared

- **Number, exact match.** A term of digits, with or without a leading `#`, matches the thread whose number is exactly that value. `#7186` does not match #71865.
- **Number, prefix match.** `#7186` matches #71865 as the user types. In a busy repository a short prefix matches hundreds of threads, so the list jumps around until the number is complete. Rejected.
- **Repository name as a plain word.** Each term also matches `repoFullName`. A short title word that is part of a repository name, such as "ui" or "web", then matches every thread in that repository, which buries the title matches. The sidebar's repository lists already filter by repository. Rejected. A `repo:` qualifier would avoid the clash, if users ask for it.

## Decision

Search matches titles and numbers. `matchesQuery` in `src/inbox/select-items.ts` keeps its rule that every term must match, and a term matches when it is part of the title or names the thread's number exactly. A term of digits also still matches titles that contain it, so `2008` finds "Update to v7.0.2008".

## Consequences

- The field's label and placeholder read "Search titles and numbers", and the `/` shortcut finds the field by that label (`SEARCH_FIELD_SELECTOR` in `src/hooks/use-keyboard-shortcuts.ts`).
- Content search stays as decided in `2026-11-30-conversation-content-search.md`.
