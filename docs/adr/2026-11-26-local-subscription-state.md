---
date: 2026-11-26
status: accepted
amended-by:
  - 2026-11-26-local-data-retention.md
---

# ADR: Local subscription state

## Context

Thread rows and the conversation header offer Unsubscribe. The button must change to Subscribe after it succeeds, so the app needs each thread's subscription state.

GitHub gives that state only per thread, checked on 2026-11-26 against the [notifications REST endpoints](https://docs.github.com/en/rest/activity/notifications):

- The list endpoint (`GET /notifications`) returns `id`, `repository`, `subject`, `reason`, `unread`, `updated_at`, `last_read_at`, `url`, and `subscription_url`. It has no subscribed or ignored field. `subscription_url` is a link to the state. `reason` says why a notification was sent and has no "ignored" value.
- `GET /notifications/threads/{id}/subscription` returns `{ subscribed, ignored, reason, ... }` for one thread.
- `PUT` on the same path with `{"ignored": true}` stops notifications "until you comment on the thread or get an @mention". `{"ignored": false}` subscribes again. Both return the same body as the `GET`.

## Decision

GitThreads stores the `ignored` value from the `PUT` response on the thread.

- Storage: `thread.unsubscribed` (`src-tauri/src/db/migration_8.sql`), sent to the UI as `Thread.unsubscribed`.
- Commands: `unsubscribe(ids)` sends `{"ignored": true}` and `subscribe(ids)` sends `{"ignored": false}`. Each writes the response's `ignored` after its request succeeds.
- Reset: a sync that brings a newer notification for the thread sets `unsubscribed` back to false. GitHub notifies an ignored thread only after the user comments or is @mentioned, which lifts the ignore.
- UI: an unsubscribed thread shows Subscribe with a plain bell. Other threads show Unsubscribe with a slashed bell.

## Alternatives considered

| Option                                         | Outcome  | Reason                                                                                                                        |
| ---------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `GET .../subscription` for every thread        | Rejected | One extra request per thread on every sync uses up the rate limit to keep a single icon accurate.                             |
| Fetch the state only when a thread opens       | Rejected | The thread list shows the button too, before any thread opens.                                                                |
| Keep the state in memory only                  | Rejected | The UI reloads threads from the database after every action and sync, so the button would switch back right away.             |
| Show no state (the one-way Unsubscribe button) | Rejected | The button looked broken: nothing on screen changed after a successful unsubscribe, and the thread could not be resubscribed. |

## Consequences

- A thread unsubscribed on github.com or on another computer shows Unsubscribe in GitThreads until the user clicks it.
- When GitHub lifts an ignore without sending a new notification, the app keeps showing Subscribe. Clicking it sets the same state on GitHub, so nothing breaks.
- Signing out keeps the database and the stored state, the same as bookmarks (`2026-11-18-local-bookmarks.md`). Sign out and erase inbox removes the signed-in account's stored state (`2026-11-26-local-data-retention.md`).

## Revisit when

GitHub's notifications list returns each thread's subscription state.

## Decision log

The decisions this ADR holds, by date. A change to any of them goes in a new ADR.

- 2026-11-26: GitHub's [notifications change](https://github.blog/changelog/2026-11-24-more-predictable-notifications-on-github-com/), rolling out from 2026-12-01, narrows what lifts an ignore to an @mention, an assignment, or a review request. Commenting, reviewing, or a state change no longer does. The Reset rule still holds, since a newer notification on an ignored thread can only follow one of those.
- 2026-11-26: [Local data retention and backup](2026-11-26-local-data-retention.md) makes sign-out keep the database, so the stored state survives it.
