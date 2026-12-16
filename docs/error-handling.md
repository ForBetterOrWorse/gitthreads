# Error handling

This doc says how GitThreads handles a failure: who started the work, what kind of failure it is, who retries, and where the user sees it. Read it before adding a request, an action, or an error message. It covers the rules and the model behind them. The exact wording lives in the copy catalog (`src/components/feedback/github-errors.ts`) and the tests. The UI rules for error surfaces (order, colors, focus) are in `.claude/rules/ui.md`, under "Errors".

## The model

Two questions decide how a failure is handled.

**Who started the work?**

- **The app**, on its own: the inbox sync, the activity and branch checks, CI links, the update check, the news check, the team fetch, and the Done requests auto-done sends.
- **The user**, by pressing something: a triage action, Delete branch, Delete merged branches, sign-in, sign-out, a settings change, a backup.
- **A read the user is waiting on**: the conversation and the PR checks section, which load because the user opened a thread.

**Can the failure pass on its own?**

- **Passing:** offline, a rate limit, a GitHub server error. Waiting fixes it.
- **Lasting:** the item is gone, access is denied, or an organization hasn't approved the app. Waiting doesn't fix it, and the reason names whose action does: a repository owner, an organization owner, or the user's own token.
- **Fixable by the user:** a saved sign-in the app can't read (macOS Keychain access denied), or an unknown failure. The user may be able to fix it now, so the app doesn't make them wait. A sign-in the app can't read has its own app banner with Try again, and the sync waits for the user instead of retrying, because every request would bring the system prompt back. Any request that hits it (a sync, a conversation, PR checks, Delete branch, the action queue) raises the banner at once. The conversation pane keeps a saved copy on screen with no warning. With no copy, it shows a muted "Couldn't load this conversation." with no button, and loads the conversation after the next good sync.
- **Rejected token:** the app goes to sign-in.

## Rules

These hold across the app (`docs/adr/2026-12-05-thread-error-states.md`, `docs/adr/2026-12-05-server-error-retries.md`, `docs/adr/2026-12-05-retry-limits.md`, `docs/adr/2026-12-05-error-banner-scope.md`, `docs/adr/2026-12-07-sync-timing-and-retries.md`, `docs/adr/2026-12-13-one-message-per-pane.md`):

- **Work the app starts fails quietly and tries again later.** A failed check, CI link, update check, or news check shows nothing. The next tick or check runs it again. A failed sync waits longer after each failure, up to 5 minutes. A sync that fails for a reason other than offline, a rate limit, or an unreadable sign-in shows the failing banner after two failed syncs in a row, or at once when no sync has ever worked, with the time of the next try. It keeps retrying on its own backoff, and the banner goes after the next good sync. A failed check after a good listing still counts as a good tick, so one bad thread doesn't hold up the rest.
- **A reason is said once, at its widest scope.** Offline and a rate limit go in the app banner at the top of the window. Panes and sections don't repeat them: a message below the banner shows only what the banner leaves out, in a muted box, or nothing when the content is still on screen. A message under a banner with another reason is a warning, so a red box never sits below a yellow banner and looks like the worse problem.
- **Nothing is sent during a rate limit.** The limit belongs to the token, and continuing to send while limited risks a ban. One gate in Rust holds every request until GitHub's reset: the sync, the action queue, conversations, and branch deletes. The app banner says when the app tries again. The changelog check is outside this gate: it reads a public feed with no token, so a rate limit and the offline banner leave its schedule alone.
- **A rejected token goes to sign-in.** When GitHub rejects the token and the refresh fails, or the user is signed out, the app replaces the window with the sign-in screen. Nothing shows an error, because it would only flash before the switch.
- **Content stays when a refresh fails.** A saved conversation keeps showing, with one warning box at the top of it that the copy may be out of date. Without that warning a stale copy looks current. While the thread has new updates, their banner stands in for the warning, because it already says the copy isn't current and loading them fetches again; the box shows if that fetch fails too. Offline is the exception, since the app banner already says it. With nothing to show, the error takes the content's place.
- **For a read the user is waiting on, passing failures retry by themselves.** A rate limit or a server error gets six automatic retries at growing waits, and the message says when the next one runs. A rate limit's wait never ends before GitHub's reset. No button shows meanwhile, since pressing it could only retry at the same time. The count is kept per thread and fetch, so reopening the thread doesn't restart it. When the retries run out, Open on GitHub appears, because the cause is likely to last.
- **A lasting failure offers no retry.** It names who can fix it and offers Open on GitHub.
- **A failure the user may fix offers Try again at once**, with a limit of three presses. After the third, only Open on GitHub remains. The sign-in banner's Try again has no limit, since nothing would replace it.
- **One way forward at a time.** A message offers one action at most, never a green one, because a way out of an error isn't the action the view exists for. The header's Open on GitHub is always there as well.
- **One layer retries.** The pane's retry is the only one for a conversation's first page. A later page is sent once more after a short wait, because that keeps the pages already fetched.
- **The user's own action shows its result beside the control they pressed**: the Delete branch box, the token panel, Data settings, and the erase dialog. A triage press can come from a row button that disappears, the bulk bar, the pane header, or a key, so no control can hold its result: it shows in a dismissible app banner. Restart to update GitThreads sits in the account menu, which closes, so a failed install also shows in a dismissible app banner. Done or Read refused on the open thread alone because it has new updates shows in that thread's new-updates banner, which turns yellow, so the reason shows once.
- **The app never repeats an action the user started.** A failed Delete branch or Delete merged branches waits for the user. When waiting can fix the failure, the button stays in place, unavailable, with the reason beside it saying when it works. Single Delete branch allows three failed presses, then offers only a link to the pull request. A refusal such as branch protection offers only that link at once. Offline and during a rate limit, single Delete branch is unavailable before any press, with the reason in a tooltip because the app banner states it for the whole window, so a press never spends one of the three tries. Delete merged branches follows its own rules, below.
- **Errors carry fixed text, never a response body** (`docs/architecture.md`, "GitHub access"). When GitHub refuses a branch delete because the organization hasn't approved GitThreads (only with "Sign in with GitHub"), the app writes its own text naming the organization and points to deleting the branch on GitHub. Any other refusal from GitHub shows GitHub's own message, because that message names the rule that blocked it.

