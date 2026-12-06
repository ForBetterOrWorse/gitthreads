# GitThreads architecture

This doc covers which module owns what, how data flows between modules, and the rules that hold across them. `docs/behavior.md` describes what the app does in user terms. `docs/platform-notes.md` holds the facts about the webviews, the operating systems, and Tauri that shape the code. Unit tests pin down edge cases, exact strings, and per-field rules, so this doc names the module that owns each and leaves the detail to the tests.

The Rust core owns everything that touches GitHub or the disk: the token, all HTTP, the SQLite database, background polling, classification, desktop alerts, and the dock badge. The React UI holds an inbox snapshot in Zustand stores, calls typed Tauri commands, and listens to events.

## Module map

Rust core, `src-tauri/src/`:

| Path                                                                                                                                                 | Owns                                                                                                              |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `main.rs`, `lib.rs`                                                                                                                                  | Entry point (`--mcp` branches off before any Tauri code), builder, plugins, `setup`, command handlers             |
| `config.rs`                                                                                                                                          | `Config`: API, GraphQL, and OAuth URLs, OAuth `client_id`, mock mode, credential service, file names              |
| `storage.rs`                                                                                                                                         | Per-account paths, the active-account pointer, webview data store ids                                             |
| `state.rs`, `error.rs`, `dto.rs`                                                                                                                     | `AppState`; `AppError` and the serializable error enums; types the UI sees (serde camelCase, ts-rs)               |
| `github/` (`mod.rs`, `rest.rs`, `graphql.rs`, `limits.rs`, `notification.rs`, `teams.rs`, `queries/`)                                                | `GitHubClient`, REST and GraphQL calls, rate-limit mapping, notification types, GraphQL query text                |
| `auth/` (`token.rs`, `credentials.rs`, `session.rs`, `refresh.rs`, `device_flow.rs`)                                                                 | Token validation and scope check, credential stores, session and launch, OAuth refresh, device sign-in            |
| `db/` (`mod.rs`, `migrations/`, `schema_snapshot.sql`, and one file per table)                                                                       | SQLite connection, schema and migrations, queries                                                                 |
| `sync/` (`apply.rs`, `poller.rs`, `activity_check.rs`)                                                                                               | Merging notification pages, the poll loop, activity checks                                                        |
| `classify/` (`mod.rs`, `attention.rs`)                                                                                                               | Attention categories for events and notifications                                                                 |
| `conversation/` (`fetch.rs`, `normalize.rs`, `ci_run.rs`, `sanitize.rs`, `delete_branch.rs`)                                                         | Conversation fetch and cache, GraphQL to DTO, CI run title parsing and matching, HTML sanitizing, branch deletion |
| `backup/` (`format.rs`, `export.rs`, `import.rs`)                                                                                                    | Backup file format, export, validation and merge                                                                  |
| `actions.rs`                                                                                                                                         | Action queue worker and local triage writes                                                                       |
| `alerts.rs`                                                                                                                                          | Desktop alert triggers, posting, clicks, the dock badge                                                           |
| `links.rs`                                                                                                                                           | GitHub page URLs for threads and event fragments                                                                  |
| `app_update.rs`                                                                                                                                      | New versions: check loop, state, package folder, install at quit                                                  |
| `window.rs`                                                                                                                                          | The main window, its content webviews, store switching and removal                                                |
| `tray.rs`                                                                                                                                            | Tray icon and its Open and Quit menu, built on Windows and Linux only                                             |
| `commands/` (`session.rs`, `device_sign_in.rs`, `inbox.rs`, `conversation.rs`, `links.rs`, `settings.rs`, `backup.rs`, `window.rs`, `app_update.rs`) | `#[tauri::command]` wrappers                                                                                      |
| `mcp/` (`mod.rs`, `queries.rs`, `tools.rs`)                                                                                                          | Read-only MCP server. Imports only `config`, `db`, `dto`, `links`, `storage`.                                     |

`src-tauri/build.rs` fails the build when a command in `APP_COMMANDS` has no matching `allow-<command>` permission in `capabilities/default.json`.

UI, `src/`:

| Path                  | Owns                                                                                                                                                                                    |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `main.tsx`, `app.tsx` | Primer setup, theme provider, the launch and session gate, alert click handling                                                                                                         |
| `ipc/`                | Generated types (`bindings/`), typed `invoke` wrappers (`commands.ts`), typed `listen` wrappers (`events.ts`)                                                                           |
| `store/`              | Zustand stores (see "UI state")                                                                                                                                                         |
| `inbox/`              | Pure derivations (home list, nav tree, list items) and the shared action runners                                                                                                        |
| `hooks/`              | Keyboard shortcuts, focus helpers, `useGithubFetch` (the shared rules for reading from GitHub)                                                                                          |
| `components/`         | Screens and components: sign-in, app shell, nav tree, thread list, conversation, settings, dialogs, live region, and `feedback/` (`MissingContent`, `MessageBanner`, the error catalog) |
| `release-page.ts`     | The project's GitHub addresses (latest release, all releases, new issue, license), the only place they live                                                                             |
| `test/`               | Test setup and the `mockIPC` helper                                                                                                                                                     |

The mock server, `mock-server/`, is a seeded generator, in-memory state, and MSW handlers for REST, GraphQL, and the OAuth device flow, served on `127.0.0.1:4010`. `docs/development.md` explains how to use it.

## GitHub access

Only Rust calls GitHub. `src-tauri/src/github/` holds one `GitHubClient`, built from `Config`, with a shared `reqwest::Client`. These rules are the security boundary for the token:

