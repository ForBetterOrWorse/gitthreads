---
date: 2027-01-01
status: accepted
---

# ADR: Fetch a conversation on every open

## Context

GitHub sends no notification when someone edits a description or a comment. The item's own update time doesn't help either: an edit to an inline review comment or a discussion comment can leave it unchanged (`docs/api-notes.md`). So nothing tells the app that a saved conversation holds old text.

## Decision

Opening a conversation shows the saved copy and asks GitHub for the whole conversation again. A copy less than a minute old is used as it is, so moving back and forth between threads sends no repeat requests. A CI run is left out, because its notification names one finished attempt.

## Alternatives considered

- **Asking only for the update time first.** It misses the edits above, and for most threads it costs the same one point as the conversation itself. Rejected.
- **Asking again on a timer while a conversation is open.** It spends requests on threads nobody edits. Rejected.

## Consequences

- Reopening an unchanged conversation costs one GraphQL point for each page, and one more for a pull request with inline review comments. A release costs one REST request.
- Lost access shows on open for every kind of thread.
- A failed request shows the saved copy with a warning that it may be out of date.
- An edit made while a conversation is open waits for the next open.

## Revisit when

GitHub reports edits in a notification or in the item's update time.
