---
date: 2026-12-12
project: gitthreads
---

# Error handling fixes

## Summary

The owner reviewed every failure the app can hit in ordinary use and decided how each one is handled. This doc holds those decisions and the plan to build them. It is self-contained: the review's earlier working doc (`docs/working/2026-12-10-auto-done.md`) is not needed.

What changes for the user:

1. **Inbox sync health.** A yellow app banner says when the inbox has stopped updating. A sign-in banner says when the app can't read the saved sign-in, with Try again.
2. **Queued changes.** Done, Read, Subscribe, and Unsubscribe retry with each sync instead of failing at once. One notice replaces the red banner per thread. Auto-done failures get their own notice.
3. **Offline and rate-limit buttons.** Bookmark, Unbookmark, and Mark as unread work offline. Buttons that need GitHub are unavailable offline or during a rate limit, with the reason in their tooltip. A thread opened offline is marked read on reconnect.
4. **Row actions and Open on GitHub.** Rows get a "More actions" (…) menu with Subscribe or Unsubscribe and Open on GitHub. The open-link fallback is removed.
5. **Delete branch and Delete merged branches.** A run continues in the background, with progress on the button, results in the dialog grouped by owner, a countdown after a server error, a 1-second pause between deletes, clear copy for an organization that hasn't approved GitThreads, and an end banner in any view.
6. **Sign-in, sign-out, and settings messages.** Fixed copy for sign-in failures with the rate-limit time, a sign-out dialog that states the cause, and a message when a settings switch fails to save.

## Task overview

| Task | Phase                          | PR  | Depends on | Status  | Parallel                                                         |
| ---- | ------------------------------ | --- | ---------- | ------- | ---------------------------------------------------------------- |
| 1.1  | 1. Inbox sync health           | 3   | none       | pending | No (first task)                                                  |
| 1.2  | 1. Inbox sync health           | 3   | 1.1        | pending | No                                                               |
| 2.1  | 2. Queued changes              | 3   | 1.1        | pending | With 1.2 and 3.x. Not with 1.1 (`poller.rs`, `dto.rs`)           |
| 2.2  | 2. Queued changes              | 3   | 1.2, 2.1   | pending | No (`inbox-store.ts`, `github-errors.ts`)                        |
| 3.1  | 3. Offline and rate-limit      | 3   | 1.2        | pending | With 2.1. Not with 2.2 or 3.2 (`conversation-pane.tsx`, catalog) |
| 3.2  | 3. Offline and rate-limit      | 3   | 3.1        | pending | With 2.1                                                         |
| 4.1  | 4. Row actions                 | 4   | PR 3       | pending | Not with 4.2 (`bulk-action-bar.tsx`, `conversation-header.tsx`)  |
| 4.2  | 4. Row actions                 | 4   | 4.1        | pending | With 5.1 and 6.3                                                 |
| 5.1  | 5. Delete merged branches      | 4   | PR 3       | pending | With 4.x and 6.3                                                 |
| 5.2  | 5. Delete merged branches      | 4   | 5.1        | pending | Not with 5.3, 5.4, 6.1, 6.2 (`github-errors.ts`)                 |
| 5.3  | 5. Delete merged branches      | 4   | 5.2        | pending | Not with 5.2 (run store)                                         |
| 5.4  | 5. Delete merged branches      | 4   | 5.1        | pending | Not with 5.2 (`github-errors.ts`)                                |
| 6.1  | 6. Sign-in, sign-out, settings | 4   | PR 3       | pending | Not with 6.2 or 5.x webview tasks (`github-errors.ts`)           |
| 6.2  | 6. Sign-in, sign-out, settings | 4   | PR 3       | pending | Not with 6.1 (`github-errors.ts`)                                |
| 6.3  | 6. Sign-in, sign-out, settings | 4   | PR 3       | pending | With every other task                                            |

## Pull requests

| PR  | Branch               | Base                          | Phases |
| --- | -------------------- | ----------------------------- | ------ |
| 3   | `fix/error-handling` | `feat/delete-merged-branches` | 1 to 3 |
| 4   | `fix/error-screens`  | `fix/error-handling`          | 4 to 6 |

The PRs continue the `gh stack` of `docs/working/2026-12-10-auto-done.md` (PR 1 `feat/auto-done`, PR 2 `feat/delete-merged-branches`). PR 3 already holds `docs/error-handling.md`. Create `fix/error-screens` on top of `fix/error-handling` with `gh stack` once phase 3 is done. Fixes to phases 1 to 3 go on `fix/error-handling`, then `gh stack rebase`.

## Rules for every task

- **Docs in the same commit.** Each built decision updates `docs/error-handling.md` (its rules, the "Where failures show" table) and removes the matching line from its "Known gaps" in the same commit. The task says which gap it closes. Write the doc as current state (reference-doc rules), not as a change log.
- **Copy** lives in the catalog, `src/components/feedback/github-errors.ts` (`describeGithubError` and the `describe…` helpers). Components never hold error text. Load the `ui-copy` skill before writing any string; the strings below are approved by the owner and are used exactly.
- **UI**: read `.claude/rules/ui.md` (especially "Errors") before touching `src/**/*.tsx` or `*.css`. Surfaces use `MessageBanner` and `MissingContent` (`src/components/feedback/`), Primer `InlineMessage`, and `AppBanners` (`src/components/app-shell/app-banners.tsx`).
- **Tests** follow AGENTS.md, "When a change needs a test". Rust test names start with `should_`. Each task's "Done when" names the tests that earn their place.
- **Checks** before each commit: `docs/development.md`, "Checks before a commit" (`pnpm test:rust`, `pnpm test`, typecheck, lint). `pnpm gen:types` after any DTO change; never edit `src/ipc/bindings/*.ts` by hand.
- **Mock mode** for every manual check (`pnpm dev:mock`, the scenario keys in `docs/development.md`). No agent can drive the app window; manual checks are the owner's.
- **This doc is never staged or committed by an agent.**

## Shared reference

### The model the decisions follow

