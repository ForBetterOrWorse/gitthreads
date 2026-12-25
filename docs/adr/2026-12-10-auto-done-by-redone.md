---
date: 2026-12-10
status: accepted
amended-by: [2026-12-25-auto-done-rule-format.md]
---

# ADR: Auto-done marks Done again instead of unsubscribing

## Context

Auto-done takes a closed or merged pull request or issue out of the inbox without the user acting on it (`docs/behavior.md`, "Auto-done"). The app has to change the thread on GitHub too, or the thread stays in GitHub's own inbox.

GitHub's API offers two calls that do this. Mark as done removes the thread from the inbox until new activity brings it back. Unsubscribe stops GitHub from notifying the user about the thread at all, so it would be a second call after Done.

Each call costs one request per thread. GitHub's rate limit is shared with the rest of the app, so the request count per auto-done thread matters.

## Decision

Auto-done marks the thread Done and never unsubscribes. That is one request per thread.

A closed thread rarely gets another comment. When one arrives, GitHub brings the thread back, the app checks it again, and marks it Done again unless someone mentioned the user. That repeat costs one request, and only for a thread that got a later comment.

## Alternatives considered

- **Mark Done and unsubscribe.** It stops later notifications for good, so the thread never comes back. It has two costs that Done alone does not:
  - It sends a second request for every auto-done thread, including the many that never get another comment.
  - A reopened issue stays silent, because the user no longer gets its notifications. With Done alone, the reopened thread comes back, no longer matches a switch, and stays visible.

## Consequences

- GitHub's own email and mobile notifications still fire for later comments on an auto-done thread, because the user stays subscribed.
- The thread shows in GitHub's web inbox until the app's next poll (about a minute) sends Done.
- The app changes one thing on the user's GitHub account for the user: the Done state. It never changes a subscription on its own.
- A closed thread that gets a later comment is marked Done again, one request each time.

## Revisit when

- Users report that email or mobile notifications for closed threads are a real nuisance.