## Delete merged branches

A run deletes many branches one at a time and takes about a second or two per pull request, so it runs in the background. Leaving Your PRs doesn't end it, and there is no Stop.

- **What stops a run.** The first failure that every later request would meet too: offline, a rate limit, a rejected token, a server error, another HTTP error, or a saved sign-in the app can't read. The pull request that hit it and the rest are left untried, so the next press sends them all. A refusal for one pull request, such as branch protection or an organization that hasn't approved the app, doesn't stop the run. A thread that left the inbox during the run is skipped with no result.
- **Pacing.** The run waits one second between pull requests that sent requests, because GitHub asks for at least that long between requests that change data.
- **Progress and results.** The toolbar button shows a ring that fills in place of its count, and its name says the percentage done. Pressing it opens the run. The dialog shows the results with a one-line banner at the top, including a success banner when every branch is deleted; it never closes on its own.
- **The end with the dialog closed.** A dismissible app banner in any view gives the dialog's top line, in the success color when every branch is deleted and the warning color otherwise, with Show details to open the results. If focus was on the toolbar button, it moves to the banner, because the button often hides once the list reloads. An unreadable sign-in raises no end banner, because its own app banner states the cause, and a session that ended shows the sign-in screen. Dismissing the banner clears a finished run's results and keeps a stopped run that the button can still continue.
- **Waiting after a stop.** After a server error or another HTTP error, the dialog's delete button counts down 15 seconds, then 30 seconds, then 1 minute for every later stop, and starts at 15 seconds again after a run that gets through. The count is in memory, so an app restart resets it, and a bulk run has no press limit. Pressing the button afterward deletes only the pull requests the run did not try.
- **Offline and a rate limit.** The toolbar button is unavailable (`aria-disabled`), with the reason in its tooltip like the row buttons, unless a run goes or stopped with branches not tried, which it reopens. A dialog already open when the connection drops or a rate limit starts shows the reason in its banner, and its delete button is unavailable until GitHub is reachable (offline), until the shown reset time passes (rate limit), or, after an offline stop, until a sync has succeeded again.

## Sign-in

Rust sends the UI a typed kind for every sign-in failure, never GitHub's wording or an HTTP status. A problem with the token itself (expired, mistyped, wrong scopes, another account) shows between the field and the button.

On the sign-in screen, a failure about GitHub or the connection shows as a banner across the top of the screen, from either sign-in method. The banner stays when the user switches between "Sign in with GitHub" and the token, because the cause holds for both. It goes when the next press starts.

