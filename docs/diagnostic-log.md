# Diagnostic log

GitThreads keeps a log on the user's computer so a maintainer can find the cause of a crash, a reload, or a sync that keeps failing. This doc lists every line the log can hold and what each field can contain. It is for users who want to know what the app records, and for developers who add to the log.

The design and its alternatives are in `docs/adr/2026-12-18-diagnostic-log.md`. How the code builds and guards the log is in `docs/architecture.md`, "Diagnostic log".

## What the log never holds

- Notification titles, comments, or any other text from GitHub.
- Repository, organization, team, or user names, including the user's own login.
- The GitHub token or any other credential.
- URLs, file paths on the user's computer, and search terms.
- Error messages from GitHub, the system, or a library. The app records the kind of error and drops its text, because error text can quote any of the above.
- Clicks, screens visited, or what the user reads.

Code enforces this. No event can take free text, and tests fail when one tries (see "Guards" in `docs/architecture.md`).

## Where it is and how it leaves

The file stays on the user's computer. GitThreads uploads nothing. The log leaves the computer only when the user copies it, from Settings, About, View diagnostic log, and pastes it somewhere. The dialog shows the exact text that Copy puts on the clipboard.

| System  | Log folder                                             |
| ------- | ------------------------------------------------------ |
| macOS   | `~/Library/Logs/com.forbetterorworse.gitthreads/`      |
| Linux   | `~/.local/share/com.forbetterorworse.gitthreads/logs/` |
| Windows | `%LOCALAPPDATA%\com.forbetterorworse.gitthreads\logs\` |

The file is `gitthreads.log`, or `gitthreads-mock.log` for a development build in mock mode. At a size limit, the app starts a new file and keeps one older one beside it, named `<name>_<date>_<time>.log`, so the log never grows without bound.

The log belongs to the app, not an account. Signing out and Erase account data leave it in place, because it holds no account data. To remove it, quit the app and delete the `.log` files in the folder above. On Linux and Windows that folder sits inside the app's data folder, so delete only the files, not the folders around them.

## Line format

Each line is a time in UTC, a level, and an event with its fields:

```text
2026-12-19T12:04:31Z WARN  request.failed api=graphql op=IssueConversation kind=graphql_error status=200 gql_type=insufficient_scopes line=724
```

The level is how much the line matters for a bug report: `INFO` for a milestone or a minor failure, such as a news feed check, `WARN` for a failure that affects the app, and `ERROR` for a crash or a failure it can't recover from.

The copied text starts with a header: the app version, the operating system and its version number, the processor architecture, and the app's and the UI's current memory use. The newest lines follow, cut to 60,000 characters so the text fits in a GitHub issue.

## Field kinds

Every field is one of these:

- **A fixed word.** A value from a list in the app's code, such as `offline`, `server_error`, or `not_found`. The full lists are the `words!` enums in `src-tauri/src/diagnostics/event.rs`.
- **A number.** A count, a duration in seconds, a size in megabytes, or an HTTP status.
- **A flag.** `true` or `false`.
- **A name from the app's code.** The name of a GitHub request (`op`), a sync stage (`stage`), or a data type (`type`). These are written in the app's source, never taken from a response.
- **A checked position.** A place in the app's code, a bundled script name with a line and column, or a field path in GitHub's response format. Each is checked against a strict pattern before it is written, and dropped when it doesn't match.

## Events

### App and session

| Event                    | When                                                                                                                                                                                                                                                                                                          | Fields                                                                                                                                                                                                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app.started`            | The app launches.                                                                                                                                                                                                                                                                                             | `version`; `os` (macos, windows, linux); `os_version`, numbers only; `arch`, the processor architecture; `mock`, whether it is a test build                                                                                                              |
| `app.previous_session`   | The last run ended without a clean exit.                                                                                                                                                                                                                                                                      | `ended=unexpectedly`                                                                                                                                                                                                                                     |
| `app.exit`               | The app quits normally.                                                                                                                                                                                                                                                                                       | None                                                                                                                                                                                                                                                     |
| `db.opened`              | The account's local database opens.                                                                                                                                                                                                                                                                           | `schema_version`; `migrated_from`, the old version when the database was upgraded; `size_mb`, the database's size in whole megabytes, rounded down, so under 1 MB is 0                                                                                   |
| `db.open_failed`         | The database can't be opened.                                                                                                                                                                                                                                                                                 | `kind`, such as busy, corrupt, or disk_full                                                                                                                                                                                                              |
| `db.failed`              | Loading the inbox, changing a thread or a setting, or loading or saving a conversation can't read or write the open database. A sync or a check that hits a database error reports it in its own event. Being signed out, a missing row, and a thread removed while its conversation loaded are not failures. | `op`: read or write, and a step that does both is a write; `kind`, the same words as `db.open_failed`                                                                                                                                                    |
| `session.signed_in`      | The user signs in.                                                                                                                                                                                                                                                                                            | `method`: token or device_flow                                                                                                                                                                                                                           |
| `session.signed_out`     | The user signs out.                                                                                                                                                                                                                                                                                           | None                                                                                                                                                                                                                                                     |
| `session.sign_in_failed` | A sign-in attempt fails for a reason other than what the user entered or did.                                                                                                                                                                                                                                 | `method`: token or device_flow; `kind`: offline, rate_limited, server_error, disk_full, credential_store, storage (saving the sign-in failed another way), scope_mismatch, disabled (GitHub has device flow turned off), or other                        |
| `session.expired`        | GitHub stops accepting the sign-in, or the saved sign-in is gone, and the app asks the user to sign in again.                                                                                                                                                                                                 | `reason`: refresh_refused, refresh_expired (the refresh token ran out, so the app sent no request), token_refused, or credential_missing; `status`, the HTTP status, set when an answer from GitHub caused it, such as 401, or 200 for a refused refresh |
| `credential.failed`      | Reading, saving, or deleting the saved sign-in fails. A sign-in that was never saved is not a failure. Erase account data reports its failed delete in `session.erase`.                                                                                                                                       | `op`: read, write, or delete                                                                                                                                                                                                                             |
| `session.erase`          | One step of Erase account data finishes or fails.                                                                                                                                                                                                                                                             | `step`, such as credential or folder; `ok`                                                                                                                                                                                                               |
| `crash`                  | The app crashes.                                                                                                                                                                                                                                                                                              | `at`, the place in the app's code or a library where it stopped                                                                                                                                                                                          |
| `window.failed`          | A window, the tray icon, or a browsing data clear fails.                                                                                                                                                                                                                                                      | `step`; `kind`                                                                                                                                                                                                                                           |

