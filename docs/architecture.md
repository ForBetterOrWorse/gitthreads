# GitThreads architecture

This doc covers which module owns what, how data flows between modules, the trust boundaries, and the rules that hold across files, with their reasons. It leaves out what a reader would see by opening the file: step-by-step logic, field lists, limits, and edge cases, which the code and its tests hold.

`docs/behavior/` describes what the app does in user terms, `docs/error-handling.md` who retries a failure and where it shows, `docs/fetch-strategy.md` when each request goes out, and `docs/platform-notes.md` the facts about webviews, operating systems, and Tauri that shape the code.

The Rust core owns everything that touches GitHub or the disk: the token, all HTTP, the SQLite database, background polling, classification, desktop alerts, and the dock badge. The React UI holds an inbox snapshot in Zustand stores, calls typed Tauri commands, and listens to events.

## Module map

Rust core, `src-tauri/src/`:

| Path                     | Owns                                                                                                                                                 |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `main.rs`, `lib.rs`      | Entry point (`--mcp` branches off before any Tauri code), builder, plugins, `setup`                                                                  |
| `config.rs`              | URLs, mock mode, the credential service, and file names                                                                                              |
| `storage.rs`             | Per-account paths, the active-account pointer, webview data store ids                                                                                |
| `dto.rs`                 | The types the UI sees                                                                                                                                |
| `github/`                | `GitHubClient`, REST and GraphQL calls, rate limits, the head branch rule, GraphQL query text                                                        |
| `auth/`                  | Token validation and scope check, credential stores, session and launch, OAuth refresh, device sign-in                                               |
| `db/`                    | SQLite connection, schema and migrations, one file of queries per table, and `rows.rs`, which makes inbox rows out of threads                        |
| `sync/`                  | The poll loop, merging listing pages, activity, branch, check status, and workflow wait checks, CI links, advisory and deployment lookups, Auto-done |
| `classify/`              | Attention categories for events and notifications                                                                                                    |
| `conversation/`          | Conversation fetch and cache, GraphQL to DTO, CI run matching, PR checks, thread details, HTML sanitizing, branch delete                             |
| `backup/`                | Backup file format, export, validation and merge                                                                                                     |
| `actions.rs`             | Action queue worker and local triage writes                                                                                                          |
| `alerts.rs`              | Desktop alert triggers, posting, clicks, the dock badge                                                                                              |
| `reminders.rs`           | The loop that makes reminders come due, raises their alerts, and removes opened ones                                                                 |
| `links.rs`               | GitHub page URLs for threads and event fragments                                                                                                     |
| `link_menu.rs`           | The right-click menu of a control that opens a page                                                                                                  |
| `timestamp.rs`           | The text formats for times in the database and the types the UI sees                                                                                 |
| `clipboard.rs`           | The system clipboard, held open while the app runs                                                                                                   |
| `news/`                  | GitHub's changelog and blog feeds: client, parsing, sanitizing, check loop                                                                           |
| `github_status/`         | GitHub's status page: client, parsing, check loop                                                                                                    |
| `diagnostics/`           | The diagnostic log (see "Diagnostic log")                                                                                                            |
| `app_update.rs`          | New versions: check loop, state, package folder, install at quit                                                                                     |
| `window.rs`, `tray.rs`   | The main window and its content webviews; the tray icon on Windows and Linux                                                                         |
| `webview_replacement.rs` | When the app replaces its webview to free memory, and what that freed                                                                                |
| `screen_lock.rs`         | Whether the screen is locked, one file per system                                                                                                    |
| `commands/`              | `#[tauri::command]` wrappers                                                                                                                         |
| `mcp/`                   | Read-only MCP server (see "Agent access")                                                                                                            |

UI, `src/`:

| Path              | Owns                                                                                                                              |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `app.tsx`         | The launch and session gate, alert click handling                                                                                 |
| `ipc/`            | Generated types (`bindings/`) and typed wrappers for commands and events                                                          |
| `store/`          | Zustand stores (see "UI state")                                                                                                   |
| `inbox/`, `news/` | Pure derivations from the stores' data, and the shared action runners                                                             |
| `hooks/`          | Keyboard shortcuts, focus helpers, and `useGithubFetch`, the shared rules for reading from GitHub                                 |
| `components/`     | Screens and components. `feedback/` holds the message components and the error catalog                                            |
| `keyboard/`       | The actions a key can run with their default keys, which keys the user can choose, and the reading of a key press as a key string |
| `release-page.ts` | The project's GitHub addresses, the only place they live                                                                          |