- **Offline:** a warning banner. The buttons stay usable, because no sync runs on the sign-in screen to tell when the connection returns, so the next press is the retry.
- **A rate limit:** a warning banner with the reset time, taken from GitHub's answer. Both Sign in buttons are unavailable until then, with the time in their tooltip, as buttons in the app are during a rate limit.
- **A server error or any unexpected answer:** an error banner saying GitHub is having trouble. The buttons stay usable.
- **No automatic retry.** The user presses the button again.

"Sign in with GitHub" tells a dropped connection from a server error at every step: the code request, the polling, and the account check.

Settings shows its own warning banner at the top of the page while the app is offline or rate limited, because the inbox's app banner is hidden behind it. The banner says some actions on the page need GitHub and wait: the bot name lookup and Replace token. Replace token is unavailable offline and during a rate limit before any press, like the other buttons that need GitHub. A server error shows between the field and the button.

## Sign-out

Signing out deletes the changes still queued, so the Sign out dialog first sends them. When some can't be sent, a warning banner at the top of the dialog states why, then says that signing out now loses them. The dialog stays open: Sign out anyway goes ahead, and Try again sends again. Try again is never the green action, because a way out of an error isn't what the dialog exists for.

- **Offline or a rate limit:** Try again is unavailable until the app is back online or the reset time the app banner shows passes. The dialog doesn't resend on its own; Try again becomes usable.
- **A sign-in the app can't read:** the macOS Keychain copy, with Try again working at once.
- **Anything else** (a server error, a refusal the queue keeps retrying, a full disk, or the 10-second wait running out): "Couldn't send some changes to GitHub.", with Try again working at once.

The queue reports why it stopped, and the dialog takes the cause from it, so the banner always matches what held the changes back.

## Settings switches

