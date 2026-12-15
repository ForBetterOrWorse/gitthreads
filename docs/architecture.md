# GitThreads architecture

This doc covers which module owns what, how data flows between modules, and the rules that hold across them. `docs/behavior.md` describes what the app does in user terms. `docs/platform-notes.md` holds the facts about the webviews, the operating systems, and Tauri that shape the code. Unit tests pin down edge cases, exact strings, and per-field rules, so this doc names the module that owns each and leaves the detail to the tests.

The Rust core owns everything that touches GitHub or the disk: the token, all HTTP, the SQLite database, background polling, classification, desktop alerts, and the dock badge. The React UI holds an inbox snapshot in Zustand stores, calls typed Tauri commands, and listens to events.

## Module map

Rust core, `src-tauri/src/`:

| Path                                                                                                                                                                 | Owns                                                                                                                        |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `main.rs`, `lib.rs`                                                                                                                                                  | Entry point (`--mcp` branches off before any Tauri code), builder, plugins, `setup`, command handlers                       |
| `config.rs`                                                                                                                                                          | `Config`: API, GraphQL, OAuth, and changelog feed URLs, OAuth `client_id`, mock mode, credential service, file names        |
| `storage.rs`                                                                                                                                                         | Per-account paths, the active-account pointer, webview data store ids                                                       |
| `state.rs`, `error.rs`, `dto.rs`                                                                                                                                     | `AppState`; `AppError` and the serializable error enums; types the UI sees (serde camelCase, ts-rs)                         |
| `github/` (`mod.rs`, `rest.rs`, `graphql.rs`, `limits.rs`, `notification.rs`, `teams.rs`, `queries/`)                                                                | `GitHubClient`, REST and GraphQL calls, rate-limit mapping, notification types, GraphQL query text                          |
| `auth/` (`token.rs`, `credentials.rs`, `session.rs`, `refresh.rs`, `device_flow.rs`)                                                                                 | Token validation and scope check, credential stores, session and launch, OAuth refresh, device sign-in                      |
| `db/` (`mod.rs`, `migrations/`, `schema_snapshot.sql`, and one file per table)                                                                                       | SQLite connection, schema and migrations, queries                                                                           |
| `sync/` (`apply.rs`, `poller.rs`, `activity_check.rs`)                                                                                                               | Merging notification pages, the poll loop, activity checks                                                                  |
| `classify/` (`mod.rs`, `attention.rs`)                                                                                                                               | Attention categories for events and notifications                                                                           |
| `conversation/` (`fetch.rs`, `normalize.rs`, `ci_run.rs`, `sanitize.rs`, `delete_branch.rs`)                                                                         | Conversation fetch and cache, GraphQL to DTO, CI run title parsing and matching, HTML sanitizing, branch deletion           |
| `backup/` (`format.rs`, `export.rs`, `import.rs`)                                                                                                                    | Backup file format, export, validation and merge                                                                            |
| `actions.rs`                                                                                                                                                         | Action queue worker and local triage writes                                                                                 |
| `alerts.rs`                                                                                                                                                          | Desktop alert triggers, posting, clicks, the dock badge                                                                     |
| `links.rs`                                                                                                                                                           | GitHub page URLs for threads and event fragments                                                                            |
| `changelog/` (`parse.rs`, `sanitize.rs`, `fetch.rs`, `check.rs`)                                                                                                     | GitHub's changelog feed: parsing and sanitizing posts, the token-free feed client, the check loop and cleanup of done posts |
| `app_update.rs`                                                                                                                                                      | New versions: check loop, state, package folder, install at quit                                                            |
| `window.rs`                                                                                                                                                          | The main window, its content webviews, store switching and removal                                                          |
| `tray.rs`                                                                                                                                                            | Tray icon and its Open and Quit menu, built on Windows and Linux only                                                       |
| `commands/` (`session.rs`, `device_sign_in.rs`, `inbox.rs`, `conversation.rs`, `links.rs`, `settings.rs`, `backup.rs`, `window.rs`, `app_update.rs`, `changelog.rs`) | `#[tauri::command]` wrappers                                                                                                |
| `mcp/` (`mod.rs`, `queries.rs`, `tools.rs`)                                                                                                                          | Read-only MCP server. Imports only `config`, `db`, `dto`, `links`, `storage`.                                               |

`src-tauri/build.rs` fails the build when a command in `APP_COMMANDS` has no matching `allow-<command>` permission in `capabilities/default.json`.

UI, `src/`:

| Path                                  | Owns                                                                                                                                                                                    |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `main.tsx`, `app.tsx`                 | Primer setup, theme provider, the launch and session gate, alert click handling                                                                                                         |
| `ipc/`                                | Generated types (`bindings/`), typed `invoke` wrappers (`commands.ts`), typed `listen` wrappers (`events.ts`)                                                                           |
| `store/`                              | Zustand stores (see "UI state")                                                                                                                                                         |
| `inbox/`                              | Pure derivations (home list, nav tree, list items) and the shared action runners                                                                                                        |
| `hooks/`                              | Keyboard shortcuts, focus helpers, `useGithubFetch` (the shared rules for reading from GitHub)                                                                                          |
| `components/`                         | Screens and components: sign-in, app shell, nav tree, thread list, conversation, settings, dialogs, live region, and `feedback/` (`MissingContent`, `MessageBanner`, the error catalog) |
| `changelog/`, `components/changelog/` | Post filtering and search (`select-posts.ts`), and the changelog screen: type list, post list, post pane                                                                                |
| `release-page.ts`                     | The project's GitHub addresses (latest release, all releases, new issue, license), the only place they live                                                                             |
| `test/`                               | Test setup and the `mockIPC` helper                                                                                                                                                     |

The mock server, `mock-server/`, is a seeded generator, in-memory state, and MSW handlers for REST, GraphQL, and the OAuth device flow, served on `127.0.0.1:4010`. `docs/development.md` explains how to use it.

## GitHub access

Only Rust calls GitHub. `src-tauri/src/github/` holds one `GitHubClient`, built from `Config`, with a shared `reqwest::Client`. These rules are the security boundary for the token:

