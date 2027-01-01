---
date: 2026-12-27
status: accepted
---

# ADR: Find an advisory's ID by its title

## Context

GitHub's inbox shows a security advisory's ID, such as `GHSA-xxxx-xxxx-xxxx`, on its notification. The notifications API leaves it out: `subject.url` is `null`, and the title doesn't hold it ([Security advisories](../api-notes.md#security-advisories-repositoryadvisory)). Without the ID, the app can't say which advisory a notification is about or open its page.

## Decision

1. **The sync lists the repository's advisories and takes the one whose title equals the notification's.** One request covers all of a repository's waiting notifications.
2. **Only a single match counts.** With none or several, the app shows no ID and links to the repository's list of advisories.
3. **A found ID is kept for good.** A notification thread is always about the same advisory, so a later rename doesn't matter, and no further request is sent.

`2026-12-27-no-team-assignment-category.md` rejects a title match for telling who was added to an advisory. That needs an answer on every update, and a wrong one would put a thread in the wrong list. Here a miss only leaves out the ID.

## Alternatives considered

- **Look the ID up when the user opens the thread.** It saves requests for advisories nobody opens, but search could not find an advisory by its ID until the user had opened it, and Open on GitHub from a list row would open the repository's list.
- **Show the newest match when several advisories share a title.** It could name the wrong advisory and open the wrong page.

## Consequences

- An advisory renamed between its notification and the lookup shows no ID until its next update.
- Only the 100 most recently updated advisories of a repository are compared. In a repository with more, an older one with the same title goes unnoticed.

## Revisit when

- GitHub's notifications API names the advisory.