### Requests to GitHub

| Event                | When                                                          | Fields                                                                                                                                                                                                            |
| -------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `request.failed`     | A request to GitHub fails for a reason other than no network. | `api`: rest or graphql; `op`, the request's name; `kind`; `status`, the HTTP status; `gql_type`, the GraphQL error type when the app acts on it, such as insufficient_scopes; `line`, the line in the app's query |
| `parse.failed`       | A GitHub response doesn't have the expected shape.            | `op`; `type`, the data type that didn't match; `path`, the field that didn't match, such as `items[3].author`                                                                                                     |
| `rate_limit.hold`    | GitHub's rate limit pauses requests.                          | `resource`: core, graphql, search, or other; `resume_in_secs`                                                                                                                                                     |
| `rate_limit.cleared` | Requests resume after a rate limit.                           | None                                                                                                                                                                                                              |

### Sync and checks

| Event              | When                                                                                                                              | Fields                                                                                                                                                                                                                                                                                                                                                |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sync.launched`    | The first full sync after launch finishes.                                                                                        | `pages`, pages of notifications read; `new_threads`, a count; `away_secs`, the time since the last good sync                                                                                                                                                                                                                                          |
| `sync.failed`      | A sync fails.                                                                                                                     | `stage`; `kind`; `consecutive`, failures in a row                                                                                                                                                                                                                                                                                                     |
| `sync.recovered`   | A sync succeeds after failures.                                                                                                   | `after`, failures in a row before it                                                                                                                                                                                                                                                                                                                  |
| `sync.recheck_all` | An app update makes every thread due for a fresh activity check.                                                                  | `threads`, a count                                                                                                                                                                                                                                                                                                                                    |
| `sync.first_done`  | The first sync after sign-in, or after an update that rechecks every thread, finishes: every thread had its first activity check. | none                                                                                                                                                                                                                                                                                                                                                  |
| `checks.backlog`   | The first activity check run in a row that ends with threads left to check.                                                       | `left`, a count; `held`, how many of those are new threads waiting for their first check before they show in the inbox; `stop`, why it stopped: budget_low, run_budget, or deadline                                                                                                                                                                   |
| `checks.caught_up` | The activity check queue empties after a backlog.                                                                                 | `after`, runs in a row that left threads                                                                                                                                                                                                                                                                                                              |
| `checks.run`       | An activity check run had results the inbox doesn't show. Not written when every count is zero.                                   | Counts of threads: `quiet`, updates that were only housekeeping, such as a label change; `revived`, Done threads that came back; `stayed_done`, Done threads that stayed Done; `window_cut`, threads counted as updated because the check couldn't see far enough back; `unreadable`, threads counted as updated because the check couldn't read them |
| `check.failed`     | An activity, branch, check status, or CI run check fails.                                                                         | `check`; `kind`                                                                                                                                                                                                                                                                                                                                       |
| `action.failed`    | A queued mark read, mark done, subscribe, or unsubscribe fails.                                                                   | `action`; `kind`; `attempt`, a count                                                                                                                                                                                                                                                                                                                  |

### Other features

| Event                 | When                                   | Fields                                                                                                                    |
| --------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `news.check_failed`   | A GitHub news feed check fails.        | `source`: changelog or blog; `kind`                                                                                       |
| `status.check_failed` | The GitHub status page check fails.    | `kind`                                                                                                                    |
| `update.failed`       | A step of an app update fails.         | `step`: check, download, install, or cleanup; `kind`                                                                      |
| `backup.failed`       | Exporting or importing a backup fails. | `op`: export or import; `kind`; `reason`, set when an import refuses a file, such as too_new, truncated, or other_account |

### Interface and memory

| Event            | When                                                                                                                           | Fields                                                                                                                                                                                         |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `webview.error`  | The interface hits an error.                                                                                                   | `source`: render, uncaught, or rejection; `type`, the error class, such as TypeError; `frames`, up to 20 positions in the app's bundled scripts; `external_frames`, a count of other positions |
| `webview.ended`  | The interface's process ends and the app reloads it.                                                                           | `reason`, such as crashed or out_of_memory; `last_ui_mb`, its last memory reading                                                                                                              |
| `memory.changed` | The first memory reading after launch, then each time a reading grows by a quarter or more, or the UI's falls to half or less. | `app_mb`, `ui_mb`, in megabytes; `threads`, a count of threads; `webviews`, a count of open interface views                                                                                    |

## What the log reveals about use

The log records no actions, but some of its numbers still say something about how the app is used:

- Each line's time shows when the app was running.
- `away_secs` shows how long the app was closed or asleep.
- `new_threads`, `threads`, `pages`, and the `checks.run` counts show roughly how many notifications the account gets, and how many threads the user marks Done.
- `size_mb` shows roughly how much the app has stored for the account, such as notifications and opened conversations.
- `session.signed_in` and `session.signed_out` show when the user signed in or out, and how.
- `session.sign_in_failed` shows when a sign-in was tried and failed, and how. `session.expired` shows when the app asked the user to sign in again.

The dialog shows the text before it is copied. A user who doesn't want to share some of it can delete those lines after pasting, before sending the report.

## Adding an event

The log exists so a maintainer can explain a bug report without reproducing it.

- **When.** Every new failure path records an event, whether or not the UI shows it. So does a rare change the app makes on its own that a user might report, such as a sync starting to fail or recovering. Ask: if a user reported this, would the log tell a maintainer what happened and where?
- **What not to record.** User actions, and anything that repeats in normal use. A frequent line pushes the failures out of the limited space the log keeps.
- **Extend before adding.** When an existing event already marks the moment, add a field to it instead of a new event.
- **How.** Add a `DiagEvent` variant or field in `src-tauri/src/diagnostics/event.rs`, using only the field kinds above. Add a display test case when a field is optional, and a canary to `planted_names.rs` when a field comes from a GitHub response. Add or update the event's row here, including any new field. A test fails when an event or field has no entry in this doc.
- **Guards.** When a guard test fails, change the event, not the test. Widening a guard is a security decision.