- **Who started the work.** The app (sync, checks, auto-done), the user (a press), or a read the user waits on (conversation, PR checks). The only app-started queued action is auto-done. Opening a thread is the user reading it, so the read it sends is the user's action.
- **Surface by context** (Primer notification-messaging pattern, <https://primer.style/product/ui-patterns/notification-messaging/>, and `.claude/rules/ui.md`, "Errors"):
  - A field's own error: the field's validation message.
  - The result of the user's action outside a dialog: an `InlineMessage` next to the control.
  - The result of an action started in a dialog: a banner at the top of the dialog, dialog kept open. A modal (Primer `Dialog`) dims the window and makes everything behind it unreachable, app banners included, so a dialog repeats a cause the app banner states.
  - Something the app started, or a state that holds back the whole app: an app banner.
- **A reason is said once, at its widest scope.** Never one banner per action or per thread.
- **Copy pattern.** `<what happened>. <what the reader can do>`. "Couldn't …" when something outside the app got in the way, "Can't … while …" when the app holds the action back. Auto-done's own messages name Auto-done. No "on GitHub" in banner copy. The message says who retries.
- **Realistic triggers only.** A case is handled only when an ordinary user on a supported platform hits it in normal use. Cut cases stay cut; don't add guards for them.

### Sync failure states (phase 1)

Today `Failure` in `src-tauri/src/sync/poller.rs` is `Offline`, `RateLimited(DateTime<Utc>)`, `Unauthorized`, `Other`, `Stopped`. `AuthError::Storage` maps to `Failure::Other` (`poller.rs`, near line 272). The webview reads `SyncStatus { last_updated_at, state: SyncState }` (`src-tauri/src/dto.rs`, `SyncState` is `Idle`, `Syncing`, `Offline`, `RateLimited { resume_at }`) through the `sync-status` event and `useSyncStore`. A failed sync waits longer after each failure, up to 5 minutes (`docs/adr/2026-12-07-sync-timing-and-retries.md`).

Decided states:

| State              | When                                                                                                                                                                                                                            | App banner                                                                                                                                                                                                                                                                          | Retry                                                                                                                                                                               |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Failing            | Two failed syncs in a row for a reason other than offline, a rate limit, or the saved sign-in (about 3 minutes with the 1- and 2-minute backoff). A failed first sync after sign-in counts at once, because the inbox is empty. | Warning (yellow), not dismissible, no button: "Couldn't update your inbox. GitThreads will try again at 3:42 PM." The time is the next sync. Stays yellow even when the inbox is empty, since the app retries by itself.                                                            | The sync's own backoff. The toolbar's Refresh also runs a sync. Clears on the next good sync.                                                                                       |
| Sign-in unreadable | The saved sign-in can't be read (`AuthError::Storage`). Realistic trigger: macOS only. After an update the user pressed "Allow" on the Keychain prompt, which grants one read; a later prompt was denied or closed.             | "Couldn't read your GitHub sign-in. Press Try again, then choose Always Allow when macOS asks." with one Try again (default variant, no press limit) that runs a sync. Warning (yellow) while the inbox is on screen; critical (red) when no sync has ever worked. macOS-only copy. | None on its own: every request reads the store and would bring the prompt back. Only Try again (or Refresh) retries. When a sync works, the banner goes and the paused queue sends. |

- The failing and sign-in banners cover queued changes and auto-done: phase 2's notices stay hidden while either shows, so two banners never compete.
- No separate "last updated" time. The banner is what says the list is stale.
- The conversation pane shows nothing of its own for the sign-in cause (the banner above states it).
- Background: Apple's Keychain help (<https://support.apple.com/guide/mac-help/kychn002/mac>, read 2026-12-12) says "Allow" grants access "this time only. You are asked again the next time the app needs the password." Releases are ad-hoc signed (`docs/platform-notes.md`), so each update asks again. At launch, `load_session` (`src-tauri/src/auth/session.rs`) reads the store, and any failure there opens the sign-in screen, so this state arises only after a successful launch.

### Queued changes (phase 2)

Today (`src-tauri/src/actions.rs`, `ActionQueue::send_one` and `refuse`; `src/store/inbox-store.ts`, `onActionsFailed` and `FAILURE_MESSAGES`): offline, a rate limit, or a sign-in problem pauses the queue (`Pause`). A not found, access denied, server error, or bad response is a refusal: the row is deleted, the thread lists again, and `actions-failed` (`ACTIONS_FAILED_EVENT`) raises the list's red banner, once per thread. `action_queue::set_wanted(conn, thread_id, Wanted::Done, now)` (`src-tauri/src/db/action_queue.rs`) writes rows; auto-done queues through `auto_done::apply` (`src-tauri/src/sync/auto_done.rs`). Threads queued as Done are hidden by `threads::list_for_ui` and left out of alerts by `threads::alert_rows` and `attention_events::alert_keys`.

Decided, for every queued action (Mark as done, Mark as read and the read on open, Mark as unread, Unsubscribe, Subscribe, and auto-done's Done):

- **Offline, a rate limit, signed out, or the sign-in unreadable:** unchanged. The queue pauses and the screen keeps the change.
- **Thread gone (not found):** the row is dropped quietly, no message. GitHub no longer has the thread, so the next sync won't list it.
- **GitHub server trouble, and any refusal GitHub doesn't document for these endpoints (access denied, a bad response):** the screen keeps the change, and the row is sent again on each poll tick until it works. No separate timer, so retries follow the sync's backoff (at least 60 s, up to 5 minutes). No retry limit. Finding (GitHub REST docs, notifications, read 2026-12-11): "Mark a thread as done" lists only `204`; "Mark a thread as read" and both subscription endpoints list `403` without saying when.
- **A failure counts only on a tick whose sync worked.** While the sync fails, nothing counts and the phase 1 banner covers it.
- **After two more such ticks (about 2 minutes),** one dismissible warning shows, with the time of the next sync:
  - The user's actions, one kind: "Couldn't mark threads as done. GitThreads will try again at 3:42 PM." (verb per action: mark threads as read, mark threads as unread, unsubscribe from threads, subscribe to threads; match the existing verbs in `FAILURE_MESSAGES`).
  - Auto-done only: "Auto-done couldn't mark threads as done. GitThreads will try again at 3:42 PM."
  - Mixed kinds, or auto-done failing together with the user's actions: "Couldn't update threads. GitThreads will try again at 3:42 PM."
  - It shows where the list's failure banner shows today. It goes when the retries succeed.
- **Auto-done is separate from Mark as done.** The queue records which Done rows auto-done started (new `action_queue` column). Auto-done's threads stay hidden until the notice shows; then they return to the list through the held-update path (`incoming` in `src/store/inbox-store.ts`, so rows don't shift under a reader), and leave the same way when a retry works. Alerts stay off for them.
- **No githubstatus.com** lookup or link.
- The red "Couldn't … Try again later." banner (`FAILURE_MESSAGES`, `onActionsFailed`) is removed.

### Offline and rate-limit gating (phase 3)

Today `runTriageAction` (`src/inbox/run-triage-action.ts`) does nothing offline, and row, toolbar, and pane buttons are `aria-disabled` with "Unavailable offline" (`unavailableReason` in `src/components/thread-list/thread-list.tsx` and `src/components/conversation/conversation-pane.tsx`; also `src/components/app-shell/sync-control.tsx`). During a rate limit, Done, Read, Subscribe, and Unsubscribe stay available and queue. Delete branch stays available during a rate limit and the failed press counts toward its three.

Decided:

- **Available offline and rate limited:** Bookmark, Unbookmark, Mark as unread. None reaches GitHub (GitHub's API has no Mark as unread).
- **Unavailable (`aria-disabled`) offline and while rate limited, before any press:** Done, Read, Subscribe, Unsubscribe, Delete branch, Replace token (Settings). Reason: GitHub's Done and Read cover the whole thread, and while offline or rate limited the app can't see new activity (the sync is paused too), so a Done sent later could hide a comment the user never saw. A press never fails or spends a try for these reasons. Changes queued before the pause still send afterward.
- **Delete merged branches is the exception:** its toolbar button stays available and its dialog gates (phase 5).
- **The reason goes in the button's tooltip only** (Primer `description` tooltip, read on hover and focus and by screen readers), because the app banner states offline or the rate limit for the whole window. Text: offline "Unavailable offline" (today's); rate limit "Unavailable until 3:42 PM" (the reset time the app banner shows).
- **Read on reconnect.** A thread opened while offline is marked read when the app reconnects, if it is still open. The conversation refreshes on reconnect, so the user is reading its latest content when the read goes out.

### Row actions (phase 4)

Today a row's hover and focus actions (`actionsFor` and `RowActions` in `src/components/thread-list/row-actions.tsx`) are Mark as done, Mark as read or Mark as unread, Bookmark or Remove bookmark, and Subscribe or Unsubscribe, each with its key hint. A done, bookmarked thread listed only in Bookmarked offers only Remove bookmark. No row offers Open on GitHub; the `o` key opens the highlighted row. `docs/behavior.md` (CI notifications) mentions a row action that doesn't exist.

Decided, at most four buttons per row:

- Rows that aren't done: Mark as done, Mark as read or Mark as unread, Bookmark or Remove bookmark, then a "More actions" (…) icon button. Its menu: Subscribe or Unsubscribe (with the `m` or `Shift+M` hint) and Open on GitHub (`o` hint), which opens that row's thread like the key.
- A done, bookmarked thread in Bookmarked: Remove bookmark and a direct Open on GitHub icon button, no menu.
- Offline or rate limited: Subscribe or Unsubscribe in the menu is unavailable with the phase 3 tooltip text. The … button, Bookmark, Mark as unread, and Open on GitHub stay usable.
- **One external-link icon.** `OPENS_BROWSER_ICON` (used by `MessageBanner` and `MissingContent`) is the only source. The pane header's icon button (`src/components/conversation/conversation-header.tsx`) and the "More bulk actions" menu item (`src/components/thread-list/bulk-action-bar.tsx`) import `LinkExternalIcon` directly today; they, the row's new menu item and icon button, and phase 5's results-table button take `OPENS_BROWSER_ICON`. If the row menu item and the bulk menu item end up identical, share one Open on GitHub menu item component.
- **Open-link fallback removed.** The app requires a configured browser, so a link that fails to open has no realistic trigger. Remove `LinkFailureBanner` (`src/components/conversation/link-failure-banner.tsx` and its test), `linkFailure` in `src/store/view-store.ts`, `showOpenFailure` in `src/components/conversation/open-on-github.ts` and its callers, `OpenLinkFallback` (`src/components/sign-in/open-link-fallback.tsx`, used by the sign-in and out-of-date screens), and the `mock_open_link_fails` mock switch (`src-tauri/src/config.rs`, `src-tauri/src/github/mod.rs`, `src-tauri/src/commands/links.rs`, and `docs/development.md` if it lists it). `.claude/rules/ui.md` ("Three banner levels") lists "a link that failed to open" first in a pane's banner order; remove it there too.

### Delete merged branches (phase 5)

Today: `delete_merged_branches(env, thread_ids)` in `src-tauri/src/conversation/delete_branch.rs` runs each id through `delete_branch` and returns `DeleteBranchesSummary { deleted, already_gone, refused: Vec<RefusedBranch { thread_id, reason }>, stopped: Option<ConversationError>, not_tried }`. `stops_the_run` stops only on `Offline`, `RateLimited`, `SessionEnded`. `request_reason` writes reasons for the rest. The webview hook `src/components/thread-list/use-delete-merged-branches.ts` holds the run state in the component (`confirming`, `running`, `blocked`, `result`, `inViewRef`), `src/components/thread-list/delete-merged-branches.tsx` holds the dialog (`CONFIRM_DELETE` is its red button), and `DeleteMergedBranchesResult` shows results in a panel under the toolbar (`src/components/thread-list/thread-list-toolbar.tsx`). `describeDeleteMergedBranchesStop` is in the catalog.

**The run (Rust):**

- **Stops** on offline, a rate limit, a session that ended (unchanged), a GitHub server error, any other non-transient HTTP error (`ConversationError::Other` with `REASON_GENERIC`), and the sign-in unreadable. The pull request that hit it and the rest come back as not tried.
- The sign-in cause must reach the run as its own `ConversationError` kind, not as `Other`. Today `auth_error` (`src-tauri/src/conversation/fetch.rs`) turns `AuthError::Storage` into `other(REASON_CREDENTIAL)`. Task 1.1 adds the kind (keeping today's per-pull-request reason); task 5.1 makes the run stop on it and removes `REASON_CREDENTIAL`.
- **Cut from `request_reason`** (unreachable): `NotFound` ("The pull request wasn't found."; GitHub's `NOT_FOUND` becomes `RequestError::NotFound`, which `map_error` already reads as the branch being gone), `Forbidden` ("GitHub denied access.") and `Restricted` ("The organization hasn't approved the app."; `map_error` sends every `Forbidden` and typed GraphQL error to `GithubDenied` first). Make those arms `unreachable!`, or restructure so they can't be constructed here.
- **`ConversationError::Gone`** (the thread left the inbox mid-run): the pull request is skipped with no result line.
- **1-second pause between deletes.** GitHub's REST best practices (read 2026-12-12): "pause at least 1 second between mutative requests and avoid concurrent requests"; content-creating requests are capped at 80 a minute. A secondary limit already reads as a rate limit (`src-tauri/src/github/limits.rs`), which stops the run.
- **Org-blocked refusal.** Trigger: the user signed in with "Sign in with GitHub", and the branch is in a public repository of an organization with OAuth app access restrictions (on by default for new organizations; GitHub docs, <https://docs.github.com/en/organizations/managing-oauth-access-to-your-organizations-data/about-oauth-app-access-restrictions>, read 2026-12-12). Recognize it with the conversation fetch's detection (`RESTRICTION_MARKER` and the OAuth-only check in `src-tauri/src/conversation/fetch.rs`) and return a typed refusal carrying the organization's login, so the webview writes fixed text. Any other `GithubDenied` keeps GitHub's message, which names the rule. No up-front check: GitHub documents no field that says whether the app may delete there.
- **`RefusedBranch`** gains the repository owner, repository name, and branch name, for the results table. Store what a run learns as today (`store_branch_gone`, `store_not_deletable`).
- **Progress.** The run continues after the dialog closes and across views, so its progress reaches the webview per pull request (an event per finished pull request, or an equivalent), not only as the final summary.

**The dialog** (`src/components/thread-list/delete-merged-branches.tsx`). The confirmation copy (approved earlier) stays: title "Delete merged branches?", body "GitThreads deletes the branches of the merged pull requests in this list. Protected branches are **excluded**." then "Branches to delete: 12" then "You can restore a deleted branch from its pull request on GitHub.", buttons "Cancel" and the red "Delete merged branches". Every banner below sits at the top of the dialog body, above the scope text, as a section banner (`MessageBanner placement="section"`), with no action unless stated, not dismissible.

| Situation                                            | Top banner                                                                                                                                          | Below the scope and restore text                                                                                                                           | Footer                                                                                                                                                          |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Before a run, offline                                | Warning: "Can't delete branches while you're offline. Check your connection."                                                                       | "Branches to delete: N"                                                                                                                                    | Cancel; red button `aria-disabled`. Becomes available on reconnect, dialog still open.                                                                          |
| Before a run, rate limited                           | Warning: "Can't delete branches while GitHub's rate limit is reached. You can delete them after 3:42 PM."                                           | "Branches to delete: N"                                                                                                                                    | Same, available after the reset.                                                                                                                                |
| Running                                              | Info (blue): "Deleting merged branches…" (no count)                                                                                                 | "Branches to delete" hidden. A divider, then results so far: "Deleted: N", "Not deleted: N" with the table, "Remaining: N". The three add up to the total. | Close; red button with a spinner, `aria-disabled`.                                                                                                              |
| Every branch deleted (already-gone count as deleted) | none; results show, success is the app banner when closed                                                                                           | "Deleted: N"                                                                                                                                               | Close                                                                                                                                                           |
| Some not deleted                                     | Warning: "Couldn't delete 3 merged branches."                                                                                                       | "Deleted: N", "Not deleted: N" with the table                                                                                                              | Close only (these failures last)                                                                                                                                |
| Stopped by a server error                            | Warning: "Couldn't finish deleting merged branches. GitHub is having trouble."                                                                      | "Deleted: N", any "Not deleted: N" with the table, "Not tried: N"                                                                                          | Close; red button `aria-disabled` with a countdown in its label, "Delete merged branches (0:15)". When it ends, the button deletes the pull requests not tried. |
| Stopped offline or rate limited                      | The "Before a run" banners                                                                                                                          | Results, ending in "Not tried: N"                                                                                                                          | Red button `aria-disabled`, no countdown; available on reconnect or after the reset, then deletes the not tried.                                                |
| Stopped, sign-in unreadable                          | Warning: "Couldn't read your GitHub sign-in. To try again, press Delete merged branches and choose Always Allow when macOS asks." (macOS-only copy) | Results, ending in "Not tried: N"                                                                                                                          | Red button available at once, no countdown, no press limit; pressing it brings the macOS prompt back and deletes the not tried.                                 |

- **Server-error waits:** 15 s, then 30 s, then 1 minute for every later stop. The wait goes back to 15 s after a run that gets through without a server error, and on app restart. Nothing runs on its own, no press cap.
- **Results table** (replaces a flat "Not deleted" list): after "Not deleted: N", one small table per owner (organization or the user's account), the owner's name as its heading, owners in alphabetical order. Columns: "Pull request" (repository and title, such as "api · Fix login timeout"), "Branch", "Reason" (full sentence, wraps), and a last unheaded column with an Open on GitHub icon button (`OPENS_BROWSER_ICON`). No sorting. Primer DataTable (`@primer/react/experimental`) puts row actions in the last column.
- **Reasons** (in the catalog): protected at the fresh check "A branch protection rule or ruleset forbids deleting it." (today's); org-blocked "acme-org hasn't approved GitThreads. You can delete the branch on GitHub."; new commits and default branch keep today's reasons; any other refusal shows GitHub's message.
- Screen readers hear the start ("Deleting merged branches.") and the end, not every step.

**The toolbar button and the end of a run:**

- Confirm closes the dialog; the run continues in the background. No Stop. This departs on purpose from Primer's pattern of keeping a dialog open until its action completes: a run takes about 1 to 2 seconds per pull request, minutes for 100.
- While a run goes, the button keeps its label and its count badge becomes a small circle filling with the percentage done (custom SVG in Primer tokens; Primer has only `ProgressBar`). Its accessible name adds the progress: "Delete merged branches, 25% done." Pressing it reopens the dialog.
- The button opens the current run while it goes, or a stopped run with pull requests not tried. Otherwise it starts a new confirmation for what is deletable now, and hides when nothing is.
- **Run ends with the dialog open:** the results show there; no app banner.
- **Run ends with the dialog closed:** a dismissible app banner (`AppBanners`) in every view. Every branch deleted: success (green), "Deleted 20 merged branches." ("Deleted 1 merged branch."), no action. Some not deleted, or stopped: warning (yellow), with the dialog's top-banner copy and a "Show details" button that opens the results dialog from any view. After dismissal, a finished run's results are gone.
- **Exception, stopped because the sign-in can't be read, dialog closed:** no end-of-run banner. The sign-in banner (phase 1) states the cause once, at its widest scope; it shows at once when the run stops, without waiting for the next sync. Its Try again brings the macOS prompt back. The pull requests not tried stay in the button's count, and the button reopens the stopped run, whose red button deletes the rest. With the dialog open, the dialog's own banner shows as in the table above.
- When a run finishes, the circle fills to 100% and the button returns to its count badge, or hides when nothing is deletable. If focus was on the button when it hides, focus moves to the app banner (the focus move reads it, so it isn't announced twice); otherwise focus stays.
- The end banner is announced once without interrupting.
- The results panel under the toolbar (`DeleteMergedBranchesResult`) is removed. The user leaving Your PRs no longer drops the result (`inViewRef` goes).

**Single Delete branch** (`src/components/conversation/delete-branch-banner.tsx`, `describeDeleteBranchFailure` in the catalog): the org-blocked refusal shows "Couldn't delete the branch. acme-org hasn't approved GitThreads. You can delete the branch on GitHub." with Open on GitHub and no retry. The box's "View pull request on GitHub" becomes "Open on GitHub" in every case (it already uses `ExternalButton`, `src/components/external-button.tsx`).

### Sign-in, sign-out, and settings (phase 6)

**Sign-in.** Today token sign-in (`sign_in_error` in `src-tauri/src/auth/token.rs`, `errorText` in `src/components/sign-in/token-panel.tsx`) and "Sign in with GitHub" (`failureText` in `src/components/sign-in/device-panel.tsx`) show failures as a critical `InlineMessage` between the field and the button. Rate limit: "GitHub rate limit reached. Try again later." with no time (`RequestError::RateLimited` carries `resume_at`, unused), Sign in stays pressable. Server trouble or another unexpected answer: GitHub's raw message or a bare HTTP status. `failure_for` in `src-tauri/src/commands/device_sign_in.rs` maps every `SignInError::Network` from the account check, including a rate limit and server trouble, to `DeviceSignInFailure::Network`. The token panel shows on the sign-in screen (`src/components/sign-in/sign-in-screen.tsx`, no app banner) and in Settings › Replace token (`src/components/settings/replace-token-form.tsx`, inside the app shell).

- A refused token (wrong scopes, expired, mistyped): unchanged, the field's validation message.
- Rate limit, sign-in screen: warning `InlineMessage`, "Can't sign in while GitHub's rate limit is reached. You can sign in after 3:42 PM." The button is `aria-disabled` until then and linked to the message by `aria-describedby`.
- Server trouble or any other unexpected answer: critical `InlineMessage`, "Couldn't sign in. GitHub is having trouble. Try again in a few minutes."
- "Sign in with GitHub" tells a rate limit and server trouble apart from offline and uses the two messages above.
- Offline: unchanged ("Couldn't reach GitHub. Check your connection and try again.").
- Replace token: unavailable offline and rate limited with the phase 3 tooltip (built in 3.1). On server trouble: "Couldn't replace the token. GitHub is having trouble. Try again in a few minutes."

**Sign-out dialog.** Today Sign out in the account menu (`handleSignOut`, `src/components/nav-tree/account-menu.tsx`) signs out at once with nothing queued; otherwise the "Sign out" dialog (`src/components/dialogs/sign-out-dialog.tsx`) sends the queue (`send_queued_actions` in `src-tauri/src/commands/inbox.rs`, `ActionQueue::send_all` in `src-tauri/src/actions.rs`, 10 s timeout) with a spinner and Cancel. With changes left, the body shows plain text, "Couldn't send some changes to GitHub. If you sign out now, GitHub won't get them.", and the footer red "Sign out anyway" and green "Try again" (focused). Sign-out deletes the queue (`action_queue::delete_all` in `sign_out`, `src-tauri/src/auth/session.rs`).

- The message becomes a warning banner at the top of the dialog body. Try again is the default (gray) variant in every case.
- Copy and Try again by cause; "If you sign out now, your unsent changes will be lost." is its own paragraph in the banner every time:
  - Offline: "Can't send your recent changes while you're offline." Try again `aria-disabled` until reconnect.
  - Rate limit: "Can't send your recent changes while GitHub's rate limit is reached. You can send them after 3:42 PM." Try again `aria-disabled` until then.
  - Sign-in unreadable: "Couldn't read your GitHub sign-in. Press Try again, then choose Always Allow when macOS asks." Try again works at once.
  - GitHub trouble or the timeout: "Couldn't send some changes to GitHub." Try again works at once.
- `send_queued_actions` must return the cause the queue paused or stopped on.

**Auto-done and Desktop alerts switches.** Today `AutoDoneSettings` (`src/components/settings/auto-done-settings.tsx`) and `AlertSettings` (`src/components/settings/alert-settings.tsx`) flip a switch only after its save succeeds; a failed save leaves it unchanged with no message (the rejected promise goes unhandled).

- Failed save: the switch stays as it was, and a critical `InlineMessage` shows under that switch's row: "Couldn't save this setting. Free up disk space on your computer, then try the switch again." It goes when a later save works. No Try again button: pressing the switch is the retry.
- Failed load: no change (only a damaged database causes it, which breaks the whole app).

### Closed with no change

These were reviewed and need no code. Don't add handling for them.

- A session that ends mid-run: the sign-in screen takes over (app-wide rule). Local data stays, so after signing in the button counts what is left.
- New commits after merge, or the default branch, found at the fresh check: a data-loss check that stays, shown as a reason under "Not deleted".
- Saving what a run learned fails (`store_branch_gone`, `store_not_deletable` swallow errors): a full disk or damaged database also fails the sync, which shows the failing banner; the next branch check corrects the row.
- Branch check failures (`run_branch_check` in `src-tauri/src/sync/branch_check.rs`): app-started work, fails quietly and retries.
- An older backup without auto-done rules: keeps the local switches (`#[serde(default)]` in `src-tauri/src/backup/import.rs`), no message.
- A browser that won't open: out of scope; the fallback is removed (phase 4).
- The `runningRef` guard in `use-delete-merged-branches.ts`: probably unreachable, kept because it's cheap (it may move with the run store in 5.2).

## Phase 1: Inbox sync health (PR 3)

### Task 1.1: Sync failure states and the sign-in error kind

- **Goal:** the sync reports the two new states in "Sync failure states", and the sign-in cause is its own error kind everywhere a request reads the store.
- **Files:**
  - `src-tauri/src/sync/poller.rs`: a `Failure` variant for `AuthError::Storage` instead of `Failure::Other`. Count consecutive `Other` failures; report Failing on the second (on the first when no sync has ever succeeded). On the sign-in cause, stop automatic retries until a sync is asked for (Refresh, or the banner's Try again).
  - `src-tauri/src/dto.rs`: `SyncState` gains the two states, each with what the banner needs (the next sync time for Failing). Then `pnpm gen:types`.
  - `src-tauri/src/conversation/fetch.rs`: `auth_error` maps `AuthError::Storage` to a new `ConversationError` kind instead of `other(REASON_CREDENTIAL)`. Every match on `ConversationError` handles the new kind. So PR 3 stands alone, a Delete merged branches run keeps today's behavior for it: `request_reason` in `delete_branch.rs` returns `REASON_CREDENTIAL` for the new kind (move the constant there), and `stops_the_run` doesn't stop on it yet. Task 5.1 makes the run stop and removes the constant. The webview's handling of `ConversationError` kinds (the catalog in `src/components/feedback/github-errors.ts`, and any exhaustive switch on `kind`) covers the new kind so typecheck passes.
  - `src-tauri/src/actions.rs`: the queue keeps pausing on the sign-in cause (it maps `AuthError::Storage` to `Pause::SignIn` today). Check that a good sync after Try again wakes it.
- **Depends on:** none.
- **Done when:** Rust tests cover: two failed syncs report Failing and one doesn't; a failed first sync reports Failing at once; a good sync clears it; the sign-in cause reports its state and the poller doesn't retry on its own until asked; `auth_error` maps storage to the new kind.

### Task 1.2: The failing and sign-in app banners

- **Goal:** `AppBanners` shows the two banners from "Sync failure states", with their copy from the catalog.
- **Files:** `src/components/app-shell/app-banners.tsx` (and its test), `src/store/` sync store if it needs the new fields, `src/components/feedback/github-errors.ts` (copy), the command the toolbar's Refresh calls (`refresh_inbox` in `src-tauri/src/commands/inbox.rs`, `src/components/app-shell/sync-control.tsx`) for Try again. The conversation pane (`src/components/conversation/conversation-pane.tsx`, `useGithubFetch` in `src/hooks/use-github-fetch.ts`) treats the sign-in kind as stated above and shows nothing of its own.
- **Docs:** `docs/error-handling.md`: the sync rows of "Rules" and "Where failures show", "Fixable by the user" in "The model" (the sign-in example now has its own banner), and "A failure the user may fix offers Try again at once, with a limit of three presses" in "Rules" (the sign-in banner's Try again has no limit, since nothing would replace it); close the gaps "A sync that fails for a reason other than offline or a rate limit shows nothing…" and "A locked credential store gets three treatments…".
- **Depends on:** 1.1.
- **Done when:** a component test shows the failing banner's text and next time, the sign-in banner yellow with an inbox and red without one, its Try again running a sync, and both clearing on a good sync. Owner check in mock mode with a scenario that fails the sync (add a mock control if none fails it with a server error).

## Phase 2: Queued changes (PR 3)

### Task 2.1: Queue retries, origin, and failure state in Rust

- **Goal:** the queue follows "Queued changes": not found drops quietly, server trouble and undocumented refusals retry with each tick, failures count only on good-sync ticks, and the queue reports when its notice should show and for which kinds.
- **Files:**
  - A new migration after `src-tauri/src/db/migrations/0008_head_branch_deletable.sql` adding the origin column to `action_queue` (existing rows are the user's). Read `.claude/rules/db.md` first; update `src-tauri/src/db/schema_snapshot.sql`.
  - `src-tauri/src/db/action_queue.rs` (`set_wanted` takes the origin), `src-tauri/src/sync/auto_done.rs` (`apply` sets it).
  - `src-tauri/src/actions.rs`: replace the refusal path (`refuse`, `Refusal`, `ACTIONS_FAILED_EVENT`, `ActionsFailed`) with retry-on-tick and a failing state per kind and origin. The poller wakes the queue each tick and tells it whether the sync worked (`src-tauri/src/sync/poller.rs`, which already calls `self.shared.action_wake.notify_one()`).
  - `src-tauri/src/db/threads.rs`: `list_for_ui` and `unread_item_count` list an auto-done thread again once its notice shows, until the Done succeeds. `alert_rows` and `attention_events::alert_keys` keep them out of alerts.
  - `src-tauri/src/dto.rs`, `src/ipc/events.ts`: the event that replaces `actions-failed`. Then `pnpm gen:types`.
- **Depends on:** 1.1.
- **Done when:** Rust tests cover: a not found drops the row with no event; a server error keeps the row and resends on the next tick; a tick whose sync failed doesn't count; the notice state after two counted ticks; auto-done and user rows reported apart; an auto-done thread listed again once failing and hidden again after success, with no alert either way.

### Task 2.2: The queued-change notice

- **Goal:** one dismissible warning, per "Queued changes", replaces the red banner per thread.
- **Files:** `src/store/inbox-store.ts` (remove `FAILURE_MESSAGES` and the `onActionsFailed` handler; returning and leaving auto-done threads go through `incoming`), the list's banner slot where the failure banner shows today (`src/components/thread-list/`), `src/components/feedback/github-errors.ts` (copy).
- **Docs:** `docs/error-handling.md` "Queued actions" rewritten to the decided model, the "Auto-done Done, read on open" and "Triage actions" rows; close the gaps "A server error on a queued action is treated as a refusal…", "A refused queued action always says to try again later…", "A refused auto-done Done or read on open shows the list's failure banner…", "A bulk action refused for many threads shows and announces one banner per thread."
- **Depends on:** 1.2, 2.1.
- **Done when:** tests show the notice's three wordings, that it hides while a phase 1 banner shows, that it goes when the retries succeed, and that returning auto-done threads wait in `incoming` while a reader is in the list.

## Phase 3: Offline and rate-limit buttons (PR 3)

### Task 3.1: Availability and tooltips

- **Goal:** the buttons in "Offline and rate-limit gating" are available or unavailable as decided, with the tooltip text.
- **Files:** `src/inbox/run-triage-action.ts`, `src/components/thread-list/thread-list.tsx` (`unavailableReason`), `src/components/thread-list/row-actions.tsx`, `src/components/thread-list/bulk-action-bar.tsx`, `src/components/conversation/conversation-pane.tsx`, `src/components/app-shell/sync-control.tsx`, `src/components/conversation/delete-branch-banner.tsx` (unavailable before a press; a press never spends a try for these reasons), `src/components/settings/replace-token-form.tsx`. Rate-limit time from `useShownRateLimit` (used by `AppBanners`).
- **Docs:** `.claude/rules/ui.md` ("Errors", "Offer one action at most…": the "Never put that reason only in a tooltip" sentence gains the exception for offline and a rate limit, which the app banner states) and `docs/error-handling.md` ("The app never repeats an action…": same exception). Close the gap "Several controls give the offline or rate-limit reason only in a tooltip." Narrow the gap "Before a press, offline and a rate limit are handled differently…" to its Delete merged branches half; task 5.2 removes the rest.
- **Depends on:** 1.2.
- **Done when:** tests show Bookmark, Unbookmark, and Mark as unread running offline; Done, Read, Subscribe, Unsubscribe, and Delete branch unavailable offline and while rate limited with the right tooltip; a Delete branch press count unchanged by either.

### Task 3.2: Read on reconnect

- **Goal:** a thread opened offline is marked read when the app reconnects, if it is still open.
- **Files:** `src/components/conversation/conversation-pane.tsx` (the read on open, `runTriageAction('read', …, { announce: false })` near line 132).
- **Docs:** close the gap "Offline, the app blocks every triage action… A thread opened offline is not marked read after the app reconnects." (3.1 covers its first half; remove the line here).
- **Depends on:** 3.1.
- **Done when:** a test opens a thread offline, reconnects, and sees one read sent; a thread closed before reconnecting sends none.

## Phase 4: Row actions and Open on GitHub (PR 4)

### Task 4.1: More actions menu and one external-link icon

- **Goal:** rows follow "Row actions"; every Open on GitHub uses `OPENS_BROWSER_ICON`.
- **Files:** `src/components/thread-list/row-actions.tsx` (`actionsFor`, `RowActions`), `src/components/thread-list/bulk-action-bar.tsx`, `src/components/conversation/conversation-header.tsx`, a shared Open on GitHub menu item if the two menu items match. `docs/behavior.md` (CI notifications: the row action now exists in the … menu).
- **Depends on:** PR 3.
- **Done when:** a test shows the four buttons on a normal row, the menu's items and key hints, the done-bookmarked row's direct icon button, Subscribe unavailable offline in the menu, and Open on GitHub opening the row's thread.

### Task 4.2: Remove the open-link fallback

- **Goal:** the pieces listed under "Open-link fallback removed" are gone, and Open on GitHub simply opens the link.
- **Files:** as listed in "Row actions", plus the sign-in and out-of-date screens that render `OpenLinkFallback`.
- **Docs:** `docs/error-handling.md` "Where failures show" (remove the Open on GitHub row), `.claude/rules/ui.md` ("Three banner levels" order), `docs/development.md` (the mock switch, if listed). Close the gap "Open on GitHub from a list row shows its failure in the conversation pane…".
- **Depends on:** 4.1.
- **Done when:** checks pass, `rg -n 'LinkFailureBanner|linkFailure|showOpenFailure|OpenLinkFallback|mock_open_link_fails'` finds nothing.

## Phase 5: Delete branch and Delete merged branches (PR 4)

### Task 5.1: The run in Rust

- **Goal:** the run follows "The run (Rust)" in "Delete merged branches".
- **Files:** `src-tauri/src/conversation/delete_branch.rs` (`stops_the_run`, `request_reason`, `delete_merged_branches`, `map_error`, `RefusedBranch`), `src-tauri/src/conversation/fetch.rs` (reuse the restriction detection), `src-tauri/src/commands/conversation.rs` (progress), `src-tauri/src/dto.rs`, mock-server shapes if the refusal needs one (`mock-server/src/handlers/graphql-shapes.ts`). Then `pnpm gen:types`.
- **Depends on:** PR 3 (the sign-in error kind from 1.1).
- **Done when:** tests against the mock server cover: a server error stops the run with the rest not tried; a generic HTTP error does the same; the sign-in kind stops it; `Gone` skips with no result; the 1-second pause (with the test clock, not a real wait); the org-blocked refusal typed with the org login; `RefusedBranch` carrying owner, repository, and branch; progress reported per pull request.

### Task 5.2: Run store and dialog

- **Goal:** the run lives outside the Your PRs component so it survives leaving the view, and the dialog shows every state in the table under "The dialog".
- **Files:** `src/components/thread-list/use-delete-merged-branches.ts` (becomes or feeds a store in `src/store/`), `src/components/thread-list/delete-merged-branches.tsx`, the results table (new component beside it, Primer DataTable), `src/components/feedback/github-errors.ts` (all the dialog's copy and reasons; replaces `describeDeleteMergedBranchesStop`), `src/components/thread-list/thread-list-toolbar.tsx` (remove `DeleteMergedBranchesResult`).
- **Docs:** `docs/error-handling.md` "Where failures show" (the Delete merged branches row) and "The app never repeats an action…" (the countdown and no press cap for a bulk run). Close the gap "Delete merged branches writes its failure reasons apart from the copy catalog, and a server error gets no wait or press limit…", and remove what is left of "Before a press, offline and a rate limit are handled differently…" (its Delete merged branches half).
- **Depends on:** 5.1.
- **Done when:** tests show each dialog state's banner and footer, the 15 s / 30 s / 1 min waits and the reset after a clean run, the table grouped by owner in alphabetical order, and a run continuing after the user leaves Your PRs.

### Task 5.3: Toolbar progress and the end banner

- **Goal:** the button and app banner follow "The toolbar button and the end of a run".
- **Files:** `src/components/thread-list/thread-list-toolbar.tsx`, a small progress-circle component (`src/components/`), `src/components/app-shell/app-banners.tsx` (the end banner and Show details), the run store from 5.2. Load the `web-accessibility` skill for the focus move and announcements.
- **Depends on:** 5.2.
- **Done when:** tests show the accessible name with the percentage, the button opening the running or stopped run, the green and yellow end banners only when the dialog is closed, a sign-in stop with the dialog closed showing only the sign-in banner (raised at once, with no end-of-run banner), Show details reopening the results from another view, and focus moving to the banner when the focused button hides.

### Task 5.4: Single Delete branch box

- **Goal:** the box shows the org-blocked copy and the "Open on GitHub" label, per "Single Delete branch".
- **Files:** `src/components/conversation/delete-branch-banner.tsx`, `describeDeleteBranchFailure` in `src/components/feedback/github-errors.ts`, `src-tauri/src/conversation/delete_branch.rs` if 5.1's typed refusal needs wiring into the single path.
- **Docs:** `docs/error-handling.md` "Errors carry fixed text…" (the org-blocked refusal is fixed text; other refusals keep GitHub's message).
- **Depends on:** 5.1.
- **Done when:** a test shows the org-blocked text with Open on GitHub and no retry, and the new label.

## Phase 6: Sign-in, sign-out, and settings messages (PR 4)

### Task 6.1: Sign-in and Replace token copy

- **Goal:** sign-in failures follow "Sign-in".
- **Files:** `src-tauri/src/auth/token.rs` (`sign_in_error` returns typed kinds, never a response body), `src-tauri/src/commands/device_sign_in.rs` (`failure_for` splits rate limit and server trouble from `Network`), `src/components/sign-in/token-panel.tsx`, `src/components/sign-in/device-panel.tsx`, `src/components/settings/replace-token-form.tsx`, the catalog.
- **Docs:** `docs/error-handling.md` "Where failures show" (sign-in row). Close the gap "Sign-in names a rate limit without the reset time, and can show GitHub's raw message or a bare HTTP status."
- **Depends on:** PR 3.
- **Done when:** tests show the rate-limit message with the time and the button disabled until then, the server-trouble message for a 5xx and an unexpected answer on both panels, offline unchanged, and Replace token's server message.

### Task 6.2: Sign-out dialog

- **Goal:** the dialog follows "Sign-out dialog".
- **Files:** `src/components/dialogs/sign-out-dialog.tsx`, `src-tauri/src/commands/inbox.rs` (`send_queued_actions` returns the cause), `src-tauri/src/actions.rs` (`send_all`), the catalog.
- **Docs:** `docs/error-handling.md` "Where failures show" (sign-out row: a banner in the dialog). Close the gap "The sign-out dialog's Try again is green."
- **Depends on:** PR 3.
- **Done when:** tests show each cause's banner, the consequence paragraph, Try again gray, disabled offline and until the reset, and working at once for the sign-in and GitHub-trouble causes.

### Task 6.3: Settings switch save failure

- **Goal:** a failed save shows the message under that switch, per "Auto-done and Desktop alerts switches".
- **Files:** `src/components/settings/auto-done-settings.tsx`, `src/components/settings/alert-settings.tsx` (`RuleRow`), shared if both rows match.
- **Docs:** close the gap "The Auto-done and Desktop alerts switches say nothing when a save fails, and the page is blank when loading fails." (the load half is closed with no change; say so in the rules, not as a gap).
- **Depends on:** PR 3.
- **Done when:** a test shows the message after a rejected save, the switch unchanged, and the message gone after a later save works.

## Potential issues

- **Two banners for one stopped run.** With the dialog closed, a run stopped offline shows the offline app banner and the run's end banner (different copy, decided).
- **Org-blocked branches come back (accepted).** A branch refused because its organization hasn't approved GitThreads returns to the button's count after the next branch check (it recomputes `head_branch_deletable` from branch facts, `store_answers` in `src-tauri/src/sync/branch_check.rs`), and each run shows the same refusal. The owner accepted this; don't add tracking for it.
- **The sign-in state after Allow.** With one-time Allow, Try again succeeds and the next request asks again. The banner's copy tells the user to choose Always Allow, which ends it until the next update.
- **Queue rows with the new origin column** are persisted user data: the migration must keep every existing row (`.claude/rules/db.md`).
- **The run store** changes where Delete merged branches keeps state; the `runningRef` guard and `inViewRef` go with it.

## Mistakes and lessons learned

From the review that produced these decisions:

- An app-started action that reuses a path built for user actions inherits that path's error messages. Auto-done reused the action queue and with it the user-facing "Try again later" banner. Check what a reused path shows on failure.
- A design review drifts when proposals cover failures nobody can trigger. Check GitHub's docs and the code for a realistic trigger before proposing, and restate the full proposal after each change.
- Proposals stated UI facts that weren't checked ("beside the button" for a panel below the toolbar). Check where and how a control shows in the code before describing it.
- "Can I name a trigger?" is too weak a test. The test is whether an ordinary user on a supported platform hits it in normal use. Apply it before the first proposal.
- A finding raised in passing is not a decision. Record a new finding as "proposed, not yet discussed", then ask.
- A review rule applied without its context overrides decisions already made. Before moving an error to another surface, read the Primer pattern and the ADR behind the current one.
- Check how a flow starts and ends before designing its error states. The Delete merged branches run was first designed as watched in an open dialog; the owner wanted the dialog to close and the run to continue.
- A trigger needs checking against how the app reaches that state and what every button on a platform prompt does, not only the refusal. The locked-sign-in review first assumed Deny reaches the inbox (launch goes to sign-in instead), then that a successful launch means later reads succeed (macOS's default "Allow" is one-time). Trace the path from launch and read the platform's docs for each prompt button before proposing a cut.
- Security has no trade-offs here. A proposal that makes the app less secure in any way, however small, is not an option; say so plainly instead of weighing it. Keeping the token in memory for the session was rejected for that reason (full crash dumps on Fedora and Arch would capture it).
- In a proposal, name each surface by what the user sees and say how many messages show at once. Shorthand like "the sign-in bar" and an unstated second banner confused the owner.

## Links

- `docs/error-handling.md` (the reference these tasks update), `.claude/rules/ui.md` ("Errors"), `.claude/rules/db.md`.
- `docs/adr/2026-12-05-thread-error-states.md`, `docs/adr/2026-12-05-server-error-retries.md`, `docs/adr/2026-12-05-retry-limits.md`, `docs/adr/2026-12-05-error-banner-scope.md`, `docs/adr/2026-12-07-sync-timing-and-retries.md`, `docs/adr/2026-11-28-action-queue.md`, `docs/adr/2026-12-02-update-from-out-of-date-screen.md`.
- Primer: notification messaging <https://primer.style/product/ui-patterns/notification-messaging/>, degraded experiences <https://primer.style/product/ui-patterns/degraded-experiences/>.
- Skills: `ui-copy`, `ui-ux-design`, `web-accessibility`.