`mock-server/` fakes the GitHub endpoints the app calls. [Mock mode](development/mock-mode.md#mock-mode) explains how to use it.

## GitHub access

Only Rust calls GitHub, through one `GitHubClient` in `src-tauri/src/github/`. These rules are the security boundary for the token:

- **Origins.** The client attaches `Authorization` per request, and only when the URL's origin equals the configured API or GraphQL origin. A URL that comes from a GitHub response is reduced to path and query and rebuilt on the configured API origin (`rebase_url`). The OAuth origin never receives `Authorization`.
- **Request paths.** A REST request takes an `ApiPath`, not text, so a path built from text does not compile. A value in the path must be one plain segment: `..`, `/`, `?`, `#`, and `%` are refused, and a query value is percent-encoded. A next-page address from GitHub is rebased whole (see "Origins"). Some values come from stored rows, and a crafted one could otherwise turn a request into another, such as Done into a branch delete.
- **Transport.** Live mode is https only. The client follows redirects only within the same origin.
- **Secrets in output.** The app never logs the token, returns it to the webview, or puts it in an error. Every token is a `secrecy::SecretString`, which can't be serialized, so a token in a command result, an event, or a binding does not compile. Only the files listed in the test `should_expose_token_values_only_where_they_are_sent_or_stored` read the raw value (`docs/adr/2026-12-03-token-containment-guards.md`). Errors shown to the user carry fixed text, never a response body. The one exception is GitHub's own message when it refuses a branch delete, because it names the rule that blocked it. The debug-only line printed per request can carry a path, so it never reaches the log file, and release builds do not have it. In the webview, a pasted token lives only in `TokenPanel` component state, and ESLint rules keep it there.
- **Overrides.** Only debug builds with `GITTHREADS_MOCK=1` accept the `GITTHREADS_*` URL overrides, and only for loopback hosts. Release builds ignore every variable. Mock mode refuses real-shaped tokens.
- **Rate-limit gate.** Every caller of `GitHubClient` shares one gate, because GitHub's limit belongs to the token. A request during a hold fails without reaching GitHub. The gate publishes its resume time to the webview, so the app banner shows a limit any caller hit (`docs/adr/2026-12-05-retry-limits.md`).
- **Public sites use separate clients with no token.** The news and status clients send no `Authorization` header and import nothing from `auth` or `github`. They are not the GitHub API, so the rate-limit gate does not apply to them.

Response shapes observed from the live API are in the API notes, such as [Notification subjects](api-notes.md#3-notification-subjects) and [GraphQL conversations](api-notes.md#5-graphql-conversations).

## Storage and accounts

Each GitHub account has its own folder, database, credential, and webview data store (`docs/adr/2026-11-29-per-account-storage.md`, `docs/adr/2026-11-30-single-account-database.md`). `docs/development/local-data.md` lists the files.

- **Paths.** Every path is built from the numeric account id alone, so a folder name never comes from other input.
- **Pointer.** The `active-account` file names the signed-in account. It is a trust boundary, because another process can edit it. Anything but a canonical positive id whose folder exists and holds no `erase-pending` marker means signed out.
- **One account per database.** No table carries an account id. The app holds a connection only while the session holds an account, so no code path for one account can read another's data. Every reader treats a closed database as signed out.
- **Webview stores.** A store's id is derived from the build mode and the account id, so no file stores it. macOS has WebKit data stores named by an id. Elsewhere the id names a folder that sits beside the account folders, not in them, because the sign-in screen's store has no account (`docs/adr/2026-12-02-webview-data-folders.md`).

### Launch

The session is signed in only when the pointer, the `account` row, and the credential all exist. With no usable pointer, the app starts signed out without reading the credential store, so a signed-out launch never raises a Keychain prompt.

- **Out of date.** An older GitThreads never reads, migrates, or backs up a file a newer one saved. It starts with the database closed and shows only the out-of-date screen, so every command works against a closed database instead of panicking (`docs/adr/2026-11-23-out-of-date-launch.md`).
- **Unfinished erases.** Launch finishes each account folder that still holds `erase-pending`. It waits for the main window, because WebKit's store calls crash the process before its first webview exists ([Webview data stores](platform-notes.md#webview-data-stores)).

## Data model

The database is SQLite through `rusqlite`, and the code is in `src-tauri/src/db/`. `schema_snapshot.sql` holds the full schema. What the schema doesn't say:

| Table              | Role                                                                                                                                                                    |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `account`          | The one row of per-account state, including the polling state                                                                                                           |
| `thread`           | Mixes GitHub's fields, the user's local state, and activity-check results. Each has its own rule on upsert                                                              |
| `attention_event`  | One event aimed at the user, with its own read and cleared flags                                                                                                        |
| `update_event`     | One real update, found by an activity check. A check counts one as new only when no row holds it. A push also keeps the head commit before it, which places the divider |
| `action_queue`     | A change GitHub has not received. No foreign key, because a sync can delete and recreate the thread row                                                                 |
| `alert_rule`       | Only the switches the user changed. Defaults live in code                                                                                                               |
| `auto_done_filter` | The user's Auto-done rules, On and Off, each with the time it counts activity from. A rule's conditions are one JSON document                                           |
| `conversation`     | A cache, keyed to the row's `updated_at` and the format it was written in                                                                                               |
| `news_post`        | Public posts with the user's flags. Backups hold only the bookmarked ones                                                                                               |

### Migrations

`db::open` checks `PRAGMA user_version` before it writes anything, because switching to WAL is a write, and refuses a newer file. Otherwise it runs each pending migration in its own transaction.

- **Foreign keys are off while migrating.** SQLite ignores that pragma inside a transaction, and with it on, the drop step of a table rebuild of `thread` would cascade-delete every event and conversation. Each migration runs `PRAGMA foreign_key_check` before it commits.
- The rules for changing the schema are in `.claude/rules/db.md`. Why a migration may clear a derived column: `docs/adr/2026-12-07-derived-column-migrations.md`. Why it may convert a user-owned value: `docs/adr/2026-12-25-auto-done-rule-format.md`. Durability settings: `docs/adr/2026-12-07-sqlite-durability.md`.

### Rows

The inbox lists rows, and `thread` stores one row per GitHub notification, plus one per workflow wait (see "Thread rules"). `db/rows.rs` builds the listed rows when they are read: a pull request's own notification and the CI notifications of its runs make one, and every other thread is one by itself. Storage stays per notification because the action queue, the done listing, the full walk, and backups all work by notification id.

`db/thread_search.rs` searches every stored thread for the command palette, or those of one owner or repository, and suggests the owners and repositories to search inside. It reads a few columns of each notification, picks the matching rows by the same rules that `db/rows.rs` builds them with, and then builds only those. A Done row that the inbox snapshot leaves out is built only for a search and for the Done list (`Listing::Search`).

- **Row key.** `owner/repo#number` for a pull request, else the thread id. It never changes while the row's notifications come and go, so the window keys rows, selection, and pending changes by it (`rowKey`).
- **Row id.** Requests for one conversation go by the row's `id`, the notification that stands for it. When a pull request's first own notification shows, the `id` changes, and the open pane loads its conversation again under the new one.
- **Every reader works on rows.** The list, the unread count, desktop alerts, Auto-done, the branch check, check status, and agent access each take a pull request once, whatever its notifications.

### Thread rules

`db/threads.rs` owns the rules that combine GitHub's state with the user's local state. Every reader of `thread` follows them:

- **Unread is derived.** A thread is unread when the user marked it unread, or when GitHub reports it unread and it had a real update after the anchor. A CI notification counts on GitHub's word only while its run is loud and not settled. One SQL fragment, `THREAD_UNREAD_SQL`, drives the list, the badge, and the alerts (`docs/adr/2026-12-19-quiet-housekeeping-updates.md`).
- **Two times.** `activity_at` is the last real update. Lists sort by it. `updated_at` stays GitHub's value, because the conversation cache and the check queue key on it.
- **A thread with no `activity_at` is hidden.** It is a thread that is not Done and waits for its first activity check. A subject the check can't read gets the value when its row is stored. A new CI notification also stays hidden until its first pull request lookup.
- **Anchor.** The time the user last read the thread. Marking a thread read in the app saves the old time in `unread_since`, or sets `never_read_before` when there is none, so marking it unread again keeps the same anchor. A thread never read before has no anchor, and every update counts. The activity check, the unread rule, and the conversation's divider all use it. A row of several notifications picks one anchor for the divider (`db/rows.rs`).
- **Done rows stay, hidden.** The inbox snapshot holds a row with `is_done` set only when it is bookmarked or has a reminder. The Done list and the command palette reach all of them. It always has an `activity_at`: no check reads it, so whatever makes a row Done fills an empty one from `updated_at`. It stays so that a later listing of the thread is recognized as done, not taken for a new thread. A newer listing revives it at once only for a subject the activity check can't read. Any other waits in `revive_pending` for its check. After a complete walk, the app deletes rows GitHub no longer lists, which bounds the hidden rows (`docs/adr/2026-12-04-done-from-done-listing.md`). One that is bookmarked or has a reminder is marked Done instead.
- **Reminders are user-owned columns,** like `bookmarked`, so no sync writes them: `reminder_at`, `reminder_is_due`, and `reminder_seen_at`. A command writes them to every notification the row shows, and the row takes the earliest reminder among its notifications. `reminder_is_due` is stored, not worked out from the clock on each read, so the count and the alert change together, once, and both wait for the unlock.
- **Queue overlay.** Readers join `action_queue` and show the wanted state without writing the thread row, so deleting a queue row reverts the screen.
- **Upsert preserves local state and activity-check results.** Only an activity check changes the activity-check columns.
- **Subscription.** GitHub's listing carries no subscription state, so the app stores the answer to its own last change. Newer activity resets it (`docs/adr/2026-11-26-local-subscription-state.md`).
- **A workflow wait's id never goes to GitHub.** The app makes the row, marked by `workflow_wait`, in the shape of a CI notification tied to its pull request, and makes up its id (`docs/adr/2027-01-01-workflow-approval-check.md`). Read and Done on it are stored at once and queue nothing, the full walk doesn't take it for a thread GitHub dropped, the CI link lookup skips it, and backups leave it out.

## Credentials and session

The sign-in methods are decided in `docs/adr/2026-11-17-sign-in-methods.md`, and the scope rule in `docs/adr/2026-11-30-token-scope-allowlist.md`.

- **Store.** One item per account: the system credential store in live mode, private files in mock mode. The database never holds a token.
- **Token lifetime.** Every unit of work, such as a poll or a conversation fetch, reads the token at its start and drops it when it ends. The action queue worker keeps one token for a run of queued actions, so a bulk action reads the store once (`docs/adr/2026-12-07-action-queue-token.md`).
- **Scope check.** Sign-in and Replace token accept only the scopes in `ALLOWED_SCOPES`. `read:project` is optional, and the broader `project` scope, which can change projects, is refused like any other extra (`docs/adr/2026-12-19-optional-permissions.md`).
- **Device flow.** It uses its own HTTP client with no redirects and no `Authorization`. The `device_code` stays in Rust, and the UI gets only the user code and URL. A grant goes through the same path as a pasted token.
- **OAuth refresh.** A refresh rotates both tokens and kills the old pair, so:
  - **Single flight.** One caller refreshes under a lock, and the others get the token it stored.
  - **Save first.** The new pair is saved before it is used. A failed write sends nothing.
  - **Lock order.** Session lock, then the refresh lock. Sign-in and sign-out hold the refresh lock while they change the credential, so a refresh in flight never writes an old pair over a new sign-in.
- **Sign-in writes the pointer last,** after the database and the credential. Launch needs the pointer and the credential, so a crash midway starts signed out, never signed in to the wrong account. A failure restores the previous credential.
- **Sign-out deletes the credential inside the database transaction** and commits only when the delete succeeded, so a refused credential prompt leaves the user signed in with nothing changed.
- **Erase account data** takes no account argument, so a page cannot name another account, and never reads the database, so a damaged one is erased too. It writes the `erase-pending` marker first, and any failed step leaves the marker for the next launch.

## Commands and events

`src/ipc/commands.ts` and `src/ipc/events.ts` list every command and event with its types. A typed Rust error arrives in the webview as a plain tagged object, and the wrappers do not catch it.

- `src-tauri/build.rs` fails the build when a command has no matching permission in `capabilities/default.json`. A test (`src-tauri/tests/capabilities.rs`) fails when the webview gets any other permission than those and the few Tauri ones the UI calls.
- A triage command returns the changed rows instead of emitting `inbox-changed`. The UI applies them itself (see "Optimistic actions").

### Bindings

Each UI-facing Rust type derives `TS` and exports to `src/ipc/bindings/`. `pnpm gen:types` regenerates the files, and the repo commits them.

## Main window

The app has one native window for its whole life, so switching accounts never moves it, changes its Space, or takes it out of full screen. Its content is a child webview running in one webview data store, either the held account's or the sign-in screen's. `localStorage` and the HTTP cache are per store, so each account keeps its own preferences and cached avatars, and the UI needs no account logic. [One window, child webviews](platform-notes.md#one-window-child-webviews) explains the choice.

- **Switching.** A store is fixed when a webview is created, so each switch builds a new content webview below the current one. The new one shows once its UI reports that it has something to show, and then the old one closes.
- **Replacing.** On macOS, the app also swaps in a new webview in the same store to free memory (`docs/adr/2026-12-30-replace-webview.md`). `webview_replacement.rs` asks for it when the UI's memory is high and the window has been out of focus for a while or is closed. The page declines while a swap would lose work or something on screen (`src/store/replace-request.ts`). Otherwise it hands over its view, which stays in memory and which only the new webview can read. The user's return cancels a replacement, and a store change wins over one.
- **Ordering.** Sign-in, sign-out, and erase release their locks, await the switch, and only then emit `session-changed`, so the old webview never renders the new session in the old store.
- **Releasing a store.** A store can be removed only after every webview that used it is released, and a command holds the webview that invoked it. So erase removes the store in a spawned task, with retries ([Webview data stores](platform-notes.md#webview-data-stores), [Webview data folders](platform-notes.md#webview-data-folders)).
- **Navigation guard.** A plugin cancels navigation in any webview of the window unless the URL is the app's own origin.
- **Close hides the window.** In full screen it leaves full screen first, because a hidden full-screen window keeps its Space on macOS ([Window lifecycle](platform-notes.md#window-lifecycle)). Windows and Linux get a tray icon, a Quit item in the account menu, and a second launch that shows the window, because stock GNOME shows no tray icons.
- **Mock mode skips the single-instance plugin.** The plugin keys its lock on the bundle identifier, which debug and release builds share, and a mock app runs next to an installed copy.
- **Focus.** Content webviews are built unfocused, because wry activates the app for a focused webview and would pull it in front of the browser after a device sign-in.

## Sync

The schedule is in [Schedule](fetch-strategy.md#schedule), and the budgets and the backoff are in [Rules](fetch-strategy.md#rules). This section covers how the parts fit together.

### Poller

One poll loop runs per signed-in session. It checks a stopped flag under the database lock before every write, so a stopped poller never writes into a closed or replaced database. It talks to the app only through traits, so tests drive it without Tauri.

- **Two listings.** GitHub lists a done thread in `all=true` like a read one, so the app learns Done from a second listing. Every sync applies done pages before `all=true` pages in the same tick, so a thread in both is hidden before it can show. Both listings sort by `updated_at` with the same `per_page`, so a done thread on page `k` of `all=true` is within the first `k` done pages. Changing `per_page` in one URL breaks that.
- **Only a complete `all=true` walk drops threads.** An aborted walk drops nothing. A partial done walk is safe, because it only hides threads GitHub lists as done.
- **Launch.** A `CHECK_VERSION` change checks every live thread again, and keeps update events, head commits, CI links, and user-owned columns (`docs/adr/2026-12-23-recheck-keeps-history.md`). A changed set of teams requeues only the threads that get a full check (`docs/adr/2026-12-07-narrow-requeues.md`, `docs/adr/2026-12-07-team-fetch-at-launch.md`). A launch that has started its walk never runs the launch steps again (`docs/adr/2026-12-07-sync-timing-and-retries.md`).
- **Alert baseline.** A write path that can raise an alert must call `capture_baseline` first, or its alerts are lost (see "Desktop alerts").

### Screen lock

Rust owns one signal, `screen_locked` on `AppState`, that says whether the screen is locked. `screen_lock` sets it from what the system reports, and a focus of the main window clears it, because a lost unlock message must not stop fetching for good. It starts unlocked and stays so on a system that reports nothing, so the app fetches as usual when it can't tell (`docs/adr/2026-12-24-pause-while-locked.md`).

Each scheduled loop holds its own receiver. The poll loop starts no unit while the signal is set, and still takes commands. The GitHub status, news, and app update loops wait for the unlock before a check, and the reminder loop before a pass. The action queue and the fetches the user starts don't read it.

### Reminders

One loop runs per signed-in session, started and stopped with the poll loop, and sends no request (`reminders.rs`). Each pass marks passed reminders due, removes opened ones whose time in the list is over, emits `inbox-changed`, and raises the alerts. Then it sleeps until the next reminder is due or a command changes one. The sleep has a cap (`MAX_WAIT`), because macOS doesn't tell the app about a wake from sleep, and a long timer would fire late after one.

### Activity checks

A notification says nothing about mentions, review requests, or the state of the user's own pull requests, so the app reads those per thread with batched GraphQL (`docs/adr/2026-11-24-batched-activity-check.md`).

- **Two checks.** A thread updated since its anchor gets a full check, with its timeline back to the anchor (`docs/adr/2026-12-13-read-back-to-anchor.md`). It also reads the pull request's latest reviews, because the timeline leaves out a reply sent on its own to an inline review comment (`docs/adr/2026-12-24-review-thread-replies.md`). Each such reply counts as a comment under its own id. Any other gets a cheap state check. GitHub moves `updated_at` for every event that notifies the user, so a thread not updated since its anchor has no new event to find.
- **Checks run inside the tick,** so alerts compare the state before and after them.
- **The check fails open.** When it can't tell whether there was a real update, it counts one, because showing a stale thread costs less than hiding a real one.
- **Pushes come from the head commit,** not from timeline commit items, which would fill the timeline window and hide the replies that Auto-done's newly opened and opened with responses statuses depend on.
- **A failed batch is split,** because a query that timed out says nothing about any one thread (`docs/adr/2026-12-07-split-failed-batches.md`).
- **`CHECK_VERSION`.** Any change to what a check writes bumps it, which makes the next launch recheck every live thread.

### Auto-done

`sync/auto_done.rs` decides from stored facts, and queues Done through the same action queue as a manual Done. It decides for a whole row. It runs in the same transaction as the write that stored the facts: an activity check, a check status run or CI lookup that learns of a merge or close, and a branch check that finds a branch gone. It also runs after the user's own Delete branch. A state check settles a merged or closed thread too. An open thread that a rule may cover gets a full check after its state check, because only that reads mentions, requests, and replies, and one the user has read may still wait for them. On a merged or closed thread, a mention counts only while Need attention lists it, so every path that learns of a merge gives the same answer without another request (`docs/adr/2026-12-25-rules-on-read-threads.md`).

- **One gate for every rule.** `CanonicalAutoDoneFilter::new` in `dto.rs` checks a rule and puts it in the form the app stores. Saving, the match count, and backup import all go through it, because the webview and an imported file are both untrusted. The rule form applies the same requirements to show its messages, and a shared fixture keeps the two in step ([Schema snapshot and test fixtures](development/README.md#schema-snapshot-and-test-fixtures)).
- **Matching is apart from holding back.** `matches` compares conditions with stored facts, and `is_held_back` decides whether a matching thread stays anyway. The rule form's match count uses only the first, so it also counts threads that would stay.
- **Rules are compared in Rust.** `sync/auto_done_overlap.rs` decides from two rules' conditions alone whether one covers the other, or whether the form should warn about them. Saving refuses a rule that an On rule covers, in the same transaction as the write. An overlap is only a warning in the form. Turning a rule On and importing a backup skip the check, because neither may lose a rule the user has.
- **Two names for one thing.** The stored types (`AutoDoneFilter…`) and the table say filter. The commands and the UI say rule. `docs/adr/2026-12-25-auto-done-rule-format.md` covers the format.

The branch check exists because GitHub sends no notification when a branch is deleted. It also answers, for Delete merged branches, whether each of the user's merged pull requests still has its branch. `github/head_branch.rs` holds the one rule for whether a branch can be deleted, and every check, the conversation, and Delete branch use it.

### Check status

The activity check reads a pull request only when its thread's `updated_at` moves. A finished check doesn't move it, so a separate request reads check results on every good poll. The same request reads the draft flag, at no extra cost (`docs/adr/2026-12-21-check-status-every-poll.md`, `docs/adr/2026-12-24-draft-flag-with-checks.md`).

- **Which pull requests.** `check_status::candidates` picks each open pull request with a notification in the inbox that the user opened or can write to, and stores the answer on all its notifications. The list shows a status only under the same conditions (`LISTS_CHECK_STATUS_SQL`).
- **It also reports what no notification does.** A merged or closed state reaches the row and Auto-done, and passing checks settle failed runs.
- **The conversation header takes draft or open from the thread,** so it agrees with the row. A saved conversation keeps the state it was fetched with until it is fetched again.

### Classification

`classify/attention.rs` gives each event at most one category. The rules are in [GitThreads and GitHub's inbox](behavior/README.md#gitthreads-and-githubs-inbox). Approval requests and security alerts have no readable events, so the app stores one event per notification, and the item is the whole thread.

## Actions

Mark as read, Mark as done, Unsubscribe, and Subscribe change GitHub, so they go through a persistent queue. Mark as unread, Bookmark, the reminder commands, and the attention-item commands write only locally. `set_reminder` checks the time it gets, because the webview is a trust boundary. The decision is `docs/adr/2026-11-28-action-queue.md`, and how failures retry is in `docs/adr/2026-12-12-queued-change-retries.md`.

- **The queue stores the wanted state, not requests.** One row per thread holds what the user wants and the state GitHub had, and the worker sends the difference. A toggle back sends nothing.
- **Retries follow the sync.** A held entry waits for the poller's next good sync, so the queue has no timer of its own and never sends while the sync is failing.
- **Sync guard.** A poll whose fetch started before a Done was sent can carry newer activity and revive the thread. So the poller skips threads queued as Done or sent within `PENDING_DONE_GRACE`, which is longer than the HTTP timeout. It reads both under the database lock for each page.
- **Auto-done's own changes are marked,** so a failing one lists its thread again, while alerts still leave it out. A user action on the row makes it the user's.

## Links

`links.rs` builds every GitHub URL the app opens or copies, from stored fields. A URL must have the host `github.com`, and only GitHub's known comment and review fragments are kept (`docs/adr/2026-11-26-open-at-event-anchors.md`). Rust also writes the clipboard and shows the right-click menu of a link (`link_menu.rs`), so the webview gets no clipboard or menu permission.

## Conversations

- **Cache.** A saved conversation is current when both its row's `updated_at` and its `CONVERSATION_FORMAT` match. A current one answers in GitHub's place for `REUSE_SECS`, and a CI run's for as long as it is current. After that, an open shows it and asks GitHub again, because an edited comment moves nothing the app could check (`docs/adr/2027-01-01-fetch-on-open.md`). A pull request can also change without a notification, so each saved copy records the pull request's own update time, and a PR checks answer with a newer one deletes the copy (`docs/adr/2026-12-24-ci-lookup-order.md`). The pane shows an outdated copy while it refetches, but never one in another format, so what the user reads doesn't change shape. Opening the account's database deletes copies in another format. A normalizer change that would make an older copy show less than a fresh fetch bumps `CONVERSATION_FORMAT`. A current copy can still hold dead images, because GitHub serves uploaded images from signed addresses that expire. Each saved copy records when its fetch started (`fetched_at`), and when such an image fails to load, the pane asks again and Rust passes over a copy old enough for its links to have expired (`UPLOAD_LINK_LIFETIME_SECS`).
- **One timeline.** `normalize.rs` turns each subject type into one timeline of posts, comments, reviews, commits, and events, in the order GitHub returns them. The queries name the item types they read (`docs/adr/2026-12-03-conversation-timeline-items.md`).
- **Review replies.** GitHub puts a reply sent on its own in a separate review and leaves that review out of the timeline. When the timeline has inline review comments, a second paged request (`PullRequestReviewThreads`) reads the threads, and `add_thread_replies` puts each missing reply under its thread's first comment. It is a separate request because as part of the timeline query it would repeat on every timeline page. If it fails, the pane shows the conversation with a warning (`replies_missing`). That copy is never saved, so the next open fetches again (`docs/adr/2026-12-24-review-thread-replies.md`).
- **CI runs.** The sync matches a CI notification to its run and stores the result, so opening the thread usually skips the search. It also looks up the pull request the run belongs to, asking the cheapest question first (`docs/adr/2026-12-24-ci-lookup-order.md`). The list, the links, the conversation fetch, and Auto-done then read the notification as that pull request. Alerts keep the notification's own title, which names the workflow. Every URL from the Actions responses passes the GitHub host check before it reaches the webview (`docs/adr/2026-12-04-ci-run-matching.md`, `docs/adr/2026-12-07-stored-ci-run-match.md`).
- **PR checks.** They have their own request, apart from the conversation's, so checks never wait on timeline pages and are never cached (`docs/adr/2026-12-05-pr-checks.md`).
- **Thread details.** The details drawer of an issue or pull request has its own request, apart from the conversation's and the checks', so a failure in it takes neither down. Nothing is stored, because an assignee, a review request, or a project status can change with no notification. Rust merges review requests and reviews into one row per reviewer. The project fields follow the Read project changes setting, as in "Project events" below.
- **Project events.** They need the optional `read:project` scope, so each query holds them in a separate part that is sent only while the setting is on and the scope is granted. A saved conversation records which shape it holds. A change of shape deletes the saved ones, and a fetch in flight during the change is not stored. Rust derives the count of hidden events, so agent access sees the same fact.
- **Unreadable rows.** When a query reaches one node the token cannot read, GitHub returns the rest with an error scoped to that node. Conversation fetches keep such data only for access errors below the subject. Any other error fails the fetch, because the result is cached and a temporary error would leave a hole until the thread updates (`docs/adr/2026-12-07-hide-unreadable-rows.md`).
- **Paging.** A failed later page is sent once more, and the first page never is, because the pane's retry is the one retry layer for it (`docs/adr/2026-12-04-long-thread-paging.md`, `docs/adr/2026-12-05-retry-limits.md`).
- **Sanitizing.** Comment HTML from GitHub is untrusted. `sanitize.rs` passes it through an allowlist before it reaches the webview: no scripts, styles, event handlers, forms, or embeds, and only absolute URLs with safe schemes. GitHub serves uploaded images and videos from signed addresses that expire, so a link to one gets the permanent address instead, and a video becomes such a link before cleaning. A body field has the type `SanitizedHtml`, which takes fresh HTML only through an allowlist, and lint lets one component, `src/components/sanitized-html.tsx`, draw raw HTML.
- **Restricted orgs (provisional).** The app recognizes an organization's OAuth App restriction by a phrase from GitHub's documentation (`RESTRICTION_MARKER`). The real text is unconfirmed. The message itself never reaches the UI.
- **Showing errors.** Rust sends typed error kinds, and `describeGithubError` (`src/components/feedback/github-errors.ts`) turns a kind into copy, variant, and action. `useGithubFetch` applies the retry rules to every read. Its retry budget lives outside the components, so a count survives switching threads.
- **Delete branch.** It checks the branch against GitHub right before deleting, never against the cache. Delete merged branches sends each pull request through the same check.

## Backup

A backup is a JSON file of the signed-in account's user-owned data. It holds no credential, queue, conversation cache, or derived data (`docs/adr/2026-11-26-local-data-retention.md`). [Data](behavior/README.md#data) says how conflicts resolve.

- **Rust owns the file.** The native dialog runs in Rust, and the webview never sees a path or the contents, so it gets no dialog permission.
- **Trust boundary.** An imported file is untrusted. Validation parses it into typed structs and accepts only GitHub URLs, so a hand-edited file cannot make the app open another site. Thread ids and repository names become part of request paths, so it also refuses any that could point a request at another endpoint.
- **Merge.** One transaction, with sync stopped, and nothing local is deleted.
- **Versions.** Until `1.0.0`, import accepts only the current format (`BACKUP_VERSION`). From `1.0.0` on, it accepts every format a stable release wrote (`docs/adr/2027-01-02-backup-support-from-1-0.md`). A migration that changes a user-owned column updates the backup code too (`.claude/rules/db.md`).

## App updates

Rust checks for a new version, downloads it, and installs it, and the webview has no `updater:*` permission. The decisions are in `docs/adr/2026-12-02-app-updates.md`.

- **One check at a time.** The loop, the About page's button, and the out-of-date screen's button share a lock, so the same package is never downloaded twice.
- **Running version.** It is `app.package_info().version`, not `CARGO_PKG_VERSION`, because a build with a `--config` version override changes only the first, and the updater compares against it.
- **Package.** The download waits in the cache folder, which is cleared at launch, and its signature is verified again before installing. A package that is gone when the user restarts to update is downloaded again.
- **Debug builds use their own folder and wait file.** They share the bundle identifier with an installed release, and a debug launch would otherwise delete that build's package and reset its wait.
- **Install at quit** runs in the `Exit` handler, except where it would ask for a password. A restart to update goes through the same handler, and a flag stops a second install.

## Diagnostic log

A local log of what went wrong, for bug reports. [Events](diagnostic-log.md#events) lists every event, and [Adding an event](diagnostic-log.md#adding-an-event) says when and how to add one. The decision is `docs/adr/2026-12-18-diagnostic-log.md`.

- **Events.** A line is a typed `DiagEvent`. No function takes free text, so an error or response message cannot enter.
- **Guards.** Tests fail when an event gains a field that can hold free text, when code outside `diagnostics` and `mcp` writes output, when a GitHub response type is keyed by data (a parse failure's field path would then hold a name), and when a planted canary name reaches the log.
- **File.** The log plugin has no stdout target, because MCP mode speaks over stdio, and the webview is never granted the plugin's permission.
- **Panic hook.** It records the code location and never reads the panic payload, which can quote data. Release builds abort after the hook, so it flushes the log itself.
- **Webview errors.** The webview reports an error's class and stack positions, never its message. Rust keeps a frame only when its file name is one of the app's scripts.
- **Memory.** On macOS the UI runs in a separate process, which the app finds through a private WebKit property (`docs/adr/2026-12-18-webkit-ui-process-memory.md`). The part of it that is drawings comes from macOS's own `footprint` tool, run only when a line is written. On Linux the log covers the app's process only.

## GitHub news

Posts come from GitHub's public RSS feeds for the changelog and the blog, not the GitHub API, so none of the token, rate-limit, or error code of "GitHub access" applies. The decisions are in `docs/adr/2026-12-15-github-changelog-feed.md`, which covers the changelog. The blog follows the same rules.

- **Trust boundary.** A feed is untrusted input. An item without a valid id, title, date, or post URL on GitHub's blog hosts is skipped, and the rest is kept. A feed that has items and no valid one fails the check, so a format change doesn't pass for a feed with no news. Redirects stay on those hosts, and the body size is capped.
- **Sanitizing.** Post bodies have their own allowlist, apart from the conversation one. It adds video from the blog's host only, with controls and no autoplay. A post body is a `SanitizedHtml` too (see "Conversations"), and a stored one is read back without cleaning it again. A backup holds the bodies of bookmarked posts, and import cleans them, because anyone can edit the file (`docs/adr/2026-12-27-news-bookmark-backup.md`).
- **Each source pages on its own rows.** A source decides whether it has a gap by looking only at its own stored posts. Otherwise the blog's first check would see the changelog's rows and load a pile of old blog posts as unread. One failing feed does not block the other.
- **A done post's row outlives Done.** It stays until the feed can no longer list the post, so the post doesn't come back as new. A bookmarked one stays for as long as it has the bookmark.
- **Screen.** It renders inside `AppShell`, not in place of it, so the panel widths, the app banners, and the footer stay.

## GitHub status

The app reads one summary file from githubstatus.com, an Atlassian Statuspage site. The decision is in `docs/adr/2026-12-17-github-status-page.md`.

- **Trust boundary.** The summary is untrusted input. An unknown enum value fails the parse, so a format change shows as an unknown state instead of a wrong one. The app never links to the response's own URLs, because they go through a third-party shortener (observed 2026-12-17).
- **State lives in memory.** The last good check stays through failed ones until it is stale. Rust decides when it is stale and emits an event, so the webview keeps no clock of its own.
- **Visibility.** The webview reports whether the window can be seen, and Rust and the open thread's refetch share that one definition of hidden (`docs/adr/2026-12-17-status-check-while-hidden.md`). It reports on every screen, signed in or not, because the app update check waits on it too.

## Content security policy

The webview's policy is `app.security.csp` in `src-tauri/tauri.conf.json`. It allows only the app's own scripts, no frames, objects, or forms, and a `connect-src` limited to Tauri's IPC, so the webview makes no network request of its own except to load images and video.

- **Media origins are GitHub's own hosts.** The blog's host exists for news posts. Because the policy is app-wide, a conversation comment can also show an image from it. Only GitHub publishes there.
- **One list.** The news sanitizer repeats the policy's media origins, because it keeps a media URL only where the policy lets it load. `src-tauri/tests/csp.rs` fails when the two differ, or when the script, connect, or frame sources widen. Widening the policy is a security decision (`docs/adr/2026-12-15-github-changelog-feed.md`).

## Desktop alerts

Rust sends every alert, so Rust owns the rules. What alerts is in the behavior doc's [Desktop alerts](behavior/README.md#desktop-alerts). Delivery and the badge on each system are in [Desktop alerts](platform-notes.md#desktop-alerts) and [Dock badge](platform-notes.md#dock-badge), and for the other systems in [Windows and Linux](platform-notes.md#windows-and-linux).

- **Baseline.** Before a tick's first write that can change an alert, the poller captures the state alerts compare against. After a good tick it compares before and after. A failed tick keeps the baseline for the next one, so its alerts are late, not lost. A good tick that leaves threads queued for their activity check or CI lookup also keeps one: it refreshes the rows and events, so nothing alerts twice, and holds the earlier success time, so what the remaining checks find still counts as new. A check status run takes no baseline, because a merge it reports is one no notification announced, and a failure it settles is read. During the first sync, a good tick always drops the baseline. A quiet tick with no baseline reads nothing.
- **First sync.** It raises no alerts, and it ends after the first good tick that leaves no thread waiting for its first activity check and no CI notification waiting for its first lookup.
- **A thread queued as Done raises no alert,** whether the user or Auto-done queued it.
- **Reminder alerts take no baseline.** The reminder loop raises them in the pass that marks the reminder due, so each alerts once.
- **Alert data holds ids only,** never a title or URL. A click whose data isn't a valid alert of the active account opens Inbox.
- **The click handler is registered before sync starts,** because the plugin tracks only alerts shown after a handler exists.

## UI state

Zustand stores in `src/store/` hold the UI's state, and components read them through hooks. The rules that span stores:

- **`sync-store` is the only place the sync status lives.** Components select only the fields they show, because the status changes on every finished check. It keeps the last failure through the retry that follows, so the app banner stays up until the sync settles.
- **`window-visibility-store` combines several signals,** because no single one says whether the window can be seen ([Window lifecycle](platform-notes.md#window-lifecycle)). The open thread's refetch waits on it (`docs/adr/2026-12-06-refetch-while-hidden.md`).
- **A replaced page hands its view to the next one.** `saved-view.ts` captures the view and scroll positions, and restores them before the signed-in screens mount. It writes the state directly, because the actions that open lists and items also clear choices, move focus, and mark things read or seen. `restore-store.ts` holds what is still to be put in place, and the page stays out of sight until nothing is left. Restoring waits only for local data, never for GitHub. New state that the user would miss after a swap belongs in the saved view, or in the reasons a page declines.
- **Preferences live in `localStorage`,** which is per webview store, so per account. Expanded sidebar rows and panel widths are conveniences, not user data, so backups leave them out. The version the last launch ran is kept there too, and `whats-new-store` compares it with the running one to announce an update.

### Held changes

The list must not move while the user reads it, so `inbox-store` keeps two snapshots: what the screen shows and the newest data. A held sync copies onto the shown snapshot only what brings nothing new to read, such as a check status, a reminder that came due, or a row that left the inbox (`takeSilentChanges`). Why the app holds changes, and what it blocks, is in [New notifications and posts](behavior/README.md#new-notifications-and-posts).

### Optimistic actions

`applyAction` writes a pending patch first, by row key, so the screen changes at once, then calls the command. A success applies the returned rows to both snapshots, but only the fields that action owns, so held changes stay held. A command gets the ids of the notifications the screen shows for the row, so it never reaches one the user hasn't seen. A rejection clears the patch. `runTriageAction` is the one entry point for row buttons, the bulk bar, and keys, so every way in is blocked and announced alike.

Setting and removing a reminder patch and roll back the same way, through `setReminder` and `removeReminder` in the store, because a triage action carries no value such as a time. Marking one opened waits for Rust, which works out when it clears.

### Done threads outside the snapshot

The snapshot leaves out a Done thread with neither a bookmark nor a reminder, so the app holds one in two other places:

- **`doneThreads`** has the Done list's rows while that list is open. `inbox-store` reads them when the list opens, and again after an inbox change or an action, so action results are not patched into them. `listRows` gives the rows of whichever list is on screen.
- **`openedThread`** keeps the thread on screen when the snapshot doesn't have it, such as a search result, or a Done list row after the user leaves that list.

Code that finds a thread by its key goes through `lookupThreads`, which includes both. Other lists and all counts read only the snapshot. Once the user sets a reminder or a bookmark on such a thread, the returned row joins both snapshots.

### Derivations

The functions in `src/inbox/` that turn threads into lists, counts, and rows are pure. `homeOf` and the Inbox unread count have Rust twins (`alerts::home_of` and `threads::unread_item_count`), because the window applies them to the threads it shows, which lag the database while changes are held, and Rust applies them to the database for alerts and the badge. A shared fixture keeps the twins in step ([Schema snapshot and test fixtures](development/README.md#schema-snapshot-and-test-fixtures)). The text match of list search has a twin in `db/thread_search.rs`, with a fixture of its own.

### Thread list layout

`ThreadList` virtualizes its rows. A row that opens a date section is taller, and the section header draws in that space, so virtual indexes stay item indexes for keyboard movement, range selection, and `aria-rowindex`. The heights in `list-metrics.ts` must match the row's CSS. Section headers are hidden from assistive technology, because each row's accessible name already ends with its relative time.

### Sidebar

The inbox sidebar, the news screen's left pane, and the Settings page's left pane are each one Primer `TreeView`, built from `src/components/sidebar-tree/`. Primer's guidelines steer navigation to `NavList`, and the app departs from them on purpose. `NavList` rows are links reached one Tab press at a time, while a desktop sidebar is one outline with arrow-key movement, and a long repository list would put dozens of Tab presses before the thread list. Settings has a short list, and uses a tree so the same keys work in every left pane. The W3C's [navigation tree example](https://www.w3.org/WAI/ARIA/apg/patterns/treeview/examples/treeview-navigation/) warns that most websites don't need a tree's extra keys, which are the reason the app uses one. The tree sits inside a `nav` landmark, so assistive technologies still announce it as navigation.

- **The inbox and news trees share one store of expanded rows,** keyed by tree item id and kept across launches, so their group ids must not collide.
- **Every row has an icon.** Primer's guidelines want icons on all rows of a tree or on none. With Primer's indent, a nested row without one would start its label to the left of its parent's. Going without icons is not an option, because the collapsed strip is made of them and the expanded sidebar teaches what they mean. An owner's icon is its logo, which identifies the account.
- **The trees keep Primer's own indent and level lines.** Those and the group names show the hierarchy, so the trees have no dividers.
- **A group name is not a row** (`SidebarGroup`). It labels a `group` element around its top-level rows, so the arrow keys skip it, it doesn't fold, and a screen reader can announce it on the way in. The collapsed strip names its groups the same way and shows them with a gap.
- **Settings starts with its groups folded on each visit.** Users open it rarely and for one page, so a short list helps more than the last state. Focus starts on the current page's row, so the arrow keys work at once.
- **Tree item ids are also element ids.** The inbox or news tree stays mounted behind Settings, so Settings ids have their own prefix.
- **The collapsed strip reads the same data as its tree,** so the two forms never disagree.

### Keyboard and focus

`src/hooks/use-keyboard-shortcuts.ts` installs two listeners, which look up the action for a press in `src/keyboard/`. The action picks the listener, whatever its key is. The capture-phase one owns the navigation actions, zoom, and Copy link, which work from anywhere, because `TreeView` type-ahead stops every printable key on a focused tree item. The bubble-phase one owns `Escape` and the other thread actions, and skips keys a component already handled, so type-ahead keeps working. It listens on `window`, after every `document` listener, so an open Primer tooltip takes `Escape` before the open thread does. `useZoom` handles the zoom shortcuts whose key has `Mod`, because it also runs on the sign-in screen and they work in dialogs.

- **The letter keys act on the selection, else the current row, else the open thread.** While focus is in the conversation pane, they act on the open thread only, so a key does what the pane header's button with that key hint does. The reminder key never acts on a selection, because the dialog is for one thread. The details key works only in the conversation pane, because a list row has no Details button.
- **The wait for the second key of a two-key shortcut has no time limit,** because a timed reply would need a setting to lift it under WCAG 2.2.1.
- **Focus the app moves goes through `focusWithRing`** when the ring must show, because WebKit draws no focus ring for script focus after a mouse click ([Keyboard](platform-notes.md#keyboard)).

### Screen reader announcements

Primer's `Banner` has no live role, so the polite live region (`src/components/live-region/`) is the only channel that speaks. Each message has one source:

- A message that appears while focus is elsewhere announces its own text.
- A result that replaces the control the user pressed takes focus instead, and the focus move reads it. A banner over content the user may be reading never takes focus.
- Triage results are announced from the end of `applyAction`, so every way of triggering an action speaks the same text.

## Agent access

`gitthreads --mcp` serves read-only MCP tools over stdio. `main.rs` branches before any Tauri code, so no window, poller, or dock icon exists in this mode. The tools are in `src-tauri/src/mcp/tools.rs`.

- **Boundary.** `mcp` imports only modules with no network or credential code, and a test in `mcp/mod.rs` enforces the list. New tools must stay read-only.
- **Database.** Each call resolves the active-account pointer and opens that account's database read-only, so the server follows account switches in the app. A schema version that differs from the server's own is an error that asks the user to restart the stale side.
- **Same rules as the app.** The tools filter the same query as the thread list, so counts and unread state match, a pull request is one entry, and a Done thread with neither a bookmark nor a reminder is not found. `get_thread` takes the id of any notification on a row.
- **Saved conversations.** The tools read them as they are, without checking `CONVERSATION_FORMAT`. This is safe because the app deletes copies in another format when it opens the database (see "Conversations").
- **Untrusted text.** Tool descriptions tell the agent that titles, comments, and author names come from other GitHub users and are data.

## Accepted dependency advisories

These `cargo audit` findings are accepted for now (checked 2026-12-22). Any other finding still needs a decision.

- **RUSTSEC-2026-0543** (`chrono`, unmaintained, no vulnerability): only in `Cargo.lock`, never compiled. `serde_with`, which `tauri-utils` uses, lists it as an optional dependency, and `cargo audit` reads the whole lockfile. The app uses `jiff`.
- **RUSTSEC-2026-0370, 0371, and 0372** (`zvariant`, `zbus_names`, `zvariant_derive`, unmaintained): they enter only on Linux, through the credential store and Tauri's plugins.