- **Origins.** `Authorization: Bearer` is attached per request, and only when the URL's origin equals the configured API or GraphQL origin. `rebase_url` reduces a URL from a GitHub response (`Link`, `subject.url`, a release URL) to path and query and rebuilds it on `config.api_url`. The OAuth origin (`oauth_url`) never receives `Authorization`.
- **Transport.** `https_only(true)` in live mode (off in mock mode, because the mock server is plain HTTP). The client follows redirects only within the same origin. The timeout is 20 s.
- **Secrets in output.** The app never logs the token, returns it to the webview, or puts it in an error. Every token is a `secrecy::SecretString`, which has no `Serialize`, no `TS`, and a redacted `Debug`, so a token in a command result, an event, or a binding does not compile. The raw value is read (`expose_secret`) only in `auth/credentials.rs`, `auth/token.rs`, `auth/refresh.rs`, and `github/mod.rs`. The test `should_expose_token_values_only_where_they_are_sent_or_stored` in `auth/mod.rs` enforces that list (`2026-12-03-token-containment-guards.md`). Debug builds log one line per request (method, path, status, rate-limit headers) from `read_response` in `github/mod.rs`, with no token, other headers, or body. Errors shown to the user carry fixed text, never a response body.
- **Overrides.** `Config::from_vars` holds the override rules. Only debug builds with `GITTHREADS_MOCK=1` accept the `GITTHREADS_*` URL overrides, and only for loopback hosts. Release builds ignore every variable. Mock mode refuses real-shaped tokens (`has_real_token_shape` in `auth/token.rs`).
- **Headers.** `Accept: application/vnd.github+json` (overridable per request for release HTML), `X-GitHub-Api-Version` set from the `API_VERSION` constant in `src-tauri/src/github/mod.rs`, `User-Agent: GitThreads`.
- **Errors.** `limits::classify` maps every response to a `RequestError`: `Offline`, `RateLimited { resume_at }`, `Forbidden`, `Unauthorized`, `NotFound`, or `Http`. A GraphQL `errors` array maps the same way (`RATE_LIMITED`, `NOT_FOUND`, `FORBIDDEN`). The client records every GraphQL response's `rateLimit.remaining`, and the activity check budgets against it through `GitHubClient::graphql_remaining()`.
- **Rate-limit gate.** `RateLimitGate` in `github/limits.rs` is one shared `Arc` field of `GitHubClient`. It keeps a hold per API (REST and GraphQL have separate primary limits): a resume time and how many limits in a row the API has hit. `rest.rs` and `graphql.rs` check it before sending: a request before the resume time returns `RequestError::RateLimited { resume_at }` with the stored time and reaches no server. `GitHubClient::settle` records every answer. A `RateLimited` answer goes to `note_rate_limit`, which adds a floor when the limit returns after the previous resume time (2, 4, then 5 minutes; GitHub's later time wins) and jitter of up to 20% more, once per answer, then returns that time in place of GitHub's, so every caller waits for the same moment. Answers to requests limited during the same hold don't count as repeats. Any other answer goes to `note_answer`, which ends the API's hold and its count. An answer with `retry-after` (a secondary limit) blocks both APIs. The sync poller, the action queue, and every conversation and PR checks fetch go through the client, so one limit holds for all of them, and their own pauses at the resume time keep working. The gate and the rate-limit classifier read the client's clock (`GitHubClient::with_clock`), so tests move time without waiting (`docs/adr/2026-12-05-retry-limits.md`). The gate also publishes the latest resume time across both APIs through a `tokio::sync::watch` channel each time it changes (`subscribe`). `forward_rate_limit_holds` in `lib.rs` emits it as `rate-limit-hold`, and `get_inbox` returns the current hold as `rateLimitHold`, so the webview's app banner shows a limit any caller hit (`docs/adr/2026-12-05-error-banner-scope.md`).
- **Queries.** GraphQL text lives in `github/queries/*.graphql`, and `include_str!` loads it. Every query selects `rateLimit { cost remaining }`. The activity check builds its batched queries from the `*ActivityFields` and `*StateFields` fragments.

Response shapes observed from the live API are in `docs/api-notes.md`.

## Storage and accounts

Each GitHub account has its own folder, database, credential, and webview data store. The decision is `docs/adr/2026-11-29-per-account-storage.md`, and `docs/adr/2026-12-02-webview-data-folders.md` covers the webview stores on Windows and Linux.

```
<app data dir>/
  active-account          decimal account id, mode 0600
  accounts/               mode 0700
    <account id>/         mode 0700
      gitthreads.sqlite3  (+ -wal, -shm)
      erase-pending       present only while an erase is unfinished
```

Mock mode uses `active-account-mock` and `accounts-mock/` (`Config.active_account_file_name`, `Config.accounts_dir_name`).

- **Paths.** `storage::AccountPaths::new(root, id)` builds every path from the numeric id alone, so a folder name never comes from other input.
- **Pointer.** `storage::active_account::resolve` returns the signed-in account only when the pointer parses as a canonical positive id, the folder exists, and it holds no `erase-pending` marker. Anything else is signed out.
- **One account per database.** A database holds one `account` row, for the account its folder is named after, so no table carries an account id. `AppState.db` holds that account's connection while the session holds an account, and `None` while signed out, so no code path for one account can read another's data. Every reader finds the account through `account::get(conn)` and treats a closed database as signed out. The decision is `docs/adr/2026-11-30-single-account-database.md`.
- **Webview store id.** `storage::webview_store_id(mock_mode, account)` hashes a fixed namespace, the build mode, and the account id (or a fixed value for no account), so it is stable and no file stores it.
- **Webview store on Windows and Linux.** Only macOS has WebKit data stores named by an id. Elsewhere the id names a folder, `storage::webview_data_dir(root, store)`, which is `<root>/webview/<uuid>` with `root` from Tauri's `app_local_data_dir()` (`%LOCALAPPDATA%\com.forbetterorworse.gitthreads` on Windows, the app data folder on Linux). The folders sit beside the account folders, not in them, because the sign-in screen's store has no account. `build_content` creates the folder with `storage::create_private_dir` (mode 0700 on Unix) and passes it as `data_directory`.

### Launch

`build_state` (`lib.rs`) calls `auth::session::launch`, which resolves the pointer, opens that account's database, and loads the session. The session is signed in only when both the `account` row and its credential exist. With no usable pointer, the app starts signed out without reading the credential store.

- **Out of date.** When the database's `user_version` is above `db::SCHEMA_VERSION`, `launch` returns `LaunchState::OutOfDate`. Policy: fix forward. An older GitThreads never reads, migrates, or backs up a file a newer one saved. `AppState` is still built, with the database closed and the session signed out, so every command works against a closed database instead of panicking. The UI shows only `OutOfDateScreen`, which offers the in-place update (see "App updates") and a link to `LATEST_RELEASE_URL`. `App` calls `get_launch_state` before reading the session. The decisions are `docs/adr/2026-11-23-out-of-date-launch.md` and `docs/adr/2026-12-02-update-from-out-of-date-screen.md`.
- **Unfinished erases.** After the main window opens, `setup` runs `session::finish_pending_erases`, which finishes each account folder that still holds `erase-pending`: delete its credential, clear the pointer if it names it, remove its webview store, delete the folder. It waits for the window because WebKit's store calls crash the process before its first webview exists (`docs/platform-notes.md`).

## Data model

The database is SQLite through `rusqlite` (bundled), and the code is in `src-tauri/src/db/`. Booleans are `INTEGER` 0/1, timestamps are RFC 3339 `TEXT`, and enums store their `as_str()` text.

| Table             | Primary key           | Holds                                                                                                                                                                      |
| ----------------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `account`         | `id` (GitHub user id) | The one row of per-account state: token expiry, `first_sync_done`, `check_version`, and the polling state (both listings' ETags, interval, high-water mark, last success)  |
| `team`            | `org_login, slug`     | The user's teams, replaced as a set                                                                                                                                        |
| `thread`          | `id`                  | One row per notification thread: GitHub's fields, the user's local state (bookmark, local unread, unsubscribed, Done), and activity-check results (author, state, anchors) |
| `attention_event` | `thread_id, event_id` | One row per event aimed at the user, with `category`, `read`, `cleared`, and the GitHub URL `fragment`. Cascades from `thread`                                             |
| `action_queue`    | `thread_id`           | One row per thread with a triage change GitHub has not received (see "Actions"). No foreign key, because a sync can delete and recreate the thread row                     |
| `alert_rule`      | `scope, key`          | One row per sidebar node whose alert switch the user changed                                                                                                               |
| `conversation`    | `thread_id`           | The cached `Conversation` DTO as JSON, with the `updated_at` it was fetched for and the normalizer `format` it was written in. Cascades from `thread`                      |

### Migrations

`db::open` reads `PRAGMA user_version` first and returns `SchemaTooNew` before writing anything, because switching to WAL is a write. Otherwise it runs every migration in `db::MIGRATIONS` after `user_version`, each in its own transaction that also sets `user_version`.

- The runner turns `foreign_keys` off before migrating. SQLite ignores that pragma inside a transaction, and with it on, the drop step of a create-copy-drop-rename rebuild of `thread` would cascade-delete every event and conversation. Each migration runs `PRAGMA foreign_key_check` before it commits.
- `schema_snapshot.sql` holds the schema of a fresh database. A test fails when it drifts. Regeneration is in `docs/development.md`.
- The rules for changing the schema are in `AGENTS.md` ("Database schema"). Why a migration may clear a derived column: `docs/adr/2026-12-07-derived-column-migrations.md`.
- The database runs in WAL mode with `synchronous` at its default (`FULL`) and `auto_vacuum` off (`docs/adr/2026-12-07-sqlite-durability.md`).

### Thread rules

`db/threads.rs` owns the rules that combine GitHub's state with the user's local state. Its tests cover each rule. In short:

- **Effective unread** is `local_unread OR unread_remote`. Mark as unread sets `local_unread`, and it survives an upsert until newer activity arrives that GitHub reports as read.
- **Anchor.** `threads::attention_anchor` is `COALESCE(unread_since, last_read_at)`: the time the user last read the thread. Marking a thread read in the app saves the old `last_read_at` in `unread_since`, so marking it unread again keeps the same anchor. The activity check filters events by the anchor, and the conversation draws its "New since you last read" divider at it (`Thread.newSince`).
- **Done.** A row with `is_done = 1` is hidden unless it is bookmarked: `list_for_ui` shows rows where `is_done = 0 OR bookmarked = 1`, alerts, the unread count, and the activity-check queue filter `is_done = 0`, and MCP builds on `list_for_ui`. A new reader of `thread` follows the same rule. The rules (`docs/adr/2026-12-04-done-from-done-listing.md`):
  - **Done on GitHub hides the row.** A successful `DELETE` and a thread in the done listing both call `threads::mark_done_on_github_in_tx`: `is_done = 1`, attention events cleared, and an unbookmarked row drops its cached conversation. The row stays, so a later `all=true` listing of the thread is recognized as done.
  - **Relisting.** `apply_page` skips a done row whose listed `updated_at` is not newer than the stored one. A newer one revives it (`upsert_from_notification` sets `is_done = 0`, and `UpsertOutcome.was_done` makes it count as new).
  - **Unlisted rows.** After a complete reconcile, `threads::drop_unlisted_in_tx` deletes each unlisted unbookmarked row (cascading to events and conversation), done or not, and hides each unlisted bookmarked row. GitHub drops old notifications after a few months, so this bounds the hidden rows.
  - Bookmarks exist only locally, because GitHub's API cannot save a notification (`docs/adr/2026-11-18-local-bookmarks.md`).
- **Subscription.** GitHub's notification list carries no subscription state, so `thread.unsubscribed` stores the `ignored` value of the app's last `PUT .../subscription`. Newer activity resets it, because GitHub notifies an ignored thread only after an @mention, assignment, or review request lifts the ignore (`docs/adr/2026-11-26-local-subscription-state.md`).
- **Queue overlay.** `list_for_ui` and `unread_item_count` left-join `action_queue` and show the wanted state without writing the thread row, so deleting a queue row reverts the screen.
- **Preserved on upsert.** Local state and activity-check results survive a notification upsert. Only an activity check changes the activity-check columns.
- **Unread item count.** `threads::unread_item_count` counts unread list items the way the sidebar does. It is the dock badge, the MCP summary's `unreadCount`, and Inbox's badge from `buildNavTree` when nothing is held.

## Credentials and session

The two sign-in methods are decided in `docs/adr/2026-11-17-sign-in-methods.md`, and the scope rule in `docs/adr/2026-11-30-token-scope-allowlist.md`.

- **Store.** One item per account in a `CredentialStore`: `KeychainStore` (the system credential store) in live mode, `FileStore` (mode 0600 files in the data directory) in mock mode. Items are keyed by GitHub user id. Each holds a JSON `Credential`, either `Pat { token }` or `OAuth { access token and expiry, refresh token and expiry }`. The database never holds a token. `Credential`'s `Debug` prints only the variant. `Credential` holds `SecretString` fields and is not `Serialize`. The store writes JSON through a private `String` mirror in `auth/credentials.rs`.
- **Who reads it.** Only `auth/refresh.rs`, and the sign-in path and Replace token's `check_token` in `auth/session.rs`, read the store. Every unit of work (a poll, a conversation fetch) calls `auth::refresh::fresh_access_token(&Auth)` at its start and drops the token when it ends. The action queue worker (`actions.rs`) reads one token for a run of queued actions and keeps it in memory across the short waits between them, so a bulk action reads the store once, not once per thread. It drops the token when the queue goes idle, pauses, or waits on a rate limit, and every sign-in and sign-out restarts the worker (`docs/adr/2026-12-07-action-queue-token.md`). A held token that GitHub rejects takes the stored replacement, or refreshes once. The app always reads a credential under the signed-in account's id.
- **Scope check.** `auth::token::check_scopes` runs at sign-in and Replace token, for tokens and device-flow grants alike. Every granted scope must be in `ALLOWED_SCOPES` (`notifications`, `read:org`, `repo`), and then it reports missing scopes. A restored session skips the check.
- **Replace token.** The webview calls `validate_token` (`auth::session::check_token`) before `sign_in`. It refuses the saved token (`SignInError::SameToken`) before asking GitHub, comparing in Rust through `Credential::has_access_token`, and reports whether the new token is the same account's. The expired sign-in screen calls only `sign_in`, so it can sign in again with the saved token once GitHub accepts it. Device sign-in never reaches `check_token`, so it treats `SameToken` like any other refusal it cannot produce.
- **Device flow** (`auth/device_flow.rs`):
  - It uses its own HTTP client with no redirects and no `Authorization`.
  - The `device_code` stays in Rust; the UI gets only the user code and URL.
  - `AppState.device_flow` holds at most one flow, and starting another cancels it.
  - Success goes through the same `commit_sign_in` path as a token.
  - Failures arrive as the `device-sign-in-failed` event.
- **OAuth refresh** (`auth/refresh.rs`). `Auth` is shared by sync, the action queue, and conversation fetch. A refresh rotates both tokens and kills the old pair, so:
  - **Single flight.** The refresher takes `refresh_lock`, re-reads the credential, and refreshes only if it still needs to. Waiters get the token the first caller stored.
  - **Save first.** The refresher writes the new pair to the store before it uses the new access token. A failed write sends nothing.
  - **Lock order.** Session lock, then the refresh lock. `commit_sign_in` and `sign_out` hold `Auth::lock_credential()` while they change the credential, so a refresh in flight never writes an old pair over a new sign-in.
  - **401.** Each unit of work refreshes once and retries once after a `401`. A second `401`, a refused refresh, or a PAT with a `401` sets the session to `tokenInvalid`, and the sign-in screen replaces the app.
- **Sign-in** (`commit_sign_in` in `commands/session.rs`, `session::complete_sign_in`). Under the session write lock, in order:
  1. Refuse a different account than the one the session holds (`SignInError::OtherAccount`).
  2. Finish an unfinished erase of this account.
  3. Open or create the account's database.
  4. Save the credential.
  5. Write the `account` row.
  6. Write the pointer last.

  A failure restores the previous credential and leaves the pointer and connection as they were. Because launch needs both the pointer and the credential, a crash midway starts signed out, never signed in to the wrong account. Then the app switches to the account's webview store, emits `session-changed`, and starts sync (`AppState::start_sync_after_sign_in`). Sign-in sends `GET /user` once and fetches no teams; the sync launch fetches them (`docs/adr/2026-12-07-team-fetch-at-launch.md`).

- **Sign-out** (`session::sign_out`). Stops sync, then in one transaction resets `first_sync_done`, drops the action queue, and deletes the credential, committing only when the delete succeeded. A refused delete (the user denied the credential store's prompt) rolls back and leaves the user signed in (`SignOutError::CredentialAccess`). Then it closes the database and clears the pointer. The account folder and its webview store stay, so signing back in finds everything (`docs/adr/2026-11-26-local-data-retention.md`).
- **Erase account data** (`session::erase_account_data`). Erases only the account the session holds. The command takes no arguments, so a page cannot name another account. It writes `erase-pending`, deletes the credential, closes the database, and clears the pointer, without reading the database, so a damaged one is erased too. On Windows and Linux it also clears the current webview's browsing data before the window leaves the account's store (`window::clear_content_data`), because Linux keeps a data folder's web context in memory until the app quits (`docs/platform-notes.md`, "Windows and Linux"). A spawned task then waits for the old webview to be released, removes its store (`window::remove_store`), and deletes the folder. Any failed step leaves the marker, which keeps the account signed out until the next launch finishes the erase.

## Commands and events

Commands are wrapped in `src/ipc/commands.ts`, where `CommandTable` maps each command name to its arguments and result. Events are wrapped in `src/ipc/events.ts`. Tauri rejects with the serialized Rust error, so a typed error such as `SignInError` arrives as a plain tagged object. The wrappers do not catch it.

| Area                | Commands                                                                                                                                          |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Launch and session  | `get_launch_state`, `get_session`, `validate_token`, `sign_in`, `start_device_sign_in`, `cancel_device_sign_in`, `sign_out`, `erase_account_data` |
| Inbox and sync      | `get_inbox`, `refresh_inbox`, `check_now`                                                                                                         |
| Triage              | `mark_read`, `mark_unread`, `mark_done`, `unsubscribe`, `subscribe`, `set_bookmarked`, `set_attention_read`, `clear_attention`                    |
| Action queue        | `queued_action_count`, `send_queued_actions`                                                                                                      |
| Links               | `open_link`, `open_on_github`, `thread_link`                                                                                                      |
| Conversations       | `get_cached_conversation`, `fetch_conversation`, `fetch_pr_checks`, `delete_branch`                                                               |
| Settings and backup | `get_alert_rules`, `set_alert_rule`, `export_data`, `import_data`                                                                                 |
| Window              | `first_screen_rendered`, `quit_app`                                                                                                               |
| App updates         | `get_app_update`, `download_app_update`, `restart_to_update`                                                                                      |

| Event                   | Payload              | Sent when                                                             |
| ----------------------- | -------------------- | --------------------------------------------------------------------- |
| `inbox-changed`         | `InboxChanged`       | A sync or an import changed stored data (see "Held changes")          |
| `actions-failed`        | `ActionsFailed`      | GitHub refused a queued action; carries the reverted rows             |
| `sync-status`           | `SyncStatus`         | The poller's state changed                                            |
| `rate-limit-hold`       | `RateLimitHold`      | The rate-limit gate's latest resume time changed                      |
| `session-changed`       | `Session`            | Sign-in, sign-out, erase, a token turning invalid, a new token expiry |
| `device-sign-in-failed` | `DeviceSignInFailed` | The device flow ended without signing in                              |
| `alert-clicked`         | `AlertClicked`       | The user clicked a desktop alert                                      |
| `app-update-changed`    | `AppUpdate`          | A new version finished downloading and is ready to install            |
| `window-visibility`     | `WindowVisibility`   | The app hid the main window (close to tray) or showed it again        |

A command that waits on the network, disk, or a timer is `async`, because a synchronous command runs on the main thread and freezes the window.

### Bindings

Each UI-facing type in `dto.rs` derives `TS` and exports to `src/ipc/bindings/`. `pnpm gen:types` regenerates them. `i64` fields carry `#[ts(type = "number")]`. The repo commits the generated files, nobody edits them by hand, and Prettier skips them.

## Main window

The app has one native window, `main`, for its whole life, so switching accounts never moves it, changes its Space, or takes it out of full screen. Its content is a child webview (`Window::add_child`, Tauri's `unstable` feature) running in one webview data store, either the held account's or the sign-in screen's. `localStorage` (theme, shortcuts toggle, panel widths) and the HTTP cache (avatars) are per store, so each account keeps its own and the UI needs no account logic. On macOS the store is a WebKit data store, whose API needs macOS 14 (`minimumSystemVersion` in `tauri.conf.json`). On Windows and Linux it is a data folder (see "Storage and accounts"). `docs/platform-notes.md`, "One window, child webviews", explains why the app uses one window and child webviews.

- **Switching** (`window::switch_main_window`). A store is fixed when a webview is created, so each switch builds a new content webview (`content-0`, `content-1`, …) below the current one, where it loads unseen. It becomes visible when its UI calls `first_screen_rendered`, which `App` does once it has something to show (never a blank page or an empty list). Then the old webview is closed. Only the `incoming` webview's report counts.
- **Ordering.** `commit_sign_in`, `sign_out`, and `erase_account_data` release their locks, await the switch, and only then emit `session-changed`. The old webview is gone by then, so it never renders the new session in the old store. The new page reads the session itself.
- **Releasing a store.** WebKit refuses to remove a store while any page uses it, and a page closes only when its `WKWebView` is deallocated, which a pending IPC reply delays. `build_content` attaches an Objective-C associated object to each `WKWebView` whose release signals the dealloc. `window::store_released` waits for it, and `window::remove_store` then retries the removal every 50 ms for about five seconds, because WebKit still refuses it briefly after the release. A command cannot await the release of the webview that invoked it, so erase does it in a spawned task. On Windows and Linux nothing signals the release, so `store_released` resolves at once. `remove_store` deletes the store's folder with the same retry, and a folder already gone counts as removed. The retry covers WebView2, which keeps a data folder's files locked until its browser process exits, a moment after the last webview using the folder closes.
- **Navigation guard.** `window::navigation_guard_plugin()` cancels navigation in any webview of `main` unless the URL is the app's own origin (or the Vite dev server in debug builds).
- **Close.** Closing `main` hides it. In full screen it first leaves full screen and hides when the exit finishes (`MainWindowState.closing`), because a hidden full-screen window keeps its Space on macOS. The window-state plugin restores size and position but not visibility or full screen. Reasons for both: `docs/platform-notes.md`, "Window lifecycle". How the user gets the window back or quits:
  - On macOS the Dock reopens the window (`RunEvent::Reopen`) and Cmd+Q quits.
  - Windows and Linux have neither, so `tray::build` adds a tray icon whose menu has **Open GitThreads** and **Quit GitThreads**. A left click on Windows opens the window.
  - Linux reports no tray clicks, and stock GNOME shows no tray icons, so launching the app again also shows the window (`tauri-plugin-single-instance` calls `window::show_main`). The plugin keys its lock on the bundle identifier, which debug and release builds share, so mock mode leaves the plugin out: its data is separate, and it runs next to an installed copy.
  - On Windows and Linux the account menu also has **Quit GitThreads**, which calls `quit_app` (`app.exit(0)`); queued actions stay in the database for the next launch. The menu reads the platform with `platform()` from `@tauri-apps/plugin-os`, which reads a value `tauri_plugin_os` injects into every webview, so it needs no IPC call or capability permission.
- **Focus.** Content webviews are built with `focused(false)`, because wry activates the app for a focused webview and would pull it in front of the browser after a device sign-in.

## Sync

### Poller (`sync/poller.rs`)

One poll loop per signed-in session. `AppState::start_sync` starts it with the action queue worker, and `stop_sync` stops both. The poller checks a stopped flag under the database lock before every write, so a stopped poller never writes into a closed or replaced database. The loop talks to the app only through the `SyncEvents` and `Sleeper` traits, so tests drive it without Tauri.

- **Launch.** Rebuild derived data when `account.check_version` is below `CHECK_VERSION` (requeue every live thread's activity check and CI link, and keep cached conversations, since no check writes into one; user-owned columns stay), read `GET /user` and `GET /user/teams`, then reconcile. The first launch after a sign-in skips `GET /user`, because the sign-in just read it and stored the account and token expiry; a retried launch, an app start, and a backup import send it. A team fetch that fails for another reason than auth, offline, or a rate limit keeps the stored teams. After a server error, each later poll or reconcile fetches them again, without failing that tick, until a fetch succeeds. A refusal (such as a `403` for a token that cannot read teams) waits for the next launch, so it costs no request per tick. A changed team set requeues the activity check of each live thread that gets a full check (`threads::requeue_full_checks`), because team mentions are classified only among events after the anchor. A thread that gets a state check keeps its result, and CI links never depend on teams (`docs/adr/2026-12-07-narrow-requeues.md`, `docs/adr/2026-12-07-team-fetch-at-launch.md`).
- **Two listings.** GitHub lists a done thread in `all=true` like a read one and ignores `is_done=false`, so the app learns Done from a second listing, the done listing (`DONE_FIRST_PAGE`, `/notifications?all=true&is_done=true&per_page=50`). Every sync applies done pages before `all=true` pages in the same tick, so a thread in both is hidden before `apply_page` sees it. Both listings sort by `updated_at` descending with the same `per_page`, so a done thread on page `k` of `all=true` is within the first `k` done pages. Changing `per_page` in one URL breaks that.
- **Poll** (each tick, every `max(X-Poll-Interval, 60)` s from the previous tick's start). First the done listing's page 1 with `If-None-Match: <PollState.done_etag>`, then `GET /notifications?all=true&per_page=50` with `If-None-Match: <PollState.etag>`, because only the ETag earns a `304` on `all=true`. On a `200` from `all=true`, apply page 1 and follow `Link: rel="next"` while every item on the page is newer than the high-water mark, fetching one more done page (when the done listing returned `200` and has one) before each further `all=true` page. A quiet poll is two `304`s.
- **Reconcile** (at launch and at most once an hour, `WALK_INTERVAL_SECS`). Walk every done page, then every `all=true` page, then re-fetch `all=true` page 1 with the walk's ETag to catch changes made during the walk. Only a complete `all=true` walk runs `finish_reconcile`, which drops threads GitHub no longer lists; an aborted walk drops nothing. A partial done walk is safe, because it only hides threads GitHub lists as done. The reconcile is the only way the app learns about threads read on github.com past `all=true` page 1, or marked Done there past done page 1. The interval uses the wall clock, because a monotonic clock stops while the computer sleeps.
- **Commands** (`SyncCommand`, `run`). Commands that arrive during a unit of work or a wait merge into one, the strongest winning: Stop, then Refresh, then CheckNow. A burst of commands starts at most one unit (`docs/adr/2026-12-07-sync-timing-and-retries.md`).
  - **Refresh.** `refresh_inbox` (`RefreshNow`) starts the next unit at once, as a refresh check, or as a reconcile when one is due. A rate limit in force holds it until the resume time.
  - **Check now.** Window focus (at most once a minute) and the webview's `online` event send `CheckNow`. It starts a unit early only when the last unit failed offline, since that unit never reached GitHub. Otherwise the schedule, or the failure's backoff, covers it.
- **Failures.** After a good listing, a failed activity check or CI-link step leaves its work queued and the tick still succeeds, so a failing stage never reruns the walk. A failure that is not offline, a rate limit, or a refused token (`Failure::Other`) backs off 1, 2, 4, then 5 minutes, repeating the last step until a tick succeeds, and never waits less than the poll interval. A failed launch retries as a launch until its walk has started. After that it retries like a failed reconcile: it polls until the next walk is due, an hour after the last walk started (`docs/adr/2026-12-07-sync-timing-and-retries.md`).
- **Status.** `SyncStatus { lastUpdatedAt, state }`, where `state` is `syncing`, `idle`, `offline` (retry after 30 s), or `rateLimited { resumeAt }` (no request before it; the time is the gate's, which holds the backoff). A `401` sets the session to `tokenInvalid` and ends the loop.

`sync/apply.rs` holds the merge logic, separate from the loop: `apply_page` upserts threads and stores notification-only attention events, `apply_done_page` hides the threads the done listing names (inserting a hidden row for an unknown one, and skipping a listing older than the stored `updated_at`), and `finish_reconcile` drops unlisted threads. Each takes a transaction the caller commits.

### Activity checks (`sync/activity_check.rs`)

A notification says nothing about mentions, review requests, assignments, or the state of the user's own pull requests and issues, so the app reads those per thread with batched GraphQL. The decision is `docs/adr/2026-11-24-batched-activity-check.md`, amended by `docs/adr/2026-12-07-split-failed-batches.md` and `docs/adr/2026-12-07-narrow-requeues.md`.

- **Queue.** Non-Done issues, pull requests, and discussions whose `checked_for` differs from `updated_at`, newest first. A thread is checked once per `updated_at` value.
- **Routing.** A thread never read, or updated after its anchor, gets a **full check** (state plus the latest timeline, `ActivityBatch`, 10 threads per request). Any other thread gets a **state check** (state only, no connections, `StateBatch`, 100 per request). GitHub moves a thread's `updated_at` for every event that notifies the user, so a thread not updated since its anchor has no new event to find.
- **Drain.** `run_checks` runs after every successful tick, one request at a time, inside the tick so alerts compare state before and after it. A run stops when any of these happens:
  - The queue is empty.
  - `graphql_remaining()` drops below `MIN_BUDGET` (200).
  - The run has spent `RUN_POINT_CEILING` (500) points.
  - The next poll is due.

  500 points is a quarter of GitHub's secondary limit of 2,000 points per minute (GitHub's rate limits page, read 2026-11-25). The deadline is not checked before the first request, so every run makes progress.

- **Storing.** `store_facts` keeps the events created after the anchor (`classify::keep_after`), categorizes them (`classify::categorize`), inserts new ones (existing events keep their read and cleared flags), and records the first new event's URL fragment for Open on GitHub. Both stores write `checked_for`. A per-thread error (`NotFound`, `Forbidden`, an unreadable result) marks the thread checked and moves on. Offline, rate limits, and `401` end the run, and unchecked threads stay queued.
- **Failed batches.** A server error or an untyped GraphQL error on a whole request (how GitHub reports a query that timed out) says nothing about any one thread, so the app sends the same threads again in smaller pieces: 100 → 10 → 5 → 1. A thread whose own request still fails ends the run and stays queued. After 3 such failures at the same `updated_at` it is marked checked. The poller counts these per sync session (`CheckFailures`), so a restart or an account switch tries the thread again (`docs/adr/2026-12-07-split-failed-batches.md`).
- **CI links** (`sync/ci_links.rs`). A not-found, forbidden, unreadable, or any other `4xx` answer concerns only that thread's branch, so the app records the thread as looked up with no link and moves on. A server error ends the run, and the thread is retried on the next tick (`docs/adr/2026-12-07-split-failed-batches.md`).
- **Version.** Any change to what a check writes (classification, anchors, fragments, state fields) bumps `CHECK_VERSION`, which makes the next launch recheck every live thread and look up its CI link again. Conversations keep their own `CONVERSATION_FORMAT` (`docs/adr/2026-12-07-narrow-requeues.md`).
- **Limits.** A full check reads:
  - The last 25 timeline items.
  - 10 comments per review.
  - 10 discussion comments, with 10 replies each.

  Events outside that window are missed. User-facing consequences are under "Known gaps" in `docs/behavior.md`.

- **Cost.** Predicted from GitHub's point formula: at most 3 points per full batch of 10 and 1 point per state batch of 100. The live values are unmeasured.

### Classification (`classify/attention.rs`)

`categorize(event, mentions)` gives each event at most one category. The categories and their rules are in `docs/behavior.md` ("GitThreads and GitHub's inbox"). `Mentions` matches `@login` and `@org/team` case-insensitively. `notification_category(reason, subject_type)` covers notifications with no readable events (approval requests, security alerts, and mentions on commits and releases); `apply_page` stores those as one event per notification update. `AttentionCategory::is_whole_thread()` is true for approval requests and security alerts. The item is the thread, so its Mark as done is GitHub's Mark as done. The other four are event categories, whose Mark as done clears events locally.

## Actions (`actions.rs`, `db/action_queue.rs`)

Mark as read, Mark as done, Unsubscribe, and Subscribe change GitHub, so they go through a persistent queue. Mark as unread, Bookmark, and the attention-item commands write only locally. The decision is `docs/adr/2026-11-28-action-queue.md`.

- **Enqueue.** A triage command writes the wanted state to `action_queue` (one row per thread, with the GitHub state at enqueue time as the base) and returns `ActionOutcome`, the rows as they now list. It emits no `inbox-changed`; the UI applies the outcome itself.
- **What is sent.** `requests_for` compares wanted with base, so a toggle back to the base sends nothing.
- **Worker.** One task per session. It sends one request at a time, at least `REQUEST_SPACING` (1 s) apart, each due 1 s after the thread's last change. Time comes from an injected `Clock` and `Sleeper`. After a success it writes the local result and rebases the entry; a change made during the request stays queued.
- **Refusals.** A `4xx` or `5xx` deletes the entry (which reverts the overlay) and emits `actions-failed` with the reverted rows. Reasons carry fixed text, never a response body.
- **Pauses.** Offline, a sign-in problem, a rate limit, or a database failure pauses the worker with every entry kept. Nothing fails.
- **Sync guard.** A poll whose fetch started before a Done was sent can carry newer activity for the thread and revive it. So the poller skips ids queued as Done and ids whose Done succeeded in the last `PENDING_DONE_GRACE` (30 s, longer than the HTTP timeout), re-reading both under the database lock for each page it applies. The next done listing would hide such a thread again anyway.
- **Sign-out.** `send_queued_actions(timeoutMs)` makes everything due and waits for the queue to empty, so `SignOutDialog` can flush before signing out.

## Links (`links.rs`, `commands/links.rs`)

`links::thread_html_url` builds a thread's GitHub page from stored fields. `open_on_github` and `thread_link` add a URL fragment: the first new event's for a thread opened from its divider (only when it was computed for the current anchor), or the item's earliest event for an attention item (`docs/adr/2026-11-26-open-at-event-anchors.md`). `links::event_fragment` accepts only GitHub's known comment and review fragment shapes. A URL must have host `github.com`, otherwise `AppError::ForeignLink`.

## Conversations (`conversation/`)

- **Cache.** `conversation.payload_json` holds the `Conversation` DTO for the `updated_at` it was fetched for, and `conversation.format` the `CONVERSATION_FORMAT` (`conversation/normalize.rs`) it was written in. `fetch_conversation` takes `held_updated_at`, the `fetched_for_updated_at` of the copy the webview shows, or null. When the cache's `updated_at` equals the thread's and the cache's `format` equals `CONVERSATION_FORMAT`, the cache is current and no request is sent. A current cache that also equals `held_updated_at` gives `ConversationAnswer::Unchanged` without parsing the payload, so the webview keeps its copy and the conversation is not parsed or sent again. Any other current cache is returned as `Full`. A stale cache is fetched and replaced. `Unchanged` depends on what the caller holds, because the webview reads `get_cached_conversation` and calls `fetch_conversation` together: a caller that holds nothing, such as the fetch a dev build's second render sends after the first stored a copy, always gets the conversation. Both `cached` and the fetch's lookup copy the payload out and release the database lock before they parse it. A change to the normalizers that would make an older cached payload show less than a fresh fetch bumps `CONVERSATION_FORMAT`, so every cache is refetched on its next open with no requeue. `get_cached_conversation` shows the cache of any `updated_at` immediately and offline, but only when its `format` equals `CONVERSATION_FORMAT` and it parses. Otherwise it returns nothing and the pane shows the loader until the fetch returns, so the pane never shows content that is about to change shape (`docs/adr/2026-12-04-ci-run-matching.md`). Concurrent `fetch_conversation` calls for the same account, thread, and `updated_at` share one fetch (`ConversationFetches`, Tauri-managed state), so opening a thread again while its fetch runs, or a dev build's double render, sends one set of requests. A discussion title search that finds nothing is remembered in the same state for that `updated_at`, so reopening it sends no search until the thread updates.
- **Dispatch.** Issues, pull requests, discussions, and commits use GraphQL (`*Conversation` queries); releases use REST with HTML bodies. A `CheckSuite` thread (a CI notification) is read from its title by `ci_run.rs`. A parsed title leads to a runs request, `GET /repos/{owner}/{repo}/actions/runs?branch=…&status=completed&per_page=30`, and a jobs request, `GET /repos/{owner}/{repo}/actions/runs/{run_id}/attempts/{attempt}/jobs?per_page=100`, sent only when exactly one run matches the title's workflow, branch, outcome (mapped to the run's `conclusion` by `CiRunOutcome`), and attempt (`run_attempt`, 1 when the title names none), the signed-in user as triggering actor, and a narrow window around the notification time. The sync's CI link step sends the same runs request to find the thread's pull request and runs the same match (`ci_run::resolve_match`) on the response. It stores the result on the thread for the `updated_at` it looked up: the kind (`one`, `none`, or `many`) and, for `one`, the run's id, number, github.com URL, head commit, commit headline, and start time (`ci_run_*` columns, derived data outside backups). Opening a thread whose stored match is for its current `updated_at` skips the runs request: one run sends only the jobs request, none or several send nothing. A thread the link step has not reached, or whose runs it could not read, sends both requests. The result is `CiRun.result`: `found`, `noMatch`, or `ambiguous`. An unparsed title makes no request and gives `kind: 'none'`, like every other subject type. Every URL from the Actions responses passes the github.com origin check (`links::require_github`) before it reaches the webview (`docs/adr/2026-12-04-ci-run-matching.md`, `docs/adr/2026-12-04-ci-title-forms.md`, `docs/adr/2026-12-07-stored-ci-run-match.md`). `normalize.rs` turns each into the same timeline of posts, comments, reviews (with review comments as children), commits, and events, in the order GitHub returns them. The `IssueConversation` and `PullRequestConversation` queries list the timeline item types they read in `itemTypes`; the activity check's `IssueActivityFields` reads its own, shorter list (`docs/adr/2026-12-03-conversation-timeline-items.md`).
- **PR checks** (`checks.rs`). `fetch_pr_checks(thread_id)` serves the PR checks section. It reads the thread's pull request number from the local data and sends the `PullRequestChecks` query (`github/queries/PullRequestChecks.graphql`): `statusCheckRollup { state contexts(first: 100) { totalCount nodes } }`, where each node is a `CheckRun` or a `StatusContext`. It returns `PullRequestChecks { state, checks, total_count, checks_url }`. The command always asks GitHub and stores nothing, because a check finishes without moving the thread's `updated_at`. The pane calls it on every open, apart from `fetch_conversation`, so the checks never wait on the timeline pages and never join the conversation cache. `state` is the rollup's result, and it is `None` with an empty `checks` when the head commit has none. A status context maps to the same `Check` shape: `SUCCESS` is completed and successful, `FAILURE` and `ERROR` are completed and failed, `PENDING` and `EXPECTED` are pending, and its `createdAt` is the check's `started_at`. A status, conclusion, or rollup state the app doesn't know reads as unknown, not as an error. `total_count` above `checks.len()` means the query hit the 100-context limit, and `checks_url` (the pull request's `/checks` page) is where the rest are. Every `detailsUrl` and `targetUrl` passes `links::require_github`, and a link off github.com (an external CI) is dropped, so that check has no link. Errors are the `ConversationError` kinds below, with a `401` refreshing an OAuth token once. The webview fetches through `useGithubFetch`. `rateLimited`, `serverError`, `other`, and `offline` show a section banner (`MessageBanner` with `placement="section"`) in place of the checks, with the actions the error catalog lists for each kind. `forbidden`, `restricted`, and `notFound` describe the whole pull request, so the section renders nothing and passes the error to the pane through `onPullRequestError`, which shows it as a pane banner over the saved conversation. The section is `PrChecks` in `src/components/conversation/pr-checks.tsx` (`docs/adr/2026-12-05-pr-checks.md`, `docs/adr/2026-12-05-thread-error-states.md`).
- **Unreadable rows.** The conversation fetches (`fetch_page` and `fetch_commit`) call `GitHubClient::graphql_conversation`, not `graphql`. GitHub answers a query that reaches one node the token cannot read, such as a cross-reference from a repository the token has no access to, with the rest of the data, that timeline node set to `null`, and an error scoped to it. `graphql_conversation` keeps the data when every error is typed `FORBIDDEN` or `NOT_FOUND` and its `path` goes below a subject node (`repository.issue`, `.pullRequest`, `.discussion`, or `.object`) that the data still holds. The normalizer drops null nodes, so only that row is missing. Any other error fails the whole fetch: an untyped error, an error with no `path`, `data: null`, or a null subject node. Untyped errors stay fatal because the result is saved, and a temporary error would leave a hole until the thread updates. The saved copy keeps the row out until the thread next updates, even after the token gains access. PR checks, `PullRequestHead`, and `DeleteRef` keep the strict `graphql` (`docs/adr/2026-12-07-hide-unreadable-rows.md`).
- **Paging.** `fetch_pages` follows the timeline cursor to the end and joins the pages in order. `IssueConversation` reads 100 items per page. `PullRequestConversation` and `DiscussionConversation` read 30, because each item nests up to 50 review comments or replies, and a larger page of a long thread can pass GitHub's 10-second limit. A page that fails with a transient error (`RequestError::is_transient`: no answer in time, a `5xx`, or an untyped GraphQL error) is sent once more after a wait of about 2 s (spread by 0.8 to 1.2 times, through the fetch's `Sleeper`), and the pages already fetched are kept. The first page is sent once, because the pane's retry in the webview is the one retry layer for it and a resend would cost the same. Any other failure, or a second failure, fails the whole fetch, and nothing is cached (`docs/adr/2026-12-04-long-thread-paging.md`, `docs/adr/2026-12-05-retry-limits.md`).
- **Sanitizing** (`sanitize.rs`). Comment HTML from GitHub is untrusted. The rules are:
  - ammonia's defaults plus `details`, `summary`, `g-emoji`, and disabled checkboxes.
  - `class` is kept.
  - `href` is limited to http, https, and mailto.
  - `img src` must be https.
  - Relative URLs are dropped.
  - `style`, event handlers, `script`, `iframe`, `form`, and `object` are removed.
  - Links get `rel="noopener noreferrer"`.
- **Errors.** `ConversationError` is one of:
  - `offline`
  - `notFound`
  - `forbidden`
  - `restricted { org }`
  - `rateLimited { resumeAt }`
  - `serverError`: a GitHub `5xx`, or an untyped GraphQL error such as a query that timed out (`RequestError::is_transient`).
  - `gone`: the thread left the local data. The webview reloads the inbox and shows no error.
  - `sessionEnded`: GitHub rejected the token after the one refresh, or the user is signed out. The session is already `tokenInvalid` or `signedOut`, so the app shows the sign-in screen and the webview shows no error.
  - `other`, with a fixed reason, for the rest: a credential store that can't be read, a subject URL the app can't use, or another `4xx`.
- **Showing errors** (`src/components/feedback/`, `src/hooks/use-github-fetch.ts`). `describeGithubError` in `github-errors.ts` is the error catalog. It maps a `ConversationError`, the target (conversation, pull request, or PR checks), the thread's subject type, whether content shows, and whether that content is an unconfirmed saved copy to a title, description, banner variant, icon, and at most one action id (`retry`, `openOnGithub`, `useToken`). It returns `null` for `gone`, `sessionEnded`, and `offline` with content shown, since the app handles those elsewhere. It also takes `statedAbove`, the errors that banners above already state (the app's rate limit, and for PR checks the pane's refresh error). Every entry is `warning` except missing content from an `other` error, which waits on the reader's Try again and is `critical`. With the same reason above, content on screen gets no message and missing content gets the `muted` variant with the title only. Under a banner with another reason, `critical` becomes `warning`. `describeDeleteBranchFailure` does the same for `DeleteBranchFailure`. Consumers turn action ids into handlers. `MissingContent` draws a message as a blankslate in place of a pane's absent content. `MessageBanner` draws it as a flush pane banner, or as a bordered section banner in place of one section, and draws the `muted` variant as a quiet bordered box, because Primer's `Banner` has no neutral variant. Both are presentational and know nothing of GitHub. `useGithubFetch(fetchName, key, fetcher)` holds the retry rules: it drops a result for a key no longer open, fetches again on reconnect and when the sign-in method changes after `restricted`, and schedules the rest through the retry budget. It returns `autoRetryAt` (the next automatic retry's time) and `retriesUsedUp`, which the catalog reads to pick the message and action. While a read waits to retry after a rate limit, and while that retry runs, it registers in `sync-store`'s `rateLimitWaiters`. `useShownRateLimit` shows the app banner while the gate's time is in the future, any read is registered, or the sync is `rateLimited`, so the banner doesn't drop at the reset when a retry is limited again (`docs/adr/2026-12-05-error-banner-scope.md`). The retry budget (`src/hooks/retry-budget.ts`) is a module-level store keyed by fetch name and key, such as `conversation:<thread id>`, holding `{ failures, nextTryAt, lastFailureAt, detail }`. It outlives the component, so switching threads and back keeps the count. `recordFailure` counts a failure and stores the step that `fetchStep(kind, failures, resumeAt, now)` returns. A success calls `clearBudget`, and an entry whose last failure is older than 30 minutes reads as empty. Only `rateLimited`, `serverError`, and `other` count. For `rateLimited` and `serverError`, the first six failures schedule automatic retries, and the seventh uses the budget up. A server error waits 15 s, 30 s, 1, 2, 4, then 5 minutes. A rate limit retries exactly at the error's `resumeAt`, the gate's time, which already holds the backoff and jitter. `other` has no automatic retries and no wait, and its budget is used up at the fourth failure. Every server error wait is spread by 0.8 to 1.2 times (`jittered`). A remount restores the stored error and sends no request while the budget is waiting or used up (`docs/adr/2026-12-05-retry-limits.md`). `useConversation` keeps a failed refresh's error beside the saved copy, and `ConversationPane` shows one pane banner at a time: a link failure, then the error, then new updates (`docs/adr/2026-12-05-thread-error-states.md`, `docs/adr/2026-12-05-server-error-retries.md`).
- **Restricted orgs (provisional).** A `Forbidden` message containing `RESTRICTION_MARKER` becomes `Restricted { org }` for an OAuth session (a classic token is exempt from OAuth App restrictions). The marker follows GitHub's documented wording; the real text is unconfirmed. The message itself never reaches the UI.
- **Delete branch** (`delete_branch.rs`). Refetches the pull request's head with the small `PullRequestHead` query (`url merged headRefOid headRef { id name target { oid } } headRepository { defaultBranchRef { name } }`, no timeline; never the cache) and runs `DeleteRef` only when the PR is merged, the head branch still points at the PR's head commit, and it is not the default branch. A failure is a `DeleteBranchError { failure, pull_request_url }`, where `DeleteBranchFailure` is one of three kinds: `refused { reason }` for a rule above, `githubDenied { message }` for GitHub's own refusal such as branch protection, and `request { error }` carrying a `ConversationError` for the rest (`offline`, `rateLimited`, `sessionEnded`, `serverError`, `other`, and `gone`). The copy for each is in the error catalog, and `DeleteBranchBanner` offers Delete branch again only for `request` failures. `DeleteBranchBanner` counts each failed press in the retry budget under `deleteBranch` and the thread id, and `deleteBranchStep` returns the step: a server error waits 15 s, then 30 s, a rate limit waits for the reset, and offline waits for the app to be online. While a wait runs, the button is `aria-disabled` and described by the box's message. After the third failure `describeDeleteBranchFailure` returns no `deleteAgain` action. The stored failure is the budget entry's `detail`, so the box shows again when the thread is reopened within the budget's 30 minutes.

## Backup (`backup/`, `commands/backup.rs`)

A backup is a JSON file of the signed-in account's local data: threads, attention events, alert rules, and the UI preferences the webview passes in. It holds no credential, queue, conversation cache, or derived data. The decision is `docs/adr/2026-11-26-local-data-retention.md`.

- **Rust owns the file.** The native dialog runs in Rust, and the webview never sees a path or the contents, so no `dialog:*` capability is granted. The file is written with mode 0600.
- **Trust boundary.** An imported file is untrusted. `import::validate` parses it with typed structs, and URL fields must start with `https://github.com/` (or `https://avatars.githubusercontent.com/` for avatars), so a hand-edited file cannot make `open_link` open another site.
- **Merge.** One transaction, and nothing local is deleted. The file must belong to the signed-in account. Conflicts resolve as described in `docs/behavior.md` ("Data"). Import stops sync during the merge, then emits `inbox-changed` with `source: 'import'`.
- **Versions.** `BACKUP_VERSION` is 1. A newer file is refused as `tooNew`. A migration that changes a user-owned column updates the backup code too (`AGENTS.md`, "Database schema").

## App updates (`app_update.rs`, `commands/app_update.rs`)

Rust checks for a new version, downloads it, and installs it. The decisions and their alternatives are in `docs/adr/2026-12-02-app-updates.md`. Only `tauri-plugin-updater` is used, and the webview has no `updater:*` permission: it calls `get_app_update`, `download_app_update`, and `restart_to_update` and listens for `app-update-changed`.

- **Checks.** `app_update::run` checks at launch, then 4 hours after the start of each check by the wall clock (`Clock`), sleeping at most 15 minutes at a time so a computer that slept does not delay the next check. It runs whatever the session state. A failed check or download logs one line and waits for the next check, with no UI.
- **One check at a time.** `AppUpdates` holds the source, the package store, and a `tokio::sync::Mutex<()>` check lock behind an `Option` that is `None` when the endpoint is `Off`. `run` holds the lock across each `check_once`, and `download_now` takes it too. `check_once` returns `Ok(CheckOutcome::{Ready, NoNewer})` or `Err(CheckFailure::{Offline, Check, Download})`, each failure carrying its log line. `VersionSource` errors are `SourceError { offline, reason }`, and `PluginSource` sets `offline` for a `tauri_plugin_updater::Error::Reqwest` that `is_connect()` or `is_timeout()`, the rule `github/mod.rs` uses.
- **State.** `UpdateState` holds the running version, the ready version, and whether an install runs. The running version is `app.package_info().version`, not `CARGO_PKG_VERSION`, because a build with `--config '{"version":...}'` changes only the first, and the updater compares against it. The ready version has to be newer than the running one, and a newer download replaces it only after it verifies, so a failed download keeps the ready one.
- **Package.** A download is written to `<app cache dir>/updates/<version>.update` (`PackageStore`, created with `storage::create_private_dir`) and the folder is deleted at launch. `Update::install` verifies the bytes again before installing.
- **Source.** `VersionSource` hides the network from the loop. `PluginSource` builds the updater on every check, with a version comparator that accepts only a version newer than the newest the app has, and `requireSignedVersion` on in `tauri.conf.json`, which makes the plugin reject a package signed for another version than the one `latest.json` announces. Endpoint and public key are in `plugins.updater` in `tauri.conf.json`; `releases/latest` skips drafts and prereleases.
- **Where it checks.** `Config.update_endpoint`: `Release` in release builds; `Off` in debug builds, so an unbundled dev binary is never replaced. A debug build in mock mode uses `Loopback(url)` when `GITTHREADS_UPDATE_URL` is a loopback URL. Release builds ignore the variable.
- **Install at quit.** The `RunEvent::Exit` handler calls `install_on_exit`, which installs the ready version when `installs_on_quit` is true. It is false for a `.deb` install (`pkexec` asks for a password) and for a macOS app whose bundle or folder the user cannot write (the plugin falls back to an administrator prompt). Windows installs with `restart_after_install(false)` so the installer does not reopen the app.
- **Download now.** `download_app_update` (used only by `OutOfDateScreen`) takes the check lock, returns the status at once when a version is ready, and otherwise runs `check_once`. The outcomes are:
  - `Ready` resolves with the status.
  - `NoNewer`, or checks off, rejects with `NoNewerVersion`.
  - `Offline` rejects with `Offline`.
  - Any other check or download failure logs the same line as the loop and rejects with `DownloadFailed`.

  A click that arrives while the background check downloads waits on the lock, then finds the version ready and downloads nothing.

- **Restart to update.** `restart_to_update` runs `begin_install` (`NotReady` when nothing is ready or an install already runs), installs inside `spawn_blocking`, then calls `AppHandle::request_restart()`. A failure clears the install flag and returns `InstallFailed`; the reason goes to the log only. Because the install flag stays set, the restart's own `Exit` does not install a second time. On Windows a successful install exits the process, and the installer reopens the app.

## About (`src/components/settings/about-settings.tsx`)

The About section of the Settings page (`SettingsSection` `about`) runs entirely in the webview and makes no network call.

- The version is `currentVersion` from `useAppUpdateStore`. The section renders nothing until the store has loaded.
- The release notes come from `CHANGELOG.md`, which release-please rewrites in the release pull request together with the version bump, so the changelog bundled into a build always has a section for that build's version. `about-settings.tsx` imports it with Vite's `?raw` suffix, and `parseReleaseNotes` (`release-notes.ts`) returns the section whose heading matches the running version, with the commit and pull request links removed from each entry. It returns `null` when no section matches.
- **Copy diagnostics** reads `platform()`, `version()`, and `arch()` from `@tauri-apps/plugin-os`, which read values the plugin injects into every webview (no IPC call or permission), and writes them with `navigator.clipboard`.
- Links open through `openLink`, with `OpenLinkFallback` when it rejects. Their addresses are in `src/release-page.ts`.

## Desktop alerts (`alerts.rs`, `db/alert_rules.rs`)

Rust sends every alert, so Rust owns the rules. What alerts and the defaults are in `docs/behavior.md` ("Desktop alerts"). Delivery and the badge on each system: `docs/platform-notes.md`.

- **Rules.** `alert_rule (scope, key, enabled)` with `scope` one of `group`, `category`, `owner`, `repo`. A node alerts only when it and every node above it are On. `alert_rules::list` fills in defaults for missing rows.
- **Baseline.** Just before a unit's first write that can change an alert (a listing or done page, or an activity check), the poller captures thread rows, uncleared event keys, and the `last_success_at` the unit started with. A failed unit keeps the baseline for the next one. After a successful unit that flushed a change, `alerts::new_alert_items` compares before and after; a unit that wrote nothing reads neither, so a quiet poll costs no database scan. A new write path that can raise an alert must capture the baseline first (`Syncer::capture_baseline`), or its alerts are lost. The first sync after sign-in raises none.
- **Home list.** `alerts::home_of` mirrors `homeOf` in `src/inbox/home-of.ts`, so an alert follows the same list the sidebar puts the thread in.
- **Posting.** Up to 3 alerts per tick, else one summary alert. Alert data holds ids only (`threadId`, `category`, `accountId`), never a title or URL.
- **Clicks.** The click handler is registered in `setup` before sync starts, because the plugin tracks only alerts shown after a handler exists. A click shows the window and emits `alert-clicked`. `click_target` turns anything but a valid alert of the active account into the summary target, and `handleAlertClick` (`src/inbox/handle-alert-click.ts`) opens the item's list or Inbox.

## UI state

Zustand stores in `src/store/`. Components read them through hooks.

- `session-store`: the session and sign-in, sign-out, and erase actions. Follows `session-changed`. `signOut` never rejects; a failure lands in `signOutError` for a banner.
- `sync-store`: `syncStatus`, the only place it lives, `rateLimitResumeAt`, and `rateLimitWaiters`. Follows `sync-status` and `rate-limit-hold`. At launch it takes the status and rate limit from the one `get_inbox` the app shell sends for `inbox-store`; an event that arrived first wins. Components select only the fields they show, because the status changes on every finished check. `useRateLimitHold` reads the resume time while it is in the future and renders again when it passes. `useShownRateLimit` decides whether the app banner shows a rate limit.
- `window-focus-store`: whether the main window is focused, which decides whether a sync is shown or held.
- `window-visibility-store`: whether nobody can see the main window: minimized or not visible (read with `isMinimized` and `isVisible` on resize, focus changes, and `window-visibility`), or the page reports `hidden`. A minimize raises a focus change on macOS and a resize on Windows and Linux, and the app's own hide and show raise no native event, hence `window-visibility`. `useConversation` holds an update's refetch while hidden (`docs/behavior.md`, "New notifications").
- `inbox-store`: the thread snapshots, held changes, and optimistic actions (below).
- `view-store`: what the user is looking at: screen, sidebar list (`NavKey`), filters, search, selection, focused and open item, banners, expanded sidebar parents.
- `preferences-store`: theme and the single-key shortcuts toggle, in `localStorage` (per webview store, so per account).

### Held changes

The list must not move while the user reads it. So `inbox-store` keeps two snapshots: `threads` (what the screen shows) and `incoming` (the newest data, while held).

- On `inbox-changed` the store refetches with `get_inbox`. It shows the result at once when the window is not focused or the source is `firstSync`, `refresh`, or `import`; otherwise it only sets `incoming`.
- `newItems(shown, incoming)` decides which held items are new notifications: unread items with activity the screen lacks. It drives the footer button, the announcement, and the blocked actions. Why the app holds changes, and what it blocks, is in `docs/behavior.md` ("New notifications").
- `loadHeldItems` (`src/inbox/load-held-items.ts`) and the conversation pane's Load button call `showHeld()`.

### Optimistic actions

`applyAction(kind, keys)` writes a `pending` patch first, so the screen changes at once, then calls the command. A success applies the returned `ActionOutcome` to both snapshots, but copies only the fields that action owns (`takeOwnFields`), so held changes stay held. A rejection clears the patch and shows the failure banner. `actions-failed` restores the reverted rows. `runTriageAction` (`src/inbox/run-triage-action.ts`) is the one entry point for row buttons, the bulk bar, and keys: it blocks Mark as done and Mark as read on a thread with new updates, does nothing offline, and keeps the selection and open item consistent.

### Derivations (`src/inbox/`)

Pure functions, each with its own tests:

- `homeOf(thread)`: the one list that holds a thread.
- `buildNavTree(threads, accountLogin)`: the sidebar groups and unread counts.
- `selectItems(threads, view)`: the list items of a view, with search, filters, and sort. An attention item's key is `<threadId>:<category>`; a thread item's key is the thread id. Search matches titles and exact pull request or issue numbers, with or without `#` (`docs/adr/2026-11-30-conversation-content-search.md`, `docs/adr/2026-12-04-search-by-number.md`).

- `sectionStarts(items, today)` (`src/inbox/date-sections.ts`): for each item of a newest-first list, the date section it opens, or `null`. `today` is local midnight, from `useStartOfToday`, which moves at midnight and is read again when the window's focus changes.

### Thread list layout

`ThreadList` virtualizes its rows with TanStack Virtual, one virtual item per list item. A row that opens a date section is taller by `HEADER_HEIGHT`, and the `SectionHeader` draws in that space, so virtual indexes stay item indexes for keyboard movement, range selection, and `aria-rowindex`. `rowOffsets` holds each row's top in pixels. When the list changes, the scroll offset shifts by the pixel change of the focused row, or of the first visible row, and `useRowMotion` places a leaving row at its old offset. Headers are `aria-hidden`, because each row's accessible name already ends with its relative time.

The sidebar is built on Primer's `TreeView` (`docs/adr/2026-11-28-sidebar-tree-navigation.md`).

### Keyboard and focus

`src/hooks/use-keyboard-shortcuts.ts` installs two `document` listeners. The capture-phase one owns the pane keys (`1` to `3`), `/`, and `?`, because Primer's `TreeView` type-ahead stops every printable key on a focused tree item. The bubble-phase one owns `Escape` and the letter keys, and skips default-prevented events, so tree type-ahead keeps working. Single-key shortcuts are off by default. Focus the app moves goes through `focusWithRing` (`src/hooks/focus-pane.ts`), because WebKit draws no focus ring for script focus after a mouse click (`docs/platform-notes.md`, "Keyboard").

### Screen reader announcements

Primer's `Banner` has no live role, so the polite live region (`src/components/live-region/`) is the only channel that speaks, through `announce()`. Each message has one source:

- A `Banner` or a `MissingContent` that appears while focus is elsewhere announces its own text through `useAnnounceOnShow`. Neither has a live role.
- A result that replaces the control the user pressed takes focus instead, such as Delete branch's result box (`PanelPrompt`, named by its title). When Try again unmounts its own button, focus moves to the region that holds the result, and then to the new message if the retry fails too. `MissingContent`'s root is a group named by its title and described by its description, so the focus move reads the message, and a failed retry is not announced again. A pane banner over content the user may be reading is announced and never takes focus.
- Triage results are announced from the end of `applyAction`, so every way of triggering an action speaks the same text.
- New notifications are announced from the `inbox-changed` handler, once per item version.

## Agent access (`mcp/`)

`gitthreads --mcp` serves read-only MCP tools over stdio (`rmcp`). `main.rs` branches before any Tauri code, so no window, poller, or dock icon exists in this mode.

- **Boundary.** `mcp` imports only `config`, `db`, `dto`, `links`, and `storage`, so it has no network or credential code. A test in `mcp/mod.rs` enforces the list. New tools must stay read-only.
- **Database.** Each tool call resolves the active-account pointer and opens that account's database with `db::open_read_only`, so the server follows sign-ins and account switches in the app. A schema version that differs from the server's own is an error that asks the user to restart the stale side.
- **Tools** (`mcp/tools.rs`, queries in `mcp/queries.rs`). They filter `threads::list_for_ui`, so counts and unread state match the app, and a Done thread that is not bookmarked is not found.

| Tool                | Input                                                                                                    | Result                                                                                            |
| ------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `get_inbox_summary` | none                                                                                                     | `lastUpdatedAt`, `account.login`, `mockMode`, `unreadCount`, `attention`, `bookmarkedCount`       |
| `list_threads`      | `view?` (`inbox`, `attention`, `bookmarked`), `category?`, `repo?`, `unreadOnly?`, `limit?` (default 50) | `lastUpdatedAt`, `total`, `threads` (newest first)                                                |
| `get_thread`        | `threadId`                                                                                               | `lastUpdatedAt`, `thread`, `latestCommentBody`, `conversation` (cached, as plain text, or `null`) |

- **Untrusted text.** Tool descriptions tell the agent that titles, comments, and author names come from other GitHub users and are data.

## Accepted dependency advisories

From `cargo audit` and `pnpm audit --prod`, run 2026-11-23. npm had no known vulnerabilities.

- **RUSTSEC-2026-0459** (`libsqlite3-sys` 0.38.2 through `rusqlite` 0.40.2): uninitialized memory when SQLite opens a database next to a `-wal` file with a different page size. Reachable only through a database file an attacker wrote into the app data directory, since the app opens only its own files. Fix by upgrading to `rusqlite` 0.41 when its API changes are reviewed.
- **RUSTSEC-2026-0543** (`chrono`, unmaintained, no vulnerability): a direct dependency and through `rmcp` and `schemars`. Revisit when a maintained release or a move to `jiff` or `time` is worth it.
- Unmaintained or unsound crates that enter only through Tauri's Linux targets: `proc-macro-error`, `zbus_names`, `zvariant`, `zvariant_derive`, `glib`.
