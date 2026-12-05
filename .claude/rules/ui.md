---
paths:
  - 'src/**/*.tsx'
  - 'src/**/*.css'
---

# UI

- **UI kit.** GitHub Primer: `@primer/react` components first, `@primer/primitives` tokens for everything else, CSS Modules for layout glue, `@primer/octicons-react` for icons. No inline styles, no hardcoded colors.
- **Primer guidelines.** Before choosing, building, or restyling a control, read its guidelines page and the matching UI pattern page at <https://primer.style/product>. A plan or report that changes UI names the pages it followed, and a brief that hands UI work to another agent lists them. Review the result against those pages, since tests and lint do not judge design. Green (`variant="primary"`) marks the one action a view exists for, such as signing in or submitting a form, with at most one per view. It goes last in a button group and on the right of a dialog footer. A way out of an error or an empty state is never that action, so it uses the default variant. `Blankslate.PrimaryAction` is always green, so `MissingContent` draws a plain `Button`.
- **Layout and spacing.** Use `Stack` or a Primer layout component first, then spacing tokens (`--stack-gap-*`, `--stack-padding-*`, `--control-*`, `--base-size-*`). A CSS module holds only what no Primer component or prop covers. On a `Stack`, always pass `gap` (even `gap="none"`), and never set padding, gap, display, direction, wrap, or alignment in its `className`.
- **Breakpoints.** Only Primer's `768px` and `1012px`, as `min-width` queries. Use logical properties and rem units.

## Errors

A failed GitHub request shows in one of three ways, picked by what the user can still see. The decisions are in `docs/adr/2026-12-05-thread-error-states.md` and `docs/adr/2026-12-05-server-error-retries.md`.

- **No content to show: `MissingContent`.** Show a blankslate where the content would be, the whole pane or one section. The user sees what is missing and why, not an alarm over an empty box. Banners are for content that is still there.
- **Content shown, refresh failed: one warning pane banner above it (`MessageBanner`).** The saved content stays, because hiding something the user can still read helps no one. Say the content may be out of date. An error the app already shows elsewhere, such as offline, gets no second message.
- **The user's own action failed: show the result next to that action.** A button, form, or dialog keeps its own inline message or banner. When the failure is a GitHub error kind, its copy and actions still come from the catalog.
- **Two banner levels.** An app banner spans the window and is about the whole app (`AppBanners`). A pane banner spans one pane and is about that pane's content. No banner spans two panes, so a banner's width tells the reader its scope. A pane shows at most one pane banner, in this order: a link that failed to open (the user just clicked, and can dismiss it), then the load error, then new updates. The hidden ones show once the one above clears.
- **Offer one action at most, and only when it can help.** Two ways out make the reader choose, and the header already has Open on GitHub. What passes on its own, the app retries: a rate limit (at its reset) and a server error (within seconds) offer nothing to press while a retry is scheduled, and Open on GitHub once the automatic retries run out. A lasting error (lost access, deleted item) offers Open on GitHub, since a retry only adds load. Try again is for the remaining failures, whose cause the user may fix, such as a locked credential store. A session that ended offers nothing, because the app shows the sign-in screen. An action the app never repeats on its own, such as Delete branch, stays in place while a wait it can outlast runs (offline, a rate limit): `aria-disabled`, with the message beside it saying when it will work and linked by `aria-describedby`. Never put that reason only in a tooltip, which a screen reader user may not reach and a sighted user has to hover to find.
- **Copy and rules live in one place.** Take copy, banner variant, and action ids from `describeGithubError` in `src/components/feedback/github-errors.ts`. Do not write error text in a component. The component maps action ids to handlers and passes the result to `MissingContent` or `MessageBanner` (`src/components/feedback/`). Both are presentational and also serve states that are not errors.
- **Fetch through `useGithubFetch`** (`src/hooks/use-github-fetch.ts`). It drops results for a thread that is no longer open, fetches again on reconnect, after a token replaces the sign-in, and after a rate limit or a server error (a bounded number of times), and returns no error for the kinds the app handles elsewhere. A new fetch of GitHub data reuses it instead of rewriting those rules.
