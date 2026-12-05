---
date: 2026-12-05
status: accepted
amends: [2026-12-05-thread-error-states.md]
amended-by: [2026-12-05-server-error-try-again.md]
---

# ADR: Server error retries

## Context

`2026-12-05-thread-error-states.md` gave every failure that was not a known kind the kind `other`, with Try again and Open on GitHub side by side from the start. In the running app that put two buttons under one error. Primer's blankslate made Try again green, and Open on GitHub, an invisible button below it, read as plain text.

The facts that shape the decision:

- Primer's empty-states pattern says "Error states are unlikely to ever have a secondary action." Its degraded-experiences pattern says that in a blankslate it has "yet to identify a case where a primary action would be appropriate." The Button guidelines keep the primary variant for the highest-priority action, at most one per page. (Primer pages read 2026-12-05.)
- `Blankslate.PrimaryAction` always renders the primary variant.
- `other` mixed two different failures. A GitHub `5xx`, or an untyped GraphQL error (how GitHub reports a query that timed out), often passes on its own. A locked credential store, a broken subject URL, or another `4xx` does not, though the reader can sometimes fix the first.
- Rust already sorts these: `RequestError::is_transient()` is true for exactly the `5xx` and untyped GraphQL errors, and `fetch_page` already sends a transient failure a second time.
- The conversation header always has an Open on GitHub button.
- A rate limit already retries on its own and then offers Open on GitHub (decision 6 of the earlier ADR).

## Decision

1. **A server error is its own kind.** `ConversationError::ServerError` (`serverError`) covers the failures `is_transient()` marks, and `other` keeps the rest.
2. **The app retries a server error by itself, then offers Open on GitHub.** `useGithubFetch` fetches again after 15, 30, then 60 seconds. While a retry is scheduled the message says GitThreads will try again and offers no button. After the last retry it drops the retry note and offers Open on GitHub. Rate limits and server errors share one budget of `MAX_AUTO_RETRIES` per opened thread.
3. **One action per message at most.** `Message` and the error catalog carry one action, not a primary and a secondary. `other` offers Try again, since the reader may have fixed its cause, such as by unlocking the credential store. Open on GitHub stays in the header.
4. **No green button in missing content.** `MissingContent` draws its action as a default `Button`, not `Blankslate.PrimaryAction`. Green marks the one action a view exists for, such as signing in or submitting a token. A way out of an error or an empty state is never that action.
5. **Delete branch does not retry by itself.** A server error there keeps Delete branch in the box, ready at once, because the user started the action and it changes data.

## Alternatives considered

- **Two buttons, laid out as a button group.** It keeps both ways forward visible, with the primary last as Primer's ButtonGroup asks. Primer says error states rarely need a second action, and the header already has Open on GitHub. Rejected.
- **Try again by hand, switching to Open on GitHub after a few failures.** No timers to reason about. The reader presses a button that may not help, and has to guess when to stop. Rejected for automatic retries, which follow the rate-limit pattern the app already has.
- **Automatic retries for all of `other`.** One rule for every unknown failure. A retry can't fix a broken URL or a `4xx`, and only adds load on GitHub's API. Rejected.
- **Opening GitHub in the browser by itself after the last retry.** It pulls the reader out of the app, maybe while reading another thread, and could open a tab for each failing thread. Rejected.

## Consequences

- A server error costs up to three more fetches per opened thread, and each fetch sends a failed page twice. The waits double, so the extra load stays small.
- A reader who wants to retry after the app gives up reopens the thread or uses Open on GitHub. There is no Try again for a server error.
- The webview's list of error kinds is a record keyed by the generated `ConversationError` union, so a new Rust kind fails to compile until the guard lists it.
