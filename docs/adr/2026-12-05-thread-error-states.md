---
date: 2026-12-05
status: accepted
amends: [2026-12-05-pr-checks.md]
amended-by: [2026-12-05-server-error-retries.md]
---

# ADR: Thread error states

## Context

The thread pane has four places that show a failed GitHub request: the conversation load, the PR checks section, the CI run view, and Delete branch. Each wrote its own copy, mapped the error kinds its own way, and picked its own component. The same error read differently in each place. Some actions could not help: Try again during a rate limit, and a "GitHub rejected the token" banner a moment before the app switched to the sign-in screen anyway. A refresh that failed over a saved conversation showed nothing, so a stale copy looked current.

The facts that shape the decision:

- With a current saved copy, `fetch_conversation` sends no request, so the PR checks request is the first to learn that access to a pull request was lost.
- A rejected token already ends the session, and the app replaces itself with the sign-in screen.
- Primer's degraded-experience guidance says to replace affected UI with a blankslate and to show a warning banner for a degraded page. Primer says nothing about offline, stale saved content, or lasting versus passing errors.
- `Blankslate.SecondaryAction` takes only an `href`, and every external page must open through the app's own link command.

## Decision

1. **No content: a blankslate.** With nothing to show, an error is a `MissingContent` in place of the missing content: the whole pane for a conversation load, the section for PR checks. It has a muted alert icon, a title, a description, and actions.
2. **Content shown: one warning banner.** A failed refresh over a saved conversation shows a warning pane banner above the content, and the content stays.
3. **Lasting PR errors belong to the pull request.** `forbidden`, `notFound`, and `restricted` from the PR checks request describe the whole pull request. The section renders nothing, and the pane shows the banner from decision 2.
4. **Which kinds show over a saved copy.** Every kind except `offline`, `gone`, and `sessionEnded`. Offline is already said by the app banner, and the other two are handled elsewhere. The conversation hook keeps the error beside the saved copy instead of dropping it.
5. **An action appears only when it can help.** Try again is for `other` only, with Open on GitHub beside it from the start. Lasting errors (`forbidden`, `notFound`) offer Open on GitHub only. `restricted` offers Use a token when the token panel is reachable, else Open on GitHub. `offline` has no button. `rateLimited` has no button while an automatic retry is scheduled.
6. **A rate limit waits for its reset.** The fetch hook fetches once more when GitHub's limit resets, at most three times per opened thread, with a floor on the wait that doubles each time. After the last retry the message offers Open on GitHub. There is no Stop retrying button.
7. **A rejected token shows no error.** A `401` that survives the one token refresh, and a signed-out session, become `ConversationError::SessionEnded`. The UI ignores it like `gone`, because the session switch shows the sign-in screen.
8. **Presentational components, one catalog.** `MissingContent` and `MessageBanner` take a title, description, icon, and actions, and know nothing of GitHub errors. The error catalog (`describeGithubError`) holds the copy, variant, icon, and action ids for each kind. Each consumer maps action ids to handlers. The same components also serve states that are not errors.
9. **A user's own action keeps its result beside it.** Delete branch's result box, sign-in and settings messages, the erase dialog's banner, and the list's failed-action banner stay where they are. Only Delete branch moves its copy into the catalog, because it shares the GitHub error kinds. Its failure is a typed `DeleteBranchFailure` (`refused`, `githubDenied`, `request`) in place of a reason string, so the catalog can describe it and the box can hide a retry that cannot help.
10. **Two banner levels.** An app banner spans the window and is about the whole app. A pane banner spans one pane at its top edge and is about that pane's content. No banner spans two panes, so a banner's width shows its scope. Both are flush. A pane shows at most one pane banner. In the conversation pane the order is a link failure (the user just clicked, and can dismiss it), then the error from decision 2, then the new-updates banner. A hidden banner shows once the one above it clears.

Two refinements came out of building it:

- **After offline or a rate limit, Delete branch stays in the box, disabled until a retry can work.** The catalog lists Delete branch for `offline`, `rateLimited`, and `other`. While the app is still offline or before GitHub's reset time, the button is `aria-disabled` and described by the box's message, which says when it will work. Delete branch has no automatic retry, so the user comes back to press it, and a button that appears later without notice would go unnoticed. The reason sits in the message, never only in a tooltip, so a screen reader user hears it too. A refusal that no wait fixes (a rule, branch protection) shows no Delete branch.
- **A reader's Try again does not count toward the automatic retries.** Only the retries the hook schedules at a rate limit's reset use up the three, and a reader's retry does not stop the later ones.

## Alternatives considered

- **A critical banner for load failures.** It was the pane's behavior, and it keeps one component for every error. A banner sits above content, and a load failure has none. An alarm over an empty pane leaves the user to guess what is missing, and Primer asks for a blankslate there. Rejected.
- **Keeping per-surface copy.** Each surface can word its own error for its own context. In practice the same error read differently in each place, and the mapping of kinds to actions drifted apart. One catalog gives one wording and one rule for what can help. Rejected.
- **Try again for every error.** Simple, and the user always has something to press. A retry cannot fix lost access or a deleted item, only adds load on GitHub's API, and teaches the user that the button does nothing. Rejected.
- **Switching Try again to Open on GitHub after a number of attempts.** It gives an unknown error an exit. Open on GitHub is already beside Try again from the start, so the switch adds a counter and a moving button for no gain. Rejected.
- **Replacing the saved copy with the error on a lasting error.** It would be blunt about lost access. The user can still read the saved copy, and removing it helps no one. The warning says the copy may be out of date. Rejected.
- **Manual-only retry at a rate limit.** No automatic fetches to reason about. A manual Try again before the reset cannot succeed, and the user would have to guess when to press it. Rejected for an automatic fetch at the reset, bounded so it cannot loop.
- **A Stop retrying button.** It lets the user cancel the automatic retries. The fetch runs only when GitHub says it accepts requests again, so there is nothing wasteful to stop. Rejected.

## Consequences

- A user with a current saved copy of an issue or discussion sees no error when access was lost, until the thread changes. A request on every open would cost one GraphQL call per open for a rare case. Pull requests learn it through the PR checks request. Known gap.
- The catalog's copy is the single place to reword an error, and a new GitHub error kind needs one entry there.
- The mock server cannot produce `restricted`, `notFound`, `gone`, or a `401`, so those cases rest on unit tests.
- `restricted` still depends on the provisional restriction marker in `fetch.rs`.

## Revisit when

- Primer adds guidance for offline, stale saved content, or lasting versus passing errors.
- Sending a request on every open becomes cheap enough to find lost access on any saved thread.