- **Origins.** `Authorization: Bearer` is attached per request, and only when the URL's origin equals the configured API or GraphQL origin. `rebase_url` reduces a URL from a GitHub response (`Link`, `subject.url`, a release URL) to path and query and rebuilds it on `config.api_url`. The OAuth origin (`oauth_url`) never receives `Authorization`.
- **Transport.** `https_only(true)` in live mode (off in mock mode, because the mock server is plain HTTP). The client follows redirects only within the same origin. The timeout is 20 s.
- **Secrets in output.** The app never logs the token, returns it to the webview, or puts it in an error. Every token is a `secrecy::SecretString`, which has no `Serialize`, no `TS`, and a redacted `Debug`, so a token in a command result, an event, or a binding does not compile. The raw value is read (`expose_secret`) only in `auth/credentials.rs`, `auth/token.rs`, `auth/refresh.rs`, and `github/mod.rs`. The test `should_expose_token_values_only_where_they_are_sent_or_stored` in `auth/mod.rs` enforces that list (`2026-12-03-token-containment-guards.md`). Debug builds log one line per request (method, path, status, rate-limit headers) from `read_response` in `github/mod.rs`, with no token, other headers, or body. Errors shown to the user carry fixed text, never a response body. In the webview, a pasted token lives only in `TokenPanel` component state: a password input with `autoComplete="off"`, cleared when the command resolves or the panel unmounts.
- **Overrides.** `Config::from_vars` holds the override rules. Only debug builds with `GITTHREADS_MOCK=1` accept the `GITTHREADS_*` URL overrides, and only for loopback hosts. Release builds ignore every variable. Mock mode refuses real-shaped tokens (`has_real_token_shape` in `auth/token.rs`).
- **Headers.** `Accept: application/vnd.github+json` (overridable per request for release HTML), `X-GitHub-Api-Version` set from the `API_VERSION` constant in `src-tauri/src/github/mod.rs`, `User-Agent: GitThreads`.
- **Errors.** `limits::classify` maps every response to a `RequestError`: `Offline`, `RateLimited { resume_at }`, `Forbidden`, `Unauthorized`, `NotFound`, or `Http`. A GraphQL `errors` array maps the same way (`RATE_LIMITED`, `NOT_FOUND`, `FORBIDDEN`). The client records every GraphQL response's `rateLimit.remaining`, and the activity check budgets against it through `GitHubClient::graphql_remaining()`.
- **Rate-limit gate.** `RateLimitGate` (`github/limits.rs`) is shared by every caller of `GitHubClient` and keeps one hold per API, because REST and GraphQL have separate primary limits. A request before the hold's resume time returns `RateLimited` without reaching GitHub, so the poller, the action queue, and every conversation and PR checks fetch wait for the same moment. Repeated limits add a growing floor and jitter to GitHub's resume time, any other answer ends the hold, and a secondary limit (`retry-after`) holds both APIs. The gate reads the client's clock (`GitHubClient::with_clock`), so tests move time without waiting. It publishes its latest resume time, which `lib.rs` emits as `rate-limit-hold` and `get_inbox` returns as `rateLimitHold`, so the app banner shows a limit any caller hit (`docs/adr/2026-12-05-retry-limits.md`, `docs/adr/2026-12-05-error-banner-scope.md`).
- **Queries.** GraphQL text lives in `github/queries/*.graphql`, and `include_str!` loads it. Every query selects `rateLimit { cost remaining }`. The activity check builds its batched queries from the `*ActivityFields` and `*StateFields` fragments.

- **The changelog client carries no token.** `changelog::fetch::FeedClient` is a second `reqwest::Client`, for GitHub's public changelog feed. It sends no `Authorization` header and imports nothing from `auth` or `github`. It is not the GitHub API, so `RateLimitGate` does not apply to it (see "Changelog").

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

