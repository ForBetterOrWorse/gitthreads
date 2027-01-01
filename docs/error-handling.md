# Error handling

This doc says how GitThreads handles a failure: who started the work, what kind of failure it is, who retries, and where the user sees it.

Two things live elsewhere. The wording is in the copy catalog (`src/components/feedback/github-errors.ts`). Every wait, interval, and retry count is in `docs/fetch-strategy.md`.

## The model

Two questions decide how a failure is handled.

**Who started the work?**

- **The app**, on its own: the inbox sync and its checks, the update, news, and GitHub status checks, and the Done requests Auto-done sends.
- **The user**, by pressing something: a triage action, Delete branch, sign-in, a settings change, a backup.
- **A read the user is waiting on**: the conversation and the PR checks section, which load because the user opened a thread, and the details, which load while the details drawer is open, and the edit history, which loads when the user clicks an edited mark.

**Can the failure pass on its own?**

- **Passing:** offline, a rate limit, a GitHub server error. Waiting fixes it. A GraphQL error with no type counts as a server error, because that is how GitHub reports a query that timed out, unless the answer shows a rate limit ([GraphQL conversations](api-notes.md#5-graphql-conversations)).
- **Lasting:** the item is gone, access is denied, or an organization hasn't approved the app. Waiting doesn't fix it, and the message names whose action does.
- **Fixable by the user:** a saved sign-in the app can't read, or an unknown failure. The user may be able to fix it now, so the app doesn't make them wait.
- **Rejected token:** the app goes to sign-in.

Two kinds need more explanation:

- **A sign-in the app can't read** (the system credential store refuses access) has its own app banner with Try again. The sync waits for the user instead of retrying, because every request would bring the system prompt back. Any request that hits it raises the banner. This holds while the app runs. A launch that can't read the sign-in shows the sign-in screen instead. The saved sign-in is kept, so the next launch that can read it is signed in.
- **`INSUFFICIENT_SCOPES`** is an unknown failure, not a server error. The app asked for data its scopes don't cover, so GitHub refuses every retry. The exception is the optional project events part of a conversation. There it means the grant lost `read:project`, so the app turns Read project changes off and loads the conversation without that part. The other exception is the stack in the PR checks request: the app asks again without it, and shows the checks with no stack box.

## Rules

These hold across the app (`docs/adr/2026-12-05-retry-limits.md`, `docs/adr/2026-12-07-sync-timing-and-retries.md`):

- **Every failure is recorded.** Whether or not the UI shows it, each failure goes into the diagnostic log as a typed event, never with the error's text ([Diagnostic log](architecture.md#diagnostic-log)). A new failure path adds its event.
- **Work the app starts fails quietly and tries again later.** Only a sync that keeps failing raises a banner, and it raises one at once when no sync has ever worked.
- **A reason is said once, at its widest scope.** Offline and a rate limit go in the app banner, and the panes below don't repeat them.
- **Nothing is sent during a rate limit.** The limit belongs to the token, and sending while limited risks a ban. One gate in Rust holds every GitHub API request until the reset.
- **GitHub status explains a failure and never changes a retry.** Status is a late and coarse signal, and holding retries during an incident that doesn't touch the app would stall an inbox that still works (`docs/adr/2026-12-17-github-status-page.md`).
- **A rejected token shows no error.** The sign-in screen replaces the window, so an error would only flash before the switch.
- **Content stays when a refresh fails,** with a warning that the copy may be out of date. Without the warning, a stale copy looks current.
- **For a read the user is waiting on, passing failures retry by themselves.** No button shows meanwhile, since pressing it could only retry at the same time. The count is kept per thread and fetch, so reopening the thread doesn't restart it. When the retries run out, Open on GitHub appears, because the cause is likely to last.
- **A conversation shows without its review replies when only they fail to load.** They come from a request of their own. A warning says that some may be missing, the thread stays unread, and the copy isn't saved, so the next open asks again.
- **A lasting failure offers no retry.** It names who can fix it and offers Open on GitHub.
- **A failure the user may fix offers Try again at once,** for a limited number of presses, then Open on GitHub. The sign-in banner's Try again has no limit, since nothing would replace it.
- **One layer retries.** The pane's retry is the only one for a conversation's first page. A later page is sent once more, because that keeps the pages already fetched. So is each page of a pull request's review replies, because the pane doesn't retry when only the replies are missing.
- **The user's own action shows its result beside the control they pressed.** A triage press and Restart to update GitThreads have no control that stays on screen, so their results show in a dismissible app banner. Restart to update on the About page uses that same banner, so one failure never shows twice.
- **The app never repeats an action the user started.** A failed Delete branch or Delete merged branches waits for the user. The action queue is the exception (see "Queued actions").
- **Errors carry fixed text, never a response body** ([GitHub access](architecture.md#github-access)). The exception is GitHub's own message when it refuses a branch delete, because that message names the rule that blocked it.

## How a message looks

What the user can still see picks the component:

- **The pane's main content is missing: `MissingContent`.** A blankslate takes its place, so the user sees what is missing and why, not an alarm over an empty pane.
- **One section is missing while the rest shows: a section banner (`MessageBanner`).** A bordered, non-flush banner takes the section's place. Its box marks what the error covers without making a secondary section, such as PR checks, look like the pane's subject. A centered blankslate there competes with the content that loaded, and a borderless inline message does not show which part failed.
- **Content shown, refresh failed: one warning box at the top of the content (`MessageBanner`).** The box is bordered and sits inside the content it qualifies, below the pane's header, not flush across the pane.
- **The user's own action failed: a message next to the control.** A button, form, or dialog keeps its own inline message or banner. A triage action has no one control to stand beside, because the press may come from a row button that disappears on hover-out, the bulk bar, the pane header, or a key. Its result is an app banner, except a refusal about the open thread alone, which the pane's new-updates banner states.

These rules hold for every message:

- **Copy, banner color, and action come from the catalog.** `describeGithubError` also covers a user's action that fails with a GitHub error kind. The component maps action ids to handlers and passes the result to `MissingContent` or `MessageBanner` (`src/components/feedback/`). Both are presentational and also serve states that are not errors.
- **A failed read is a warning, not red.** This follows Primer's [degraded-experience pattern](https://primer.style/product/ui-patterns/degraded-experiences/) over its Banner guidelines. Red is only for missing content that waits on the user's Try again.
- **Three banner levels.** An app banner spans the window and is about the whole app (`AppBanners`). A pane banner spans one pane flush at its top and is about that pane's content. A section banner is a bordered box in one section's place and is about that section only. No banner spans two panes, so a banner's extent tells the reader its scope.
- **A pane shows one message at a time,** because a strip and a box stacked at once read as two banners. The conversation pane's only pane banner is new updates, and errors go in boxes inside the content. New updates win over the refresh error box: they already say the copy on screen isn't current, and loading them fetches again, so the box shows only if that fetch fails too. When the user's Done or Read on the open thread is refused because of those updates, the same banner turns into the warning instead of a second message appearing.
- **One action at most, and only when it can help.** Two ways out make the reader choose, and the header already has Open on GitHub.
- **An action the app never repeats, such as Delete branch, stays in place during a wait it can outlast** (offline, a rate limit, a server error), then gives way to a link when its presses run out. During the wait it is `aria-disabled`, and the message beside it says when it will work, linked by `aria-describedby`.
- **Never put the reason a button is unavailable only in a tooltip,** which a screen reader user may not reach and a sighted user has to hover to find. The exception is offline and a rate limit, which the app banner already states for the whole window: a button that needs GitHub is unavailable before any press, with the reason in its tooltip alone.

## Offline or out of reach

The sync reports offline whenever it can't connect to GitHub or the connection times out, and the user's internet may work fine then. The wording therefore follows the computer's own report (`navigator.onLine`). When the computer reports no connection, the messages say the user is offline. When it reports one, they say GitHub can't be reached. Two messages are worded to be true under both reports: a conversation or PR checks not loaded yet, and a failed Delete branch, whose text is stored when the press fails.

The report changes wording only. It never makes a control available or unavailable, and never shows or hides a banner, which follow the sync state. The report can't carry those decisions: a report of no connection is reliable, but a report of a connection only means the computer is on some network, so a Wi-Fi sign-in page, a VPN, or a firewall can still block GitHub. The computer reconnecting also prompts an early check, which is separate from the wording ([Inbox sync](fetch-strategy.md#inbox-sync)).

A banner and the reason on an unavailable button agree, because both follow the report as it changes (`src/hooks/use-offline-cause.ts`). A change of wording doesn't announce the same outage again. When the connection returns, the offline wording stays for a few seconds, because the early check usually ends the outage and new wording would only flash.

## Delete merged branches

A run deletes many branches one at a time, so it runs in the background and leaving Your PRs doesn't end it.

- **What stops a run.** The first failure that every later request would meet too, such as offline, a rate limit, or a server error. The pull request that hit it and the rest are left untried, so the next press sends them all. A refusal for one pull request, such as branch protection, doesn't stop the run.
- **Waiting after a stop.** After a server error, the button waits longer with each stop in a row. A bulk run has no press limit, because each press sends only the pull requests the run did not try.
- **The end with the dialog closed.** When every branch was deleted, the result takes the button's place in the Your PRs toolbar, so the user has nothing to dismiss. It stays until they leave Your PRs, and a run that ends in another view keeps it for their return. When a branch wasn't deleted or the run stopped, an app banner says so in any view, because the user may need to act. Dismissing it clears a finished run's results but keeps a stopped run that the button can still continue.

## Sign-in

Rust sends the UI a typed kind for every sign-in failure, never GitHub's wording or an HTTP status. A problem with the token itself shows beside the field. A failure about GitHub or the connection shows as a banner across the screen, and it stays when the user switches sign-in methods, because the cause holds for both.

- **Offline:** the buttons stay usable, because no sync runs on the sign-in screen to tell when the connection returns. The next press is the retry.
- **A rate limit:** the buttons are unavailable until the reset time GitHub gave.

Settings repeats the offline and rate limit banner at the top of its own page, because the inbox's app banner is hidden behind it.

## Sign-out

Signing out deletes the changes still queued, so the Sign out dialog first sends them. When some can't be sent, the dialog stays open, states the cause the queue reported, and says that signing out now loses them. The user can sign out anyway or try again. The dialog doesn't resend on its own.

## Settings switches

The Auto-done and Desktop alerts switches save to the local database, and a switch moves only after its save works. A failed save shows an error under that switch about disk space, since a full disk is the realistic cause. Pressing the switch again is the retry. When loading these settings fails, the page stays blank, because only a damaged database causes that and it breaks the whole app.

## Auto-done rules

- **A rule that fails to save keeps the form open,** with everything the user chose, and an error beside its buttons. Pressing Save rule again is the retry. The error is about disk space, as for the switches.
- **A rule equal to another one isn't saved.** The form says so, because the fix is to change a condition.
- **A rule that an On rule covers isn't saved.** The form names that rule, because the fix is to change a condition here, or to turn off the other rule. The error shows only after Save, since a half-built rule is often covered until its last condition is added.
- **A rule that fails to delete stays in the list,** with an error under it. Choosing Delete again is the retry.
- **A failed match count or overlap check shows nothing.** The rule can be saved without either.

A login typed in a rule's author picker that the app doesn't know is looked up on GitHub, to see whether it is a bot account.

- **The lookup is never retried.** The next pause in typing asks again.
- **A failed or negative lookup doesn't block adding.** The lookup is advice, and the picker still offers to add the name as a bot or a person. A private bot owned by an organization can be invisible to the user's token.

## Queued actions

Mark as read, Mark as done, Unsubscribe, and Subscribe change the screen at once and reach GitHub through a saved queue (`docs/adr/2026-11-28-action-queue.md`, `docs/adr/2026-12-12-queued-change-retries.md`). The queue is a third kind of work: neither a read nor an action whose result the user waits for.

- **These actions are unavailable offline and during a rate limit.** Done and Read cover the whole GitHub thread. While the app can't see new activity, a Done sent later could hide a comment the user never saw. Changes queued before the pause still send afterward. Bookmark, reminders, and Mark as unread never reach GitHub, so they always work.
- **A thread opened while GitHub can't be reached** is marked read after the first good sync, if it is still open. Activity that arrived meanwhile then reaches the inbox before the read is sent.
- **Offline, a rate limit, or a sign-in problem pauses the queue.** Nothing fails, and the screen keeps the change.
- **A thread GitHub no longer has drops its change quietly,** because there is nothing left to change.
- **Any other failure keeps the change and retries** after each good sync, with no limit and no timer of its own. Failures count only on good syncs, because a failing sync's own banner already states the cause.
- **One dismissible notice after repeated failures** (`FAILING_AFTER`). It says when the app tries again and that the user has nothing to do. It stays hidden while a sync banner shows.
- **A failing Auto-done Done lists its thread again,** so the user still sees the thread. It raises no alert.
- **A local save failure has its own message.** When the app can't save the change on the user's computer, such as with a full disk, the press itself fails and the user has to act.

## Where failures show

| Work                               | Started by | Who retries                                             | What the user sees                                                                                                            |
| ---------------------------------- | ---------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Inbox sync                         | App        | The app. For an unreadable sign-in, the user            | App banner                                                                                                                    |
| Activity, state, and branch checks | App        | The app. A thread that keeps failing is marked checked  | Nothing                                                                                                                       |
| Check status                       | App        | The app                                                 | Nothing. The row keeps its last status and draft icon                                                                         |
| Workflow wait check                | App        | The app                                                 | Nothing. Stored waits stay as they are                                                                                        |
| CI links                           | App        | The app. A lookup that keeps failing is given up        | Nothing. A new CI notification waits for its lookup, and after a given-up one it shows as a workflow run                      |
| Advisory lookup                    | App        | The app. A lookup that keeps failing is given up        | Nothing. The advisory shows without its ID, and Open on GitHub opens the repository's list                                    |
| Deployment lookup                  | App        | The app. A lookup that keeps failing is given up        | Nothing. The request keeps GitHub's title, which names no environment, and Open on GitHub opens the repository's waiting runs |
| Team fetch, update check, alerts   | App        | The app                                                 | Nothing                                                                                                                       |
| News check                         | App        | The app                                                 | Nothing, unless no post is stored: the empty screen says when the next check runs                                             |
| GitHub status check                | App        | The app                                                 | The last good result, then an unknown state once that result is too old                                                       |
| Auto-done Done                     | App        | The app                                                 | App banner after repeated failures. The thread lists again                                                                    |
| Bot lookup in Auto-done            | User       | Nobody. More typing asks again                          | Nothing about the failure. The author picker offers to add the name as a bot or a person                                      |
| Save or delete an Auto-done rule   | User       | The user                                                | Beside the form's buttons, or under the rule or suggestion                                                                    |
| Conversation and PR checks         | Open       | The app for passing failures, the user for fixable ones | Error in place of the content, or a warning above the saved copy                                                              |
| Details                            | Open       | The app for passing failures, the user for fixable ones | Banner in the details drawer, above any details already shown. The conversation is unaffected                                 |
| Edit history                       | User       | The app for passing failures, the user for fixable ones | Banner in the dialog. The conversation is unaffected                                                                          |
| Comment image that doesn't load    | App        | The app asks once for a fresh link to an upload         | A placeholder in the image's place. No warning when asking fails                                                              |
| Triage actions, read on open       | User       | The app. For a local save failure, the user             | App banner. The pane banner when new updates on the open thread block the press                                               |
| Set, remove, or open a reminder    | User       | The user. Only a local save can fail                    | App banner                                                                                                                    |
| Delete branch                      | User       | The user, for a limited number of presses               | Box in place of the prompt                                                                                                    |
| Delete merged branches             | User       | The user                                                | Results in the dialog. When it is closed, the Your PRs toolbar for a full success, or an app banner                           |
| Replace token, backup, erase data  | User       | The user                                                | Beside the control                                                                                                            |
| Sign-in screen                     | User       | The user                                                | Banner at the top of the screen, or beside the field for a token problem                                                      |
| Sign-out                           | User       | The user                                                | Banner in the Sign out dialog                                                                                                 |
| Check for updates                  | User       | The user                                                | By the button on the About page                                                                                               |
| Restart to update GitThreads       | User       | The user                                                | Dismissible app banner                                                                                                        |