The Auto-done (including a bot's own switches) and Desktop alerts switches save to the local database when pressed. A switch moves only after its save works. When a save fails, the switch stays as it was and an error message under that switch says to free up disk space, since a full disk is the realistic cause. Pressing the switch again is the retry, so the message has no button, and it goes when a later save of that switch works. When loading these settings fails, the page stays blank: only a damaged database causes it, and that breaks the whole app, so a message here would not help.

## Adding a bot to Auto-done

The Add custom rule box in Settings, Auto-done, By bots asks GitHub whether a typed name is a bot account (`look_up_bot`). The user started it by typing, so it is a request the user waits on.

- **It is never retried.** The user is typing, and the next pause in typing asks again.
- **The result shows inside the Add custom rule box's drop-down.** A found bot, a name that is not a bot or doesn't exist, and a lookup that couldn't reach GitHub each show there, with no banner and no box elsewhere on the page. Offline, a rate limit, a server error, and a rejected token all count as the lookup being unavailable, and the app banner already states the cause.
- **A failed or negative lookup doesn't block adding.** The lookup is advice. A private bot owned by an organization can be invisible to the user's token, so the user can still add the typed name.
- **A name that breaks the name rule shows the rule under the field, with no drop-down.** The app sends no request and offers no way to add it.
- **A name that is already added shows "<name> is already added." under the field, with no drop-down.** The app sends no request and offers no way to add it again.

## Queued actions

**Which triage actions work offline or during a rate limit.** Bookmark, Remove bookmark, and Mark as unread never reach GitHub, so they always work. Mark as done, Mark as read, Subscribe, and Unsubscribe are unavailable (`aria-disabled`, with "Unavailable offline" or "Unavailable until 3:42 PM" in the tooltip), and so are Refresh, Delete branch, and Replace token. Done and Read cover the whole GitHub thread. While the app can't see new activity, a Done sent later could hide a comment the user never saw. Changes queued before the pause still send afterward. The same gate applies to keyboard shortcuts, which announce the reason. A thread opened while GitHub can't be reached is marked read after the first good sync once it can, if the thread is still open. Waiting for that sync lets activity that arrived meanwhile reach the inbox first, so the read never covers a comment the user hasn't seen. One rate limit time, the one the app banner shows, feeds the banner, the gate, every tooltip, and Refresh.

Mark as read, Mark as done, Unsubscribe, and Subscribe change the screen at once and reach GitHub through a saved queue, one request at a time (`docs/adr/2026-11-28-action-queue.md`). The queue is a third kind of work: neither a read nor an action whose result the user waits for.

- **Offline, a rate limit, or a sign-in problem pauses the queue.** Nothing fails, the screen keeps the change, and the queue sends it later.
- **A thread GitHub no longer has drops its change quietly.** A not found tells the app there is nothing left to change, so the row stays as it is and the user sees nothing.
- **Any other failure keeps the change and retries.** This includes a server error, access denied, another HTTP error, and an unexpected response. The screen keeps the wanted state. The queue sends the change again after each good sync, so retries follow the sync's backoff, with no limit and no timer of their own.
- **Failures count only on good syncs.** While the sync fails, its own banner states the cause and the queue sends nothing.
- **One dismissible notice after three failed sends.** An app banner, in the warning color, shows the time of the next sync, such as "Couldn't mark threads as done. You don't need to do anything. GitThreads will try again at 3:42 PM." One failing kind names it, and several kinds say "Couldn't update threads." A failing auto-done Done says "Auto-done couldn't mark threads as done." and, with a user kind, falls under "Couldn't update threads." The notice goes when nothing is failing. Dismissing it hides it until nothing is failing, and a new retry time neither shows it again nor announces it again. It is announced once, when it appears. It stays hidden while any sync banner shows (offline, a rate limit, a failing inbox, or an unreadable sign-in), because the queue sends nothing then and the reason is already stated.
- **A failing auto-done Done lists its thread again.** The user still sees the thread, and it raises no alert.
- **A local save failure keeps its own message.** When the app cannot save the change on the user's computer, such as with a full disk, a red app banner says "Couldn't mark threads as done. Free up disk space on your computer, then try again." for that press. This covers bookmarks too. A full disk also stops the sync from saving, so the failing banner can join it a few minutes later.
- **Auto-done uses the same queue.** Auto-done's Done changes the screen at once and falls under the same rules (`docs/adr/2026-12-12-queued-change-retries.md`). The read sent when the user opens an unread thread is the user reading it, so it counts as the user's Mark as read.

## Where failures show

| Work                                       | Started by | Retry                                                                                                   | What the user sees                                                                                                                                                 |
| ------------------------------------------ | ---------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Inbox sync                                 | App        | Offline: 30 s and on reconnect. Rate limit: at reset. Other: up to 5 min. Unreadable sign-in: Try again | App banner for offline, a rate limit, a failing sync, or an unreadable sign-in                                                                                     |
| Activity, state, and branch checks         | App        | Next tick, or 15 min for the branch check                                                               | Nothing. A thread that keeps failing is marked checked with no items                                                                                               |
| CI links, team fetch, update check, alerts | App        | Next tick or check                                                                                      | Nothing                                                                                                                                                            |
| News check                                 | App        | 30 min, then the usual 4 hours after a good check                                                       | Nothing, unless no post is stored: the screen's empty state is a warning that says when the next check runs, with no button                                        |
| Auto-done Done                             | App        | After each good sync, with no limit                                                                     | App banner after three failed sends. Auto-done's thread lists again                                                                                                |
| Bot lookup in Auto-done                    | User       | None. The next pause in typing asks again                                                               | Inside the Add custom rule box's drop-down                                                                                                                         |
| Conversation and PR checks                 | Open       | Six automatic, or Try again three times                                                                 | Error in place of the content, or a warning box at the top of it                                                                                                   |
| Triage actions, read on open               | User       | After each good sync, with no limit                                                                     | App banner after three failed sends, for a local save failure, and for Done or Read refused by new updates (the pane banner when only the open thread was pressed) |
| Delete branch                              | User       | Button, at most three presses                                                                           | Box in place of the prompt                                                                                                                                         |
| Delete merged branches                     | User       | Button, after a wait for a server error                                                                 | Progress on the button, results in the dialog, an app banner when it ends closed                                                                                   |
| Replace token, backup, erase data          | User       | Button                                                                                                  | Beside the control                                                                                                                                                 |
| Sign-in screen                             | User       | Button                                                                                                  | Banner at the top of the screen, or beside the field for a token problem                                                                                           |
| Sign-out                                   | User       | Try again                                                                                               | Banner at the top of the Sign out dialog                                                                                                                           |
| Restart to update GitThreads               | User       | Try again, with no limit                                                                                | Spinner on the account menu item. On a failed install the menu closes and a dismissible red app banner says what to check                                          |