| Table                | Primary key           | Holds                                                                                                                                                                                                                                                    |
| -------------------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `account`            | `id` (GitHub user id) | The one row of per-account state: token expiry, `first_sync_done`, `check_version`, and the polling state (both listings' ETags, interval, high-water mark, last success)                                                                                |
| `team`               | `org_login, slug`     | The user's teams, replaced as a set                                                                                                                                                                                                                      |
| `thread`             | `id`                  | One row per notification thread: GitHub's fields, the user's local state (bookmark, local unread, unsubscribed, Done), and activity-check results (author, bot opener `bot_login` and `bot_avatar_url`, `opened_at`, `has_person_reply`, state, anchors) |
| `attention_event`    | `thread_id, event_id` | One row per event aimed at the user, with `category`, `read`, `cleared`, and the GitHub URL `fragment`. Cascades from `thread`                                                                                                                           |
| `action_queue`       | `thread_id`           | One row per thread with a triage change GitHub has not received (see "Actions"). No foreign key, because a sync can delete and recreate the thread row                                                                                                   |
| `alert_rule`         | `scope, key`          | One row per sidebar node whose alert switch the user changed                                                                                                                                                                                             |
| `auto_done_rule`     | `rule`                | One row per Auto-done switch that is On, with `enabled_at`, the time it was turned on. No row means Off. Backups carry it                                                                                                                                |
| `auto_done_bot`      | `login`               | One row per bot the user gave its own Auto-done switches, with `added_at`. `login` is normalized (lowercase, no `[bot]`). Backups carry it                                                                                                               |
| `auto_done_bot_rule` | `login, rule`         | One row per switch that is On for a listed bot, with `enabled_at`. `rule` is a `bot-*` switch. Removing a bot deletes its rows. Backups carry it                                                                                                         |
| `conversation`       | `thread_id`           | The cached `Conversation` DTO as JSON, with the `updated_at` it was fetched for and the normalizer `format` it was written in. Cascades from `thread`                                                                                                    |
| `changelog_post`     | `guid`                | One row per changelog post: title, URL, `published_at`, `kind`, `products` as JSON, the sanitized `body_html`, and the user's `read`, `seen`, and `done` flags. Public data, so it has no backup entry (see "Changelog")                                 |

### Migrations

`db::open` reads `PRAGMA user_version` first and returns `SchemaTooNew` before writing anything, because switching to WAL is a write. Otherwise it runs every migration in `db::MIGRATIONS` after `user_version`, each in its own transaction that also sets `user_version`.

- The runner turns `foreign_keys` off before migrating. SQLite ignores that pragma inside a transaction, and with it on, the drop step of a create-copy-drop-rename rebuild of `thread` would cascade-delete every event and conversation. Each migration runs `PRAGMA foreign_key_check` before it commits.
- `schema_snapshot.sql` holds the schema of a fresh database. A test fails when it drifts. Regeneration is in `docs/development.md`.
- The rules for changing the schema are in `.claude/rules/db.md`. Why a migration may clear a derived column: `docs/adr/2026-12-07-derived-column-migrations.md`.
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

The `thread.head_branch_exists` and `thread.head_branch_deletable` columns are `1` or `0` for a merged pull request once a check has read its head branch, and `NULL` otherwise. Both are derived data with no backup entry. `github/head_branch.rs` holds the one rule for whether a branch can be deleted (`HeadBranchFacts::check`), and every check, the conversation fetch, and Delete branch use it. The list reads it as `Thread.branchDeletable`.

## Commands and events

Commands are wrapped in `src/ipc/commands.ts`, where `CommandTable` maps each command name to its arguments and result. Events are wrapped in `src/ipc/events.ts`. Tauri rejects with the serialized Rust error, so a typed error such as `SignInError` arrives as a plain tagged object. The wrappers do not catch it.

| Area                | Commands                                                                                                                                                                                                                                  |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Launch and session  | `get_launch_state`, `get_session`, `validate_token`, `sign_in`, `start_device_sign_in`, `cancel_device_sign_in`, `sign_out`, `erase_account_data`                                                                                         |
| Inbox and sync      | `get_inbox`, `refresh_inbox`, `check_now`                                                                                                                                                                                                 |
| Triage              | `mark_read`, `mark_unread`, `mark_done`, `unsubscribe`, `subscribe`, `set_bookmarked`, `set_attention_read`, `clear_attention`                                                                                                            |
| Action queue        | `queued_action_count`, `send_queued_actions`                                                                                                                                                                                              |
| Links               | `open_link`, `open_on_github`                                                                                                                                                                                                             |
| Conversations       | `get_cached_conversation`, `fetch_conversation`, `fetch_pr_checks`, `delete_branch`, `delete_merged_branches`                                                                                                                             |
| Settings and backup | `get_alert_rules`, `set_alert_rules`, `get_auto_done_rules`, `set_auto_done_rule`, `get_auto_done_bots`, `add_auto_done_bot`, `remove_auto_done_bot`, `set_auto_done_bot_rule`, `known_bots`, `look_up_bot`, `export_data`, `import_data` |
| Window              | `first_screen_rendered`, `quit_app`                                                                                                                                                                                                       |
| App updates         | `get_app_update`, `download_app_update`, `restart_to_update`                                                                                                                                                                              |
| Changelog           | `get_changelog`, `get_changelog_post_body`, `set_changelog_read`, `mark_changelog_done`, `mark_changelog_seen`, `refresh_changelog`                                                                                                       |

| Event                   | Payload              | Sent when                                                                                                                     |
| ----------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `inbox-changed`         | `InboxChanged`       | A sync, an import, a Delete branch that queued Done, or a Delete merged branches run changed stored data (see "Held changes") |
| `queue-failing`         | `QueueFailing`       | Which queued changes keep failing (the user's action kinds, auto-done) and the next sync time, or that none are               |
| `sync-status`           | `SyncStatus`         | The poller's state changed                                                                                                    |
| `rate-limit-hold`       | `RateLimitHold`      | The rate-limit gate's latest resume time changed                                                                              |
| `session-changed`       | `Session`            | Sign-in, sign-out, erase, a token turning invalid, a new token expiry                                                         |
| `device-sign-in-failed` | `DeviceSignInFailed` | The device flow ended without signing in                                                                                      |
| `alert-clicked`         | `AlertClicked`       | The user clicked a desktop alert                                                                                              |
| `app-update-changed`    | `AppUpdate`          | A new version finished downloading and is ready to install                                                                    |
| `changelog-changed`     | none                 | A changelog check finished                                                                                                    |
| `window-visibility`     | `WindowVisibility`   | The app hid the main window (close to tray) or showed it again                                                                |

### Bindings

Each UI-facing type in `dto.rs` derives `TS` and exports to `src/ipc/bindings/`. `pnpm gen:types` regenerates them. `i64` fields carry `#[ts(type = "number")]`. The repo commits the generated files, and Prettier skips them.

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
- **Status.** `SyncStatus { lastUpdatedAt, state }`, where `state` is `syncing`, `idle`, `offline` (retry after 30 s), `rateLimited { resumeAt }` (no request before it; the time is the gate's, which holds the backoff), `failing { retryAt }`, or `signInUnreadable`. `failing` is the second failed sync in a row of the `Failure::Other` kind, or the first when no sync has ever worked, and carries the time of the next sync. A good sync clears it. `signInUnreadable` is raised by any request that cannot read the saved sign-in (`AuthError::Storage`): the poller stops its automatic retries and waits for `refresh_inbox`. A `401` sets the session to `tokenInvalid` and ends the loop.

`sync/apply.rs` holds the merge logic, separate from the loop: `apply_page` upserts threads and stores notification-only attention events, `apply_done_page` hides the threads the done listing names (inserting a hidden row for an unknown one, and skipping a listing older than the stored `updated_at`), and `finish_reconcile` drops unlisted threads. Each takes a transaction the caller commits.

### Activity checks (`sync/activity_check.rs`)

A notification says nothing about mentions, review requests, assignments, or the state of the user's own pull requests and issues, so the app reads those per thread with batched GraphQL. The decision is `docs/adr/2026-11-24-batched-activity-check.md`, amended by `docs/adr/2026-12-07-split-failed-batches.md`, `docs/adr/2026-12-07-narrow-requeues.md`, and `docs/adr/2026-12-13-read-back-to-anchor.md`.

- **Queue.** Non-Done issues, pull requests, and discussions whose `checked_for` differs from `updated_at`, newest first. A thread is checked once per `updated_at` value.
- **Routing.** A thread never read, or updated after its anchor, gets a **full check** (state plus the timeline back to its anchor, `ActivityBatch`, 10 threads per request). Any other thread gets a **state check** (state only, no connections, `StateBatch`, 100 per request). GitHub moves a thread's `updated_at` for every event that notifies the user, so a thread not updated since its anchor has no new event to find.
- **Drain.** `run_checks` runs after every successful tick, one request at a time, inside the tick so alerts compare state before and after it. A run stops when any of these happens:
  - The queue is empty.
  - `graphql_remaining()` drops below `MIN_BUDGET` (200).
  - The run has spent `RUN_POINT_CEILING` (500) points.
  - The next poll is due.

  500 points is a quarter of GitHub's secondary limit of 2,000 points per minute (GitHub's rate limits page, read 2026-11-25). The deadline is not checked before the first request, so every run makes progress.

- **Storing.** `store_facts` keeps the events created after the anchor (`classify::keep_after`), categorizes them (`classify::categorize`), inserts new ones (existing events keep their read and cleared flags), and records the first new event's URL fragment for Open on GitHub. Both stores write `checked_for`. A per-thread error (`NotFound`, `Forbidden`, an unreadable result) marks the thread checked and moves on. Offline, rate limits, and `401` end the run, and unchecked threads stay queued.
- **Failed batches.** A server error or an untyped GraphQL error on a whole request (how GitHub reports a query that timed out) says nothing about any one thread, so the app sends the same threads again in smaller pieces: 100 → 10 → 5 → 1. A thread whose own request still fails ends the run and stays queued. After 3 such failures at the same `updated_at` it is marked checked. The poller counts these per sync session (`CheckFailures`), so a restart or an account switch tries the thread again (`docs/adr/2026-12-07-split-failed-batches.md`).
- **CI links** (`sync/ci_links.rs`). A not-found, forbidden, unreadable, or any other `4xx` answer concerns only that thread's branch, so the app records the thread as looked up with no link and moves on. A server error ends the run, and the thread is retried on the next tick (`docs/adr/2026-12-07-split-failed-batches.md`).
- **Auto-done.** Right after `store_facts` stores a full check's events, in the same transaction, `auto_done::apply` reads the thread's facts and queues it as Done through `action_queue::set_wanted` when `should_mark_done` says so. A state check never calls it. `should_mark_done` is a pure function of `AutoDoneFacts`, the On switches with their `enabled_at`, and a `Trigger`. `Trigger::Sync` needs the thread's `updated_at` to be later than the switch's `enabled_at`. `Trigger::UserAction` counts as new activity itself. `rule_for` picks the one switch for a pull request or issue by state, then `is_author`, then `bot_login`. A bot's `bot-*` switch reads that bot's own `auto_done_bot_rule` rows when the bot is listed, and the group's `auto_done_rule` rows otherwise (`AutoDoneSwitches::enabled_at`). Opened by you, Pull requests merged also needs `head_branch_exists = 0`. An uncleared `mention` event blocks it. An open thread matches only an opened switch (`*-opened`), and only under `Trigger::Sync`: `opened_at` must be later than the switch's `enabled_at`, `has_person_reply` false, and no uncleared `review_requested` or `assign` event. `has_person_reply` is set when a person's comment or review follows the opening post, or when the check's timeline window was cut off, and the column only turns true. A draft is not skipped here. `thread.opened_by_bot` still feeds the Filter menu and is written from the same value as `bot_login`. The full and state checks read the head branch (`headRef` with its tip, protection rule, and ruleset rules, plus the head repository's default branch) and store `head_branch_exists` and `head_branch_deletable`. The decision is `docs/adr/2026-12-10-auto-done-by-redone.md`.
- **Version.** Any change to what a check writes (classification, anchors, fragments, state fields) bumps `CHECK_VERSION`, which makes the next launch recheck every live thread and look up its CI link again. Conversations keep their own `CONVERSATION_FORMAT` (`docs/adr/2026-12-07-narrow-requeues.md`).
- **Reading back to the anchor.** `ActivityBatch` reads the last 25 timeline items, or the last 10 discussion comments. When GitHub has older items and the oldest item read is newer than the thread's anchor, `GitHubClient::activity_batch` sends `ActivityPages` queries for the 50 items before each such thread's cursor, all such threads of the batch in one query, until every window reaches its anchor. A never-read thread has no anchor, so it reads back until GitHub has no older items. Each thread stops after `MAX_EARLIER_PAGES` (4) pages. An error on one thread's page keeps what was read and its `window_start`. An outer error fails the whole batch, as for `ActivityBatch`.
- **Limits.** A full check reads:
  - Up to 225 timeline items, or 210 discussion comments, back from the newest.
  - 10 comments per review.
  - 10 replies per discussion comment.

  Events outside that window are missed. User-facing consequences are under "Known gaps" in `docs/behavior.md`.

- **Cost.** Predicted from GitHub's point formula: at most 3 points per full batch of 10, about 6 points per `ActivityPages` request of 10 pull requests, and 1 point per state batch of 100. Most threads have fewer than 25 new items and send no `ActivityPages` request. The live values are unmeasured.

### Branch check (`sync/branch_check.rs`)

GitHub sends no notification when a branch is deleted, so the poller asks. After the activity checks, `Syncer::check_branches` runs at most once per `CHECK_INTERVAL` (15 minutes, kept from the moment a request goes out, so a failing GitHub isn't asked every tick). `candidates` returns the user's merged pull requests that are not Done or queued as Done and whose `head_branch_exists` is `1`. It returns none while Opened by you, Pull requests merged is Off, so the app then sends no request.

- **Request.** `BranchBatch`, one GraphQL request per `STATE_CHUNK` (100) pull requests. With a few merged pull requests listed, that is about 4 requests an hour.
- **Budget.** The run ends when `graphql_remaining()` is below `MIN_BUDGET`, or when a request fails.
- **Storing.** One transaction per response writes `head_branch_exists` and `head_branch_deletable` for each pull request GitHub answered, and calls `auto_done::apply` with `Trigger::Sync` for a branch that is gone. A pull request GitHub can't read stays as it is.
- **No `git ls-remote`.** The app keeps no clones, a private repository would need the token handed to a git process, and it would cost a call per repository.

### Classification (`classify/attention.rs`)

`categorize(event, mentions)` gives each event at most one category. The categories and their rules are in `docs/behavior.md` ("GitThreads and GitHub's inbox"). `Mentions` matches `@login` and `@org/team` case-insensitively. `notification_category(reason, subject_type)` covers notifications with no readable events (approval requests, security alerts, and mentions on commits and releases); `apply_page` stores those as one event per notification update. `AttentionCategory::is_whole_thread()` is true for approval requests and security alerts. The item is the thread, so its Mark as done is GitHub's Mark as done. The other four are event categories, whose Mark as done clears events locally.

## Actions (`actions.rs`, `db/action_queue.rs`)

Mark as read, Mark as done, Unsubscribe, and Subscribe change GitHub, so they go through a persistent queue. Mark as unread, Bookmark, and the attention-item commands write only locally. The decision is `docs/adr/2026-11-28-action-queue.md`.

- **Enqueue.** A triage command writes the wanted state to `action_queue` (one row per thread, with the GitHub state at enqueue time as the base) and returns `ActionOutcome`, the rows as they now list. It emits no `inbox-changed`; the UI applies the outcome itself.
- **What is sent.** `requests_for` compares wanted with base, so a toggle back to the base sends nothing.
- **Worker.** One task per session. It sends one request at a time, at least `REQUEST_SPACING` (1 s) apart, each due 1 s after the thread's last change. Time comes from an injected `Clock` and `Sleeper`. After a success it writes the local result and rebases the entry; a change made during the request stays queued.
- **Failures.** A `404` deletes the entry quietly: GitHub no longer has the thread. Any other failure keeps the entry, adds one to `failures`, and sets `held`. Held entries are skipped until the poller's next good sync, which sends a tick (`SyncTick`, carrying the next sync time) that releases them; an enqueue wake does not. A failed sync sends no tick, so it never counts. At `FAILING_AFTER` (3) failed sends an entry is failing, and the worker emits `queue-failing`; `get_inbox` carries the same state as `Inbox.queueFailing`. The decision is `docs/adr/2026-12-12-queued-change-retries.md`.
- **Pauses.** Offline, a sign-in problem, a rate limit, or a database failure pauses the worker with every entry kept. Nothing fails.
- **Auto-done.** The sync queues Done with the same `set_wanted` a manual Done uses, marked `by_auto_done`. A user action on the row makes it the user's. While auto-done's Done is failing, `hides_as_done()` stops hiding the thread, so it lists again and the sync keeps it current; alerts still leave it out. The worker emits `inbox-changed` (source `sync`) when such a thread starts or stops listing.
- **Sync guard.** A poll whose fetch started before a Done was sent can carry newer activity for the thread and revive it. So the poller skips ids queued as Done and ids whose Done succeeded in the last `PENDING_DONE_GRACE` (30 s, longer than the HTTP timeout), re-reading both under the database lock for each page it applies. The next done listing would hide such a thread again anyway.
- **Sign-out.** `send_queued_actions(timeoutMs)` makes everything due and waits until the queue is empty, paused, or holds only failing entries, so `SignOutDialog` can flush before signing out.

## Links (`links.rs`, `commands/links.rs`)

`links::thread_html_url` builds a thread's GitHub page from stored fields. `open_on_github` adds a URL fragment: the first new event's for a thread opened from its divider (only when it was computed for the current anchor), or the item's earliest event for an attention item (`docs/adr/2026-11-26-open-at-event-anchors.md`). `links::event_fragment` accepts only GitHub's known comment and review fragment shapes. A URL must have host `github.com`, otherwise `AppError::ForeignLink`.

## Conversations (`conversation/`)

- **Cache.** The `conversation` table holds the `Conversation` DTO as JSON, with the thread's `updated_at` it was fetched for and the `CONVERSATION_FORMAT` (`conversation/normalize.rs`) it was written in. A cache whose `updated_at` and format both match is current, and `fetch_conversation` sends no request. The webview reads `get_cached_conversation` (any `updated_at`, shown at once and offline, but only in the current format, so the pane never shows content about to change shape) and calls `fetch_conversation` with `held_updated_at`, the version it already shows. When that equals the current cache, the answer is `Unchanged`, and nothing is parsed or sent again. A normalizer change that would make an older payload show less than a fresh fetch bumps `CONVERSATION_FORMAT`, so every cache refetches on its next open with no requeue. Concurrent fetches for the same account, thread, and `updated_at` share one (`ConversationFetches`), which also remembers a discussion title search that found nothing until the thread updates.
- **Dispatch.** Issues, pull requests, discussions, and commits use GraphQL (`*Conversation` queries); releases use REST with HTML bodies. `normalize.rs` turns each into one timeline of posts, comments, reviews (with review comments as children), commits, and events, in the order GitHub returns them. The conversation queries list the timeline item types they read in `itemTypes`; the activity check reads a shorter list (`docs/adr/2026-12-03-conversation-timeline-items.md`).
- **CI runs** (`ci_run.rs`). A `CheckSuite` thread (a CI notification) carries no run id, so the app parses its title and matches it against the repository's recent completed workflow runs (`ci_run::resolve_match`): workflow, branch, outcome, attempt, the signed-in user as actor, and a narrow window around the notification time. Only a single match loads its jobs. The sync's CI link step runs the same match and stores the result on the thread for that `updated_at` (`ci_run_*` columns, derived data outside backups), so opening the thread usually skips the runs request. Every URL from the Actions responses passes `links::require_github` before it reaches the webview (`docs/adr/2026-12-04-ci-run-matching.md`, `docs/adr/2026-12-04-ci-title-forms.md`, `docs/adr/2026-12-07-stored-ci-run-match.md`).
- **PR checks** (`checks.rs`). `fetch_pr_checks(thread_id)` sends the `PullRequestChecks` query (the head commit's `statusCheckRollup`, up to 100 contexts) and maps check runs and status contexts to one `Check` shape. It always asks GitHub and stores nothing, because a check finishes without moving the thread's `updated_at`. The pane calls it apart from `fetch_conversation`, so checks never wait on timeline pages. A state the app doesn't know reads as unknown, not as an error, and a link off github.com (an external CI) is dropped. In the webview, `PrChecks` (`src/components/conversation/pr-checks.tsx`) shows errors about the checks in a section banner and passes errors about the whole pull request (`forbidden`, `restricted`, `notFound`) to the pane (`docs/adr/2026-12-05-pr-checks.md`, `docs/adr/2026-12-05-thread-error-states.md`).
- **Unreadable rows.** Conversation fetches call `GitHubClient::graphql_conversation`, not `graphql`. When a query reaches one node the token cannot read, such as a cross-reference from a repository the token has no access to, GitHub returns the rest of the data with that node `null` and an error scoped to it. `graphql_conversation` keeps the data only when every error is `FORBIDDEN` or `NOT_FOUND` and points below a subject node the data still holds. Anything else fails the fetch. Untyped errors stay fatal because the result is cached, and a temporary error would leave a hole until the thread updates. Every other query keeps the strict `graphql` (`docs/adr/2026-12-07-hide-unreadable-rows.md`).
- **Paging.** `fetch_pages` follows the timeline cursor to the end. Pull request and discussion pages are smaller than issue pages, because each item nests review comments or replies, and a large page of a long thread can pass GitHub's 10-second limit. A later page that fails with a transient error (`RequestError::is_transient`) is sent once more after a short jittered wait, and the pages already fetched are kept. The first page is never resent, because the pane's retry is the one retry layer for it. Any other failure fails the whole fetch, and nothing is cached (`docs/adr/2026-12-04-long-thread-paging.md`, `docs/adr/2026-12-05-retry-limits.md`).
- **Sanitizing** (`sanitize.rs`). Comment HTML from GitHub is untrusted. The rules are:
  - ammonia's defaults plus `details`, `summary`, `g-emoji`, and disabled checkboxes.
  - `class` is kept.
  - `href` is limited to http, https, and mailto.
  - `img src` must be https.
  - Relative URLs are dropped.
  - `style`, event handlers, `script`, `iframe`, `form`, and `object` are removed.
  - Links get `rel="noopener noreferrer"`.
- **Errors.** `ConversationError` holds the kinds the webview acts on: `offline`, `notFound`, `forbidden`, `restricted { org }`, `rateLimited { resumeAt }`, `serverError` (a `5xx` or an untyped GraphQL error), and `other` with a fixed reason. Three more need no message of their own: `gone` (the thread left the local data, so the webview reloads the inbox), `sessionEnded` (the session is already `tokenInvalid` or `signedOut`, so the sign-in screen shows), and `signInUnreadable` (the saved sign-in can't be read, so the app banner shows).
- **Restricted orgs (provisional).** A `Forbidden` message containing `RESTRICTION_MARKER` becomes `Restricted { org }` for an OAuth session (a classic token is exempt from OAuth App restrictions). The marker follows GitHub's documented wording; the real text is unconfirmed. The message itself never reaches the UI.
- **Showing errors** (`src/components/feedback/`, `src/hooks/`). Which surface shows an error, its variant, and its one action are UI rules in `.claude/rules/ui.md` ("Errors"). The code that holds them:
  - `describeGithubError` (`github-errors.ts`) is the error catalog. From the error, the target, the subject type, what content shows, and the reasons banners above already state (`statedAbove`), it returns the copy, variant, icon, and action id, or `null` for errors the app handles elsewhere. `describeDeleteBranchFailure` does the same for Delete branch.
  - `useGithubFetch` (`use-github-fetch.ts`) holds the retry rules for every read. It registers a rate-limited read in `sync-store`'s `rateLimitWaiters`, so the app banner stays up while a retry is limited again (`docs/adr/2026-12-05-error-banner-scope.md`).
  - The retry budget (`retry-budget.ts`) is a module-level store keyed by fetch name and key, such as `conversation:<thread id>`, so a count survives switching threads, and a remount sends no request while the budget waits. `fetchStep` and `deleteBranchStep` pick each wait, and a rate limit retries at the gate's resume time (`docs/adr/2026-12-05-retry-limits.md`, `docs/adr/2026-12-05-server-error-retries.md`).
- **Delete branch** (`delete_branch.rs`). Refetches the pull request's head with the small `PullRequestHead` query, never the cache, and runs `DeleteRef` only when the PR is merged and `HeadBranchFacts::check` says the branch can be deleted. `Conversation.branch` is set only for such a branch, so the pane offers no button otherwise. `DeleteBranchFailure` separates the app's own refusal (`refused`), GitHub's refusal (`githubDenied`, such as branch protection), and a failed request carrying a `ConversationError`. `DeleteBranchBanner` keeps the failure in the retry budget's `detail`, so it shows again when the thread is reopened. After `DeleteRef` succeeds, `queue_after_delete` sets `head_branch_exists = 0` and calls `auto_done::apply` with `Trigger::UserAction` in one transaction. The command then returns whether it queued a Done. When it did, the command wakes the action queue, refreshes the badge, and emits `inbox-changed` with source `userAction`, which the list applies at once.
- **Delete merged branches** (`delete_branch::delete_merged_branches`). Runs each id through `delete_branch`, one at a time, and returns a `DeleteBranchesSummary` instead of failing. A pull request whose current cached conversation shows no branch counts as already gone without a request. Offline, a rate limit, or an ended session stops the run, and the failing and later ids come back in `notTried`. Any other failure is recorded in `refused`, and the run moves on. Each outcome updates the stored branch columns: a gone branch also runs `auto_done::apply` with `Trigger::UserAction`, and a refusal clears `head_branch_deletable`. The command emits `inbox-changed` with source `userAction` when any outcome changed stored data, so the button's count updates.

## Backup (`backup/`, `commands/backup.rs`)

A backup is a JSON file of the signed-in account's local data: threads, attention events, alert rules, Auto-done switches and bots, and the UI preferences the webview passes in. It holds no credential, queue, conversation cache, or derived data. The decision is `docs/adr/2026-11-26-local-data-retention.md`.

- **Rust owns the file.** The native dialog runs in Rust, and the webview never sees a path or the contents, so no `dialog:*` capability is granted. The file is written with mode 0600.
- **Trust boundary.** An imported file is untrusted. `import::validate` parses it with typed structs, and URL fields must start with `https://github.com/` (or `https://avatars.githubusercontent.com/` for avatars), so a hand-edited file cannot make `open_link` open another site.
- **Bots.** Each account entry has `auto_done_bots: [{ login, rules }]`, where `rules` are the bot's switches that are On. Validation refuses a login that is not already in normalized form, and a rule that is not a `bot-*` switch. Merge adds a bot the local data doesn't list, and turns each switch the file has On at import time. A bot on both sides gets each file switch turned On, keeping an existing turn-on time. Import never removes a bot or turns a switch Off.
- **Merge.** One transaction, and nothing local is deleted. The file must belong to the signed-in account. Conflicts resolve as described in `docs/behavior.md` ("Data"). Import stops sync during the merge, then emits `inbox-changed` with `source: 'import'`.
- **Versions.** `BACKUP_VERSION` is 3. A newer file is refused as `tooNew`. A version 2 file imports with no bots. A migration that changes a user-owned column updates the backup code too (`.claude/rules/db.md`).

## App updates (`app_update.rs`, `commands/app_update.rs`)

Rust checks for a new version, downloads it, and installs it. The decisions and their alternatives are in `docs/adr/2026-12-02-app-updates.md`. Only `tauri-plugin-updater` is used, and the webview has no `updater:*` permission: it calls `get_app_update`, `download_app_update`, and `restart_to_update` and listens for `app-update-changed`.

- **Checks.** `app_update::run` checks at launch, then 4 hours after the start of each check by the wall clock (`Clock`), sleeping at most 15 minutes at a time so a computer that slept does not delay the next check. It runs whatever the session state. A failed check or download logs one line and waits for the next check, with no UI.
- **One check at a time.** `AppUpdates` holds a check lock that the loop and `download_app_update` both take, so a click during a background download waits and then finds the version ready. `PluginSource` reports a connect or timeout error as offline, the rule `github/mod.rs` uses.
- **State.** `UpdateState` holds the running version, the ready version, and whether an install runs. The running version is `app.package_info().version`, not `CARGO_PKG_VERSION`, because a build with `--config '{"version":...}'` changes only the first, and the updater compares against it. The ready version has to be newer than the running one, and a newer download replaces it only after it verifies, so a failed download keeps the ready one.
- **Package.** A download is written to `<app cache dir>/updates/<version>.update` (`PackageStore`, created with `storage::create_private_dir`) and the folder is deleted at launch. `Update::install` verifies the bytes again before installing.
- **Source.** `VersionSource` hides the network from the loop. `PluginSource` builds the updater on every check, with a version comparator that accepts only a version newer than the newest the app has, and `requireSignedVersion` on in `tauri.conf.json`, which makes the plugin reject a package signed for another version than the one `latest.json` announces. Endpoint and public key are in `plugins.updater` in `tauri.conf.json`; `releases/latest` skips drafts and prereleases.
- **Where it checks.** `Config.update_endpoint`: `Release` in release builds; `Off` in debug builds, so an unbundled dev binary is never replaced. A debug build in mock mode uses `Loopback(url)` when `GITTHREADS_UPDATE_URL` is a loopback URL. Release builds ignore the variable.
- **Install at quit.** The `RunEvent::Exit` handler calls `install_on_exit`, which installs the ready version when `installs_on_quit` is true. It is false for a `.deb` install (`pkexec` asks for a password) and for a macOS app whose bundle or folder the user cannot write (the plugin falls back to an administrator prompt). Windows installs with `restart_after_install(false)` so the installer does not reopen the app.
- **Download now.** `download_app_update` (used only by `OutOfDateScreen`) returns at once when a version is ready, otherwise runs one check, and rejects with `NoNewerVersion`, `Offline`, or `DownloadFailed`.

- **Restart to update.** `restart_to_update` runs `begin_install` (`NotReady` when nothing is ready or an install already runs), installs inside `spawn_blocking`, then calls `AppHandle::request_restart()`. A failure clears the install flag and returns `InstallFailed`; the reason goes to the log only. Because the install flag stays set, the restart's own `Exit` does not install a second time. On Windows a successful install exits the process, and the installer reopens the app.

## About (`src/components/settings/about-settings.tsx`)

The About section runs entirely in the webview and makes no network call. Its release notes are the `CHANGELOG.md` section for the running version, bundled with Vite's `?raw` suffix. release-please writes that section in the pull request that bumps the version, so every build has one.

## Changelog (`changelog/`, `db/changelog.rs`, `commands/changelog.rs`)

The changelog screen shows GitHub's public changelog posts. They come from an RSS feed, not the GitHub API, so none of the token, rate-limit, or error machinery of "GitHub access" applies. The decisions are in `docs/adr/2026-12-15-github-changelog-feed.md`.

- **Feed** (`Config.changelog_feed_url`). `https://blog.github.com/changelog/feed/`, 10 posts per page, newest first. `?paged=n` reads older pages, and a page past the end answers 404. The response is parsed with the `rss` crate, and a feed that is not RSS fails the check. Only debug builds with `GITTHREADS_MOCK=1` take another feed URL, from `GITTHREADS_CHANGELOG_URL`, and only a loopback one. Mock mode with no override uses the mock server's feed.
- **Client** (`fetch.rs`). `FeedClient` is built once in `build_state`. It has no token and no `Authorization` header and imports nothing from `auth` or `github`. It uses https only outside mock mode, a 20 s timeout, a 2 MB body cap, and redirects only to `blog.github.com` or `github.blog`. A failure is a `FetchError` that never carries the response body.
- **Parsing** (`parse.rs`). The feed is untrusted input. An item without a valid guid, a title, a post URL on `blog.github.com` or `github.blog`, or a date is skipped, and the rest of the feed is kept. `changelog-type` categories give `kind` and `changelog-label` categories give `products`. The footer line "The post … appeared first on The GitHub Blog" is cut from the body.
- **Sanitizing** (`sanitize.rs`). Post bodies have their own ammonia policy, and the conversation policy is unchanged. Both drop scripts, event handlers, `style`, relative URLs, iframes, and other embeds. The post policy adds `video`:
  - `video` keeps only `src`, `poster`, `controls`, `muted`, `loop`, `playsinline`, `preload`, `width`, `height`, and `aria-label`. Nested `source` and `track` elements are dropped.
  - `controls` and `preload="metadata"` are always set, and autoplay is removed.
  - `src` and `poster` are kept only from `VIDEO_ORIGIN`.
  - `img src` is kept only from `IMAGE_ORIGINS`, which mirrors the CSP's https `img-src` sources (see "Content security policy").
- **Check loop** (`check.rs`). `ChangelogHandle` starts and stops with the poller (`AppState::start_sync` and `stop_sync`), so it runs while a session holds an account. It checks at once, then 4 hours after the start of each check, or 30 minutes after a failed one. The wait follows the wall clock and sleeps at most 15 minutes at a time (`wait_until_next_check`, shared with the app update check), so a computer that slept checks soon after waking.
- **Paging.** Each check fetches page 1. It fetches the next page only while every post on the last page is new (not in the table) and the page's oldest post is within 30 days, up to 10 pages. A check on an empty table stores page 1 only.
- **Retention.** The check stores fetched posts from the last 30 days. The upsert keeps `read`, `seen`, and `done` on a post already stored, so a done post stays hidden when the feed lists it again. The check then deletes done posts published more than 30 days ago, which the feed can no longer bring back. A post that isn't done is never deleted. Both run in one transaction.
- **Failure.** A failed check logs one line and writes no banner. The loop records the last check (`at`, `ok`, `next_at`) in memory (`AppState.changelog_check`), which `get_changelog` returns as `lastCheck`. The empty state uses it to say when the next check runs. Stopping the loop clears it.
- **Storage.** `changelog_post` is in the account's database. The backup code skips it: the posts are public, and GitHub's own changelog page keeps every one. The `seen` flag means the post was in the list when the user last opened the screen.
- **Commands and event.** `get_changelog` returns the posts that aren't done, newest first, `hasUnseen`, and `lastCheck`. It leaves out bodies, which `get_changelog_post_body(guid)` returns on demand. `set_changelog_read(guids, read)`, `mark_changelog_done(guids)`, and `mark_changelog_seen` write the flags. `refresh_changelog`, called by the Refresh button while the changelog page is open, ends the wait for the next check so one runs now. A click during a check does nothing, so a double click fetches once. After every check, the loop emits `changelog-changed`, and the store reads the posts and the last check again.
- **UI.** `useChangelogStore` (`src/store/changelog-store.ts`) holds the posts and the last check. `view-store` holds the `changelog` screen state: the type, filters, search, selection, and open post. The screen renders inside `AppShell`, not in place of it, so the panel widths, the app banners, and the footer stay. Opening it calls `mark_changelog_seen`. `selectPosts` (`src/changelog/select-posts.ts`) filters and searches. The type list and the Labels filter options come from the stored posts, because GitHub can add either without an app release.

## Content security policy

The webview's policy is `app.security.csp` in `src-tauri/tauri.conf.json`. It allows `'self'` scripts, no frames, objects, or forms, and a `connect-src` limited to Tauri's IPC, so the webview makes no network request of its own. Images load from the origins listed in `img-src`, and videos from `media-src`.

- **Media origins.** `img-src` lists `https://*.githubusercontent.com`, `https://github.githubassets.com`, `https://github.com`, and `https://blog.github.com`. `media-src` is `https://blog.github.com` alone. The last origin exists for changelog posts. Because the policy is app-wide, a conversation comment can also show an image from it. Only GitHub publishes there.
- **One list.** `changelog::sanitize::IMAGE_ORIGINS` and `VIDEO_ORIGIN` repeat the CSP's origins, because the sanitizer keeps a media URL only where the CSP lets it load. `src-tauri/tests/csp.rs` fails when `img-src` or `media-src` differs from those constants, or when `script-src`, `connect-src`, or `frame-src` widens. Widening the policy is a security decision (`docs/adr/2026-12-15-github-changelog-feed.md`).

## Desktop alerts (`alerts.rs`, `db/alert_rules.rs`)

Rust sends every alert, so Rust owns the rules. What alerts and the defaults are in `docs/behavior.md` ("Desktop alerts"). Delivery and the badge on each system: `docs/platform-notes.md`.

- **Rules.** `alert_rule (scope, key, enabled)` with `scope` one of `group`, `category`, `owner`, `repo`. A node alerts only when it and every node above it are On. `alert_rules::list` fills in defaults for missing rows.
- **Baseline.** Just before a unit's first write that can change an alert (a listing or done page, or an activity check), the poller captures thread rows, uncleared event keys, and the `last_success_at` the unit started with. A failed unit keeps the baseline for the next one. After a successful unit that flushed a change, `alerts::new_alert_items` compares before and after; a unit that wrote nothing reads neither, so a quiet poll costs no database scan. A new write path that can raise an alert must capture the baseline first (`Syncer::capture_baseline`), or its alerts are lost. The first sync after sign-in raises none.
- **Home list.** `alerts::home_of` mirrors `homeOf` in `src/inbox/home-of.ts`, so an alert follows the same list the sidebar puts the thread in.
- **Queued Done.** `threads::alert_rows` and `attention_events::alert_keys` leave out a thread with a queued Done (`action_queue.want_done` set), so an auto-done thread raises no desktop alert. A manual Done still in the queue is left out the same way.
- **Posting.** Up to 3 alerts per tick, else one summary alert. Alert data holds ids only (`threadId`, `category`, `accountId`), never a title or URL.
- **Clicks.** The click handler is registered in `setup` before sync starts, because the plugin tracks only alerts shown after a handler exists. A click shows the window and emits `alert-clicked`. `click_target` turns anything but a valid alert of the active account into the summary target, and `handleAlertClick` (`src/inbox/handle-alert-click.ts`) opens the item's list or Inbox.

## UI state

Zustand stores in `src/store/`. Components read them through hooks.

- `session-store`: the session and sign-in, sign-out, and erase actions. Follows `session-changed`. `signOut` never rejects; a failure lands in `signOutError` for a banner.
- `sync-store`: `syncStatus`, the only place it lives, `lastFailure`, `rateLimitResumeAt`, and `rateLimitWaiters`. Follows `sync-status` and `rate-limit-hold`. `lastFailure` keeps the last `failing` or `signInUnreadable` status through the `syncing` retry that follows, so the app banner stays up until the sync settles; `selectSyncFailureBanner` says which of the two shows. At launch it takes the status and rate limit from the one `get_inbox` the app shell sends for `inbox-store`; an event that arrived first wins. Components select only the fields they show, because the status changes on every finished check. `useRateLimitHold` reads the resume time while it is in the future and renders again when it passes. `useShownRateLimit` decides whether the app banner shows a rate limit.
- `window-focus-store`: whether the main window is focused, which decides whether a sync is shown or held.
- `window-visibility-store`: whether nobody can see the main window: minimized or not visible (read with `isMinimized` and `isVisible` on resize, focus changes, and `window-visibility`), or the page reports `hidden`. A minimize raises a focus change on macOS and a resize on Windows and Linux, and the app's own hide and show raise no native event, hence `window-visibility`. `useConversation` holds an update's refetch while hidden (`docs/behavior.md`, "New notifications").
- `inbox-store`: the thread snapshots, held changes, and optimistic actions (below).
- `view-store`: what the user is looking at: screen, sidebar list (`NavKey`), filters, search, selection, focused and open item, banners, expanded sidebar parents.
- `preferences-store`: theme and the single-key shortcuts toggle, in `localStorage` (per webview store, so per account).

### Held changes

The list must not move while the user reads it. So `inbox-store` keeps two snapshots: `threads` (what the screen shows) and `incoming` (the newest data, while held).

- On `inbox-changed` the store refetches with `get_inbox`. It shows the result at once when the window is not focused or the source is `firstSync`, `refresh`, `import`, or `userAction`; otherwise it only sets `incoming`.
- `newItems(shown, incoming)` decides which held items are new notifications: unread items with activity the screen lacks. It drives the footer button, the announcement, and the blocked actions. Why the app holds changes, and what it blocks, is in `docs/behavior.md` ("New notifications").
- `loadHeldItems` (`src/inbox/load-held-items.ts`) and the conversation pane's Load button call `showHeld()`.

### Optimistic actions

`applyAction(kind, keys)` writes a `pending` patch first, so the screen changes at once, then calls the command. A success applies the returned `ActionOutcome` to both snapshots, but copies only the fields that action owns (`takeOwnFields`), so held changes stay held. A rejection clears the patch and shows the failure banner. `runTriageAction` (`src/inbox/run-triage-action.ts`) is the one entry point for row buttons, the bulk bar, and keys: it blocks Mark as done and Mark as read on a thread with new updates, does nothing for Done, Read, Subscribe, and Unsubscribe while offline or rate limited (`src/inbox/github-availability.ts`), and keeps the selection and open item consistent.

### Derivations (`src/inbox/`)

Pure functions, each with its own tests:

- `homeOf(thread)`: the one list that holds a thread.
- `buildNavTree(threads, accountLogin)`: the sidebar groups and unread counts.
- `selectItems(threads, view)`: the list items of a view, with search, filters, and sort. An attention item's key is `<threadId>:<category>`; a thread item's key is the thread id. Search matches titles and exact pull request or issue numbers, with or without `#` (`docs/adr/2026-11-30-conversation-content-search.md`, `docs/adr/2026-12-04-search-by-number.md`).

- `sectionStarts(items, today)` (`src/inbox/date-sections.ts`): for each item of a newest-first list, the date section it opens, or `null`. `today` is local midnight, from `useStartOfToday`, which moves at midnight and is read again when the window's focus changes.

`homeOf` and the Inbox unread count have Rust twins (`alerts::home_of` and `threads::unread_item_count`), because the window applies them to the threads it shows, which lag the database while changes are held, and Rust applies them to the database for alerts and the app icon badge. A shared fixture keeps the twins in step (`docs/development.md`, "Regenerate the UI rules fixture").

### Thread list layout

`ThreadList` virtualizes its rows with TanStack Virtual, one virtual item per list item. A row that opens a date section is taller by `HEADER_HEIGHT`, and the `SectionHeader` draws in that space, so virtual indexes stay item indexes for keyboard movement, range selection, and `aria-rowindex`. `rowOffsets` holds each row's top in pixels. When the list changes, the scroll offset shifts by the pixel change of the focused row, or of the first visible row, and `useRowMotion` places a leaving row at its old offset. Headers are `aria-hidden`, because each row's accessible name already ends with its relative time.

The sidebar is built on Primer's `TreeView` (`docs/adr/2026-11-28-sidebar-tree-navigation.md`).

### Keyboard and focus

`src/hooks/use-keyboard-shortcuts.ts` installs two `document` listeners. The capture-phase one owns the pane keys (Cmd or Ctrl with `1` to `3`, which also work from the search field, and move focus to the first, second, and third pane of the current screen: each screen marks its panes with `data-pane`, and `focusPane` finds them by position) and the single keys that work from anywhere (`/`, Shift+S, `?`), because Primer's `TreeView` type-ahead stops every printable key on a focused tree item. The bubble-phase one owns `Escape` and the letter keys, and skips default-prevented events, so tree type-ahead keeps working. The letter keys act on the selection, else the highlighted row, else the open thread. While focus is in the conversation pane, they act on the open thread only, so a key does what the pane header's button with that key hint does. On the changelog screen, `e`, `r`, Shift+`R`, `o`, and `x` act the same way on posts, with the post pane in place of the conversation pane. `b`, `m`, and `n` do nothing there, because posts have no bookmark, mute, or new-items state. Single-key shortcuts are off by default. Focus the app moves goes through `focusWithRing` (`src/hooks/focus-pane.ts`), because WebKit draws no focus ring for script focus after a mouse click (`docs/platform-notes.md`, "Keyboard").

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
