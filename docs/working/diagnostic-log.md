---
date: 2026-12-17
updated: 2026-12-18
project: gitthreads
---

# Diagnostic log

## Summary

GitThreads keeps a small diagnostic log on the user's computer. It records app events, failures, crashes, and memory growth. In Settings > About, "Copy diagnostics" becomes a button that opens the log in a dialog. The dialog shows exactly what will be shared and has a Copy button. The copied text starts with the same system details the button copies today (version, OS, architecture), so nothing is lost.

The log never holds user data: no notifications, titles, repositories, owners, logins, URLs, or GitHub's error text. This is guaranteed by construction, not by cleaning text afterward. Every line is built only from values defined in GitThreads' own code. The compiler, a source-scan test, and a planted-name test enforce it. Nothing leaves the computer unless the user copies it.

Out of scope: tracking user actions (clicks, keys, navigation), native crash dumps, upload of any kind, and a user-facing log level setting.

## Task overview

| Task | Phase                 | PR  | Depends on    | Parallel with | Status |
| ---- | --------------------- | --- | ------------- | ------------- | ------ |
| 1.1  | 1. Foundation         | 1   | none          | none          | done   |
| 1.2  | 1. Foundation         | 1   | 1.1           | none          | done   |
| 1.3  | 1. Foundation         | 1   | 1.2           | none          | done   |
| 2.1  | 2. Record Rust events | 1   | 1.3           | 2.2           | done   |
| 2.2  | 2. Record Rust events | 1   | 1.3           | 2.1           | done   |
| 2.3  | 2. Record Rust events | 1   | 2.2           | 2.1           | done   |
| 2.4  | 2. Record Rust events | 1   | 2.1, 2.2, 2.3 | 2.5           | done   |
| 2.5  | 2. Record Rust events | 1   | 2.1           | 2.2, 2.3, 2.4 | done   |
| 3.1  | 3. Webview errors     | 2   | PR 1          | 3.2           | done   |
| 3.2  | 3. Webview errors     | 2   | none          | 3.1, 4.1      | done   |
| 4.1  | 4. Settings dialog    | 2   | 3.1           | 3.2           | done   |
| 5.1  | 5. Docs               | 2   | all above     | none          | done   |

Why the order is mostly sequential:

- 1.1, 1.2, and 1.3 all edit `src-tauri/src/diagnostics/mod.rs`, and 1.3 and 2.1 both edit `src-tauri/src/lib.rs`.
- 2.2 and 2.3 both edit `src-tauri/src/github/graphql.rs` and `src-tauri/src/github/rest.rs`. 2.2 changes the `read_response` callers there.
- 2.1 and 2.2 touch no common file. They can run in parallel only because 1.1 defines the whole event catalog up front. A phase 2 task that needs a new event variant waits for the others and adds it alone.
- 2.5 is the one phase 2 task that adds variants to `src-tauri/src/diagnostics/event.rs`; no other phase 2 task edits that file. It waits for 2.1 because both edit `src-tauri/src/lib.rs` and `src-tauri/src/window.rs`.
- 3.1 and 4.1 both create `src-tauri/src/commands/diagnostics.rs`, edit `generate_handler!` in `src-tauri/src/lib.rs` and `src/ipc/commands.ts`, and regenerate bindings.
- 3.2 touches only the build and the release workflow.

## Pull requests

| PR  | Branch              | Base             | Phases  |
| --- | ------------------- | ---------------- | ------- |
| 1   | `feat/crash-log`    | `main`           | 1, 2    |
| 2   | `feat/crash-log-ui` | `feat/crash-log` | 3, 4, 5 |

PR 1 writes the log file with no UI. It is reviewable alone: the guard tests and the planted-name test prove the privacy rule. PR 2 adds webview capture, the dialog, and the docs.

## Architecture decisions

- **Typed events, not log strings.** Code records an event by building a value of `DiagEvent` (see "Event catalog"). There is no function that takes free text. Fields may only be enums defined in this repo, numbers, booleans, timestamps, `&'static str`, and the three validated types below. A `&'static str` can only be a literal compiled into the app, so it can't hold data from GitHub.
- **Three validated types own the only text.** They live in `src-tauri/src/diagnostics/validated.rs`, apart from `event.rs`, each with private fields and one checked constructor, so `event.rs` holds no `String` at all and its guard stays strict.
  - `CodeLocation` is built only from `std::panic::Location`, so it holds a source path and line from the build.
  - `AssetName` is built only through a constructor that accepts `^[A-Za-z0-9_-]{1,64}\.js$`, for webview stack frames.
  - `FieldPath` is a list of segments, each a key matching `^[A-Za-z_][A-Za-z0-9_]{0,63}$`, a numeric index, or an enum variant name of the same shape. A segment outside that shape makes the constructor return `None`, and the event records no path.
- **OS version as numbers.** `tauri_plugin_os::version()` returns `os_info::Version`, which can be free text for rolling or custom releases. The event keeps major, minor, and patch numbers from `Version::Semantic` and records `unknown` otherwise.
- **No cleaning step.** Pattern-based scrubbing (Signal Desktop's approach) only removes shapes it knows. A repository called `docs` has no shape. Hashing names still identifies them, since anyone can hash a public repo name and compare. Matching against stored names misses data the app hasn't saved yet, which is when parse crashes happen. All three were rejected.
- **Crash text is dropped.** A Rust panic message or a JavaScript error message can quote the data being handled (serde quotes the rejected value; reqwest errors include the URL; WebKit's JSON error quotes the token). The log keeps only the location: the file and line for Rust, and the error type plus stack frame positions for the webview. The version in the log plus the line number identify the exact code.
- **Parse failures record the field path, not the value.** A failed response decode records the operation, the Rust type being read, and the path of field names, such as `repository.pullRequest.timelineItems.nodes[3].author`. Field names come from GitHub's schema as declared by our `Deserialize` types; indices are numbers. See Task 2.3 for why this holds and the guard that keeps it true.
- **No crash dumps.** A minidump is a megabyte-plus binary that a user can't paste into an issue, needs per-release debug symbols to read, and is a memory snapshot that can hold a token or notification text. Rust panics are caught by the hook instead. macOS and Windows already save their own reports for native crashes. Adding dumps later would be an additive feature, but it would change the README's privacy promise, so it would need to be opt-in.
- **Memory as numbers, logged on growth.** The app samples memory every 30 seconds and writes a `memory.high` line only when a process passes its last logged value by 25%. A fixed-interval line would push failures out of the file: the copy dialog holds about 600 lines, which a line every 5 minutes fills in two days. Growth steps are self-limiting (30 MB to 4 GB is about 22 lines), and their timestamps still show both a sudden spike and a slow leak. The copy header adds one current reading, like the on-demand process snapshot VS Code's `--status` gives.
- **Measure the process the user sees.** On macOS the UI runs in a separate WebKit process (`com.apple.WebKit.WebContent`), parented to launchd, not to the app. In a mock debug run it used 99 MB against the app process's 28 MB, so app memory alone would miss the likely spike. Each number uses the metric the OS's own monitor shows:
  - macOS: physical footprint, Activity Monitor's Memory column.
  - Windows: private bytes.
  - Linux: proportional set size, for the app process only. WebKitGTK offers no way to find the UI process.
- **The UI process ID on macOS comes from a private WebKit property** (`-[WKWebView _webProcessIdentifier]`), checked with `respondsToSelector:` first. Apple has no public API for it, and Tauri and wry expose none. Without it the log can't show UI memory on macOS. If Apple removes the property, the number is left out and nothing else changes. Task 2.5 writes the ADR.
- **The UI process ending is recorded on every platform.** The OS or the webview kills the UI process under memory pressure while the app process keeps running, so without this line it leaves no trace. Each platform has a public hook:
  - macOS: Tauri's `tauri::Builder::on_web_content_process_terminate` (macOS and iOS only). It gives no reason.
  - Windows: WebView2's `ProcessFailed` event, reached through `PlatformWebview::controller()`. It gives a kind and a reason.
  - Linux: WebKitGTK's `web-process-terminated` signal, reached through `PlatformWebview::inner()`. Its reason separates `exceeded-memory-limit` from a crash.
  - The handler reloads the page after recording, so the user gets the inbox back instead of a blank window.
- **Unclean exit marker instead.** A marker file written at launch and removed on clean exit tells the next launch whether the last session ended unexpectedly.
- **One app-wide log, kept across sign-out and account erase.** It holds no account data, so erasing an account doesn't need to touch it.
- **Only our target reaches the file.** `tauri-plugin-log` captures every crate's `log` calls (tauri, reqwest, hyper), and those lines can contain URLs. The plugin is set to `LevelFilter::Off` with only the `diagnostics` target enabled at `Info`.
- **No stdout.** MCP mode (`--mcp`) speaks its protocol over stdio. It branches in `src-tauri/src/main.rs` before any Tauri code, so the plugin is never set up there. The plugin is also configured with `clear_targets()` and only a file target, because its defaults include stdout.
- **Show before copy.** The dialog shows the exact text, so a user can see that it holds no personal data before sharing it.

## Shared reference

### Tooling

- `tauri-plugin-log` 2.10.2 (docs.rs, checked 2026-12-17). Relevant `Builder` API:
  - `clear_targets()`, `target(Target::new(TargetKind::LogDir { file_name: Some(..) }))`.
  - `level(LevelFilter)`, `level_for(module, LevelFilter)`, `filter(|metadata| ..)`.
  - `format(|out, message, record| out.finish(format_args!(..)))`. Use `message`, and call `out.finish`. `timezone_strategy` overrides `format`, so don't set it.
  - `max_file_size(u128)` in bytes; default 40,000. `rotation_strategy(RotationStrategy::KeepSome(n))`; `KeepSome` keeps the most recent files, renamed with the date. The docs don't say whether `n` counts the active file. Verify in Task 1.1.
  - Log folder per OS: macOS `~/Library/Logs/com.forbetterorworse.gitthreads`, Windows `%LOCALAPPDATA%\com.forbetterorworse.gitthreads\logs`, Linux `~/.local/share/com.forbetterorworse.gitthreads/logs`.
- `serde_path_to_error` for Task 2.3 (new dependency; check its latest version when adding it).
- React 19.3 `createRoot(el, { onUncaughtError, onCaughtError })` for render errors (Task 3.1).
- The project builds on stable Rust 1.100, which meets the plugin's minimum.

### File and size

- File name `gitthreads.log`; `gitthreads-mock.log` when `Config::mock_mode` is true, so mock sessions don't mix with real ones.
- `max_file_size` 512 KB, `KeepSome` set so one older file is kept: about 1 MB on disk.
- Line format, UTC, one event per line, `key=value` fields:

  ```
  2026-12-17T09:41:07Z INFO  app.started version=0.9.0 os=macos os_version=15.2 arch=aarch64 mock=false
  2026-12-17T09:41:07Z WARN  app.previous_session ended=unexpectedly
  2026-12-17T09:52:30Z WARN  request.failed api=graphql op=ActivityBatch kind=server_error status=502
  2026-12-17T09:58:11Z ERROR parse.failed op=PullRequestChecks type=ChecksData path=repository.pullRequest.commits.nodes[0].commit.statusCheckRollup
  2026-12-17T10:03:44Z ERROR crash at=src/sync/poller.rs:684:17
  2026-12-17T10:05:02Z ERROR webview.error source=render type=TypeError frames=index-Bx3k9.js:1:48213,index-Bx3k9.js:1:12007
  2026-12-17T10:12:30Z INFO  memory.high app_mb=36 ui_mb=128 threads=412 webviews=1
  2026-12-17T10:40:00Z WARN  webview.ended reason=unknown last_ui_mb=1890
  ```

### Event catalog

Defined in full in Task 1.1 so phase 2 tasks don't edit the same file. `FailureKind` is one enum used everywhere: `offline` (a connect failure or a timeout, as `transport_error` in `src-tauri/src/github/mod.rs` already folds them), `rate_limited`, `unauthorized`, `not_found`, `forbidden`, `server_error` (5xx), `client_error` (other 4xx), `graphql_error`, `bad_body`, `sign_in_unreadable`, `io`, `database`, `other`.

| Event                  | Level      | Fields                                                                                             | Recorded from                                    |
| ---------------------- | ---------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `app.started`          | info       | version, os, os_version, arch, mock                                                                | `lib.rs` `run`, after the plugin is set up       |
| `app.previous_session` | warn       | ended (`unexpectedly`); recorded only when the marker was left behind                              | `lib.rs` `run`                                   |
| `app.exit`             | info       | none                                                                                               | `RunEvent::Exit` in `lib.rs`                     |
| `db.opened`            | info       | schema_version, migrated_from (optional)                                                           | database open in launch                          |
| `db.open_failed`       | error      | kind (`busy`, `corrupt`, `read_only`, `disk_full`, `cannot_open`, `other`)                         | database open in launch                          |
| `session.signed_in`    | info       | method (sign-in method enum)                                                                       | `commands/session.rs`                            |
| `session.signed_out`   | info       | none                                                                                               | `commands/session.rs`                            |
| `session.erase`        | info/error | step (enum), ok                                                                                    | `commands/session.rs`, `auth/session.rs`         |
| `request.failed`       | warn       | api (`rest`, `graphql`), op (`&'static str`), kind, status (optional)                              | `github/mod.rs` `read_response`                  |
| `rate_limit.hold`      | warn       | resource (`core`, `graphql`, `search`, `other`), resume_in_secs                                    | the rate-limit gate in `github/limits.rs`        |
| `rate_limit.cleared`   | info       | none                                                                                               | the rate-limit gate                              |
| `parse.failed`         | error      | op, type (`std::any::type_name`), path (validated field path)                                      | `github/graphql.rs`, `github/rest.rs`            |
| `sync.failed`          | warn       | stage (`&'static str`), kind, consecutive                                                          | `sync/poller.rs`                                 |
| `sync.recovered`       | info       | after (failure count)                                                                              | `sync/poller.rs`                                 |
| `check.failed`         | warn       | check (`activity`, `branch`, `ci_run`), kind                                                       | `sync/activity_check.rs`, `sync/branch_check.rs` |
| `action.failed`        | warn       | action (queued action enum), kind, attempt                                                         | `actions.rs`                                     |
| `news.check_failed`    | info       | source (`changelog`, `blog`), kind                                                                 | `news/check.rs`                                  |
| `status.check_failed`  | info       | kind                                                                                               | `github_status/check.rs`                         |
| `update.failed`        | warn       | step (`check`, `download`, `install`, `cleanup`), kind                                             | `app_update.rs`, `commands/app_update.rs`        |
| `backup.failed`        | warn       | op (`export`, `import`), kind                                                                      | `commands/backup.rs`                             |
| `window.failed`        | warn       | step (`tray`, `build_webview`, `clear_browsing_data`, `remove_store`), kind                                       | `lib.rs`, `window.rs`                            |
| `crash`                | error      | at (`CodeLocation`)                                                                                | the panic hook (Task 1.3)                        |
| `webview.error`        | error      | source (`render`, `uncaught`, `rejection`), type, frames, external_frames                          | `record_webview_error` command (Task 3.1)        |
| `memory.high`          | info       | app_mb, ui_mb (or `unknown`), threads, webviews                                                    | the memory sampler (Task 2.5)                    |
| `webview.ended`        | warn       | reason (`crashed`, `out_of_memory`, `unresponsive`, `other`, `unknown`), last_ui_mb (or `unknown`) | the termination hooks (Task 2.5)                 |

The two memory variants are added by Task 2.5, not 1.1.

Successful syncs and requests are not recorded. A poll runs every minute and would push useful lines out of a 1 MB file. For the same reason a failure run writes `sync.failed` only on its first failure and when the kind changes; `sync.recovered after=N` marks its end with the full count. A request that fails because the computer is offline writes no `request.failed`, since offline retries come every 30 seconds and the poll's `sync.failed kind=offline` already marks the run.

Values that look safe but aren't, and their replacement:

- `RequestError::Forbidden(String)`, `Http { message }`, `GraphQl(Vec<String>)` in `src-tauri/src/github/limits.rs` carry GitHub's text. Record `FailureKind` and the status only.
- The `x-ratelimit-resource` header is GitHub's string. Map it to the resource enum, with `other` for anything unknown.
- REST paths contain owner and repo. Record the operation name, never the path.
- The update version from the release feed: parse to semver numbers or drop it.
- `rusqlite` and `std::io` errors can contain file paths with the user's name. Map them to `FailureKind`.

## Tasks

### Phase 1: Foundation - ✅ COMPLETE

#### Task 1.1: Diagnostics module, event types, and the log file - ✅ COMPLETE

- **Goal:** A `diagnostics` module that writes typed events to the log file, set up in the app, with no caller yet besides `app.started`.
- **Files:** new `src-tauri/src/diagnostics/mod.rs` (`record`, setup), `src-tauri/src/diagnostics/event.rs` (`DiagEvent`, `FailureKind`, every field enum), `src-tauri/src/diagnostics/validated.rs` (`CodeLocation`, `AssetName`, `FieldPath`), `src-tauri/Cargo.toml`, `src-tauri/src/lib.rs`, `src-tauri/src/github/limits.rs` (`RequestError::kind() -> FailureKind`).
- **Depends on:** none.
- **Steps:**
  - Add `tauri-plugin-log` and `log`. Build the plugin with `clear_targets()`, one `LogDir` target with the file name from "File and size", `level(LevelFilter::Off)` and `level_for("diagnostics", LevelFilter::Info)`, `max_file_size`, `rotation_strategy`, and a `format` that writes the line shape above.
  - Register it first in the builder chain in `run` (`src-tauri/src/lib.rs`, around the `.plugin(..)` calls near line 174), so events from launch are captured.
  - `pub fn record(event: DiagEvent)` calls `log::log!(target: TARGET, level, "{event}")` with `const TARGET: &str = "diagnostics"`. The filter matches `record.target()`, so `level_for` uses the same const; a mismatch would give an empty file with no error. `DiagEvent` implements `Display` by matching each variant and writing its name and `key=value` fields.
  - `RequestError::kind()`: `Offline` → `offline`, `RateLimited` → `rate_limited`, `Unauthorized` → `unauthorized`, `NotFound` → `not_found`, `Forbidden` → `forbidden`, `GraphQl` → `graphql_error`, `Http { status: 200 }` (the undecodable body) → `bad_body`, `Http { status: 0 }` (a transport failure other than connect or timeout) → `other`, 5xx → `server_error`, other 4xx → `client_error`.
  - Never add the log plugin's permission to `src-tauri/capabilities/`. The webview would then write free text to the file. Webview errors reach the log only through the typed command in Task 3.1.
  - Add a capturing test logger behind a `OnceLock` in the module's test helpers. `log::set_logger` succeeds once per test binary, and Task 2.4 reuses it.
  - `CodeLocation::from(&std::panic::Location)` keeps the path relative to the crate (`src/...`) for this crate, and `<crate>/<path after src/>` for a dependency (dependency paths on a builder include its home folder).
  - Record `app.started`. The OS version comes from `tauri_plugin_os::version()` in Rust.
  - The plugin installs the global logger while the Tauri app builds. A `record` call before that is dropped silently. Record `app.started` and the marker check (Task 1.3) in `.setup(..)` (`lib.rs` ~190) or later. `finish_pending_erases` already runs after the first webview exists, so its events are safe.
  - Read the locked plugin source in the cargo registry to learn whether `KeepSome(n)` counts the active file, and set `n` so exactly one older file is kept.
- **Done when:** `cargo test` covers `Display` output for a few variants, `CodeLocation` for a crate path and a dependency path, and `AssetName` and `FieldPath` rejecting bad input. The app-run check (a mock debug build writes `app.started`, with no tauri or reqwest lines) is folded into Task 1.3's manual check.

#### Task 1.2: Guard tests - ✅ COMPLETE

- **Goal:** Make the privacy rule fail the build when broken, in the style of `should_expose_token_values_only_where_they_are_sent_or_stored` in `src-tauri/src/auth/mod.rs` (it scans source files with a regex and allowlists files).
- **Files:** `src-tauri/src/diagnostics/mod.rs` (tests).
- **Depends on:** 1.1.
- **Steps:**
  - `should_hold_no_free_text_in_diagnostic_events`: scan `diagnostics/event.rs` and fail on `String`, `&str` without `'static`, `Cow`, `Box<dyn`, `serde_json::Value`, `Vec<String>`, `PathBuf`, `Path`, `OsString`, and any `str` not written `&'static str` (which also catches `Box<str>` and `Arc<str>`). The validated types in `validated.rs` are the only owners of text and are not scanned; their constructors are covered by Task 1.1's tests.
  - The second guard (only `diagnostics` writes output) can't pass until phase 2 removes the existing `eprintln!` calls, so it lives in Task 2.4.
- **Done when:** the test passes and fails when a `String` field is added to an event in a scratch edit.

#### Task 1.3: Panic hook and unclean-exit marker - ✅ COMPLETE

- **Goal:** Record `crash` with its location, and `app.previous_session` when the last run didn't exit cleanly.
- **Files:** `src-tauri/src/diagnostics/mod.rs`, `src-tauri/src/lib.rs` (the `.run(|app, event| ..)` closure near line 283, which already matches `RunEvent::Exit`), `src-tauri/src/commands/app_update.rs` (`restart_to_update`).
- **Depends on:** 1.2.
- **Steps:**
  - `std::panic::set_hook` that records `crash` with `CodeLocation` from `info.location()`, then calls `log::logger().flush()`, then calls the previous hook. Never read `info.payload()`.
  - Release builds use `panic = "abort"` (`src-tauri/Cargo.toml`, `[profile.release]`), so the process ends right after the hook. The flush is what gets the line to disk. Read the plugin's file target in the locked source to confirm `log::logger().flush()` reaches the file.
  - Marker file `session-running` (`session-running-mock` in mock mode) in the app data folder: if present at launch, record `app.previous_session`; then write it.
  - Delete the marker on `RunEvent::Exit`, before `app_update::install_on_exit`, and in `restart_to_update` before the install starts. On Windows the installer ends the process inside the install call, so a later delete would never run.
  - Every check runs in mock mode; a real account is never the only way to test this. A release build can't run in mock mode, so the check uses a mock debug build with release's panic strategy: `CARGO_PROFILE_DEV_PANIC=abort pnpm debug:mock-app`, with a temporary, uncommitted panic trigger. The hook, flush, and abort behave the same; LTO and optimization don't change them.
- **Done when:** in that mock debug build with a forced panic, the mock log shows `app.started`, then a `crash` line with the right file and line, and after relaunch `app.previous_session ended=unexpectedly`. A normal quit leaves no such line.

### Phase 2: Record Rust events - ✅ COMPLETE

The phase replaces every `eprintln!` outside `mcp/` (listed per task) and adds the events in the catalog. Each task uses only the variants from Task 1.1.

#### Task 2.1: Lifecycle, session, update, backup, and window events - ✅ COMPLETE

- **Files:** `src-tauri/src/lib.rs` (lines ~148–158 unfinished erases, ~209 tray icon), `src-tauri/src/window.rs` (~405, ~507), `src-tauri/src/app_update.rs` (~232, 323, 477, 482, 617, 678), `src-tauri/src/commands/app_update.rs` (~48), `src-tauri/src/commands/session.rs` (~172), `src-tauri/src/auth/session.rs` (~353, ~436), `src-tauri/src/commands/backup.rs`, the database open path in launch.
- **Depends on:** 1.3.
- **Done when:** no `eprintln!` remains in these files; each failure path records its event with a `FailureKind`, never the error text.

#### Task 2.2: Request, rate-limit, sync, check, action, news, and status events - ✅ COMPLETE

- **Files:** `src-tauri/src/github/mod.rs` (`read_response`), `src-tauri/src/github/limits.rs` (the gate), `src-tauri/src/sync/poller.rs` (`tolerate_other` ~line 680, the poll and inbox-changed debug lines ~101 and ~1271, `Failure` at ~254), `src-tauri/src/sync/activity_check.rs`, `src-tauri/src/sync/branch_check.rs`, `src-tauri/src/actions.rs`, `src-tauri/src/news/check.rs` (~72), `src-tauri/src/github_status/check.rs` (~98), and the two `read_response` callers: `src-tauri/src/github/graphql.rs` (~450) and `src-tauri/src/github/rest.rs` (~96).
- **Depends on:** 1.3.
- **Steps:**
  - The `operation: Option<&str>` parameter of `read_response` becomes `Option<&'static str>`; callers pass literals. `tolerate_other`'s `stage: &str` becomes `&'static str`.
  - The debug-only request line (`request_log_line` in `src-tauri/src/github/mod.rs`) moves into `diagnostics` as a debug-build stderr helper. It never goes to the file.
  - `sync.failed` carries a consecutive count; `sync.recovered` fires on the first good sync after failures.
  - The per-poll and inbox-changed lines stay debug-only stderr through the diagnostics helper, never the file.
- **Done when:** no `eprintln!` remains in these files. Running the mock server with a failing fixture (see `docs/development.md`, mock server) writes `request.failed` and `sync.failed` lines, then `sync.recovered`.

#### Task 2.3: Field path for parse failures - ✅ COMPLETE

- **Files:** `src-tauri/src/github/graphql.rs` (`read_alias` ~313, envelope ~463, `from_value` ~503 and ~526, `unexpected_body` ~112), `src-tauri/src/github/rest.rs` (`RestResponse::json` ~18), `src-tauri/Cargo.toml`.
- **Depends on:** 2.2.
- **Current state:** every decode failure is discarded with `map_err(|_| unexpected_body())` or the REST equivalent, which becomes `RequestError::Http { status: 200, message: "unexpected response body" }`. Nothing records what failed.
- **Steps:**
  - Decode through `serde_path_to_error`. On a `Category::Data` error, record `parse.failed` with the op, `type_name::<T>()`, and the path. For syntax or EOF errors, record no path.
  - Why the path holds only schema names:
    - No typed struct deserialized from a GitHub response has a map keyed by data (`HashMap<String, _>` or `BTreeMap<String, _>`). So every key in a path is a field our types declare.
    - `Envelope` (`graphql.rs` ~86) has `data: Option<Value>`. A `Value` accepts any JSON, so decoding the envelope never fails inside `data`. The typed decode of `data` happens afterward, through the paths above.
    - Batch aliases are `t{index}` (`fn alias`, `graphql.rs` ~238), built by our code. Decoding starts below the alias (`read_alias`), so the alias isn't in the path anyway.
    - The two `#[serde(flatten)]` fields (`BranchNode` and `IssueState`, `graphql.rs` ~641 and ~664) flatten into `HeadBranchFields`, a typed struct, so their keys are also declared fields.
  - Add a guard test that scans `src-tauri/src/github/` and `src-tauri/src/conversation/` for `HashMap<String`, `BTreeMap<String`, and `Value` fields in `Deserialize` structs, and fails. The allowlist holds only `Envelope`. This keeps the guarantee true after later edits.
  - Build the path with `FieldPath` (Task 1.1, `diagnostics/validated.rs`) from `serde_path_to_error`'s segments. It formats as dot-separated keys with `[index]`; enum segments use the variant name. An unknown segment, or one `FieldPath` rejects, drops the path.
- **Done when:** a mock fixture with a wrong field type writes a `parse.failed` line whose path names the field. The guard test fails on a scratch `HashMap<String, String>` field.

#### Task 2.4: Planted-name test - ✅ COMPLETE

- **Goal:** Prove end to end that no response data reaches the log.
- **Files:** a new test module in `src-tauri/src/diagnostics/` or under `src-tauri/tests/`, using `wiremock` (already a dev-dependency) and a test logger that captures formatted lines.
- **Depends on:** 2.1, 2.2, 2.3.
- **Steps:**
  - Add `should_write_to_the_log_only_from_diagnostics` in `src-tauri/src/diagnostics/mod.rs`, in the style of the token test. It scans every `.rs` file under `src-tauri/src` and fails on `log::`, `eprintln!`, `println!`, `eprint!`, `print!`, and `dbg!` outside `src-tauri/src/diagnostics/` and `src-tauri/src/mcp/`. MCP keeps its stderr lines because MCP mode has no log file. Build the forbidden names from parts, as the token test does, so the test file doesn't match itself.
  - Serve responses where every string is a canary (`canary-owner`, `canary-repo`, `canary-login`, `canary title`), including: a 403 whose message names the canary repo, a 502, a GraphQL error list with canary text, a body with a canary value in a wrongly typed field, and a rate limit with a canary resource header. Drive the request functions and one poller tick through them. Trigger a panic whose message contains a canary under `catch_unwind` with the hook installed. Assert no captured line contains `canary`.
- **Done when:** both tests pass. The planted-name test fails when one recorder is changed to log the error's `Display`, and the output guard fails on a scratch `eprintln!`.

#### Task 2.5: Memory growth and the UI process ending - ✅ COMPLETE

- **Goal:** Log when the app's memory or the UI's memory grows, and when the UI process dies on any platform, so a report of high memory or a reloading window has evidence.
- **Files:** `src-tauri/src/diagnostics/event.rs` (`MemoryHigh`, `WebviewEnded`), new `src-tauri/src/diagnostics/memory.rs` (sampler, per-OS readers, growth rule), `src-tauri/src/lib.rs` (start the sampler in `.setup(..)`, register the termination hook on the builder), `src-tauri/src/window.rs` (the current content webview and the count of open ones), `src-tauri/Cargo.toml`, new `docs/adr/<date>-webkit-ui-process-memory.md`.
- **Depends on:** 2.1.
- **Current state:** nothing reads memory. Tauri reloads a WebKit view whose content process ended (`tauri-runtime-wry` 2.13.0, `lib.rs` ~5370) and logs only a `log::debug!`, which the plugin filters out.
- **Steps:**
  - First, check the one unverified step in the mock debug app: `proc_pid_rusage` on the WebContent process ID returns its footprint without an entitlement. Find the ID with `ps -axo pid,ppid,comm | rg WebContent`, and compare with `footprint <pid>`. If the call is refused, stop and report back; the private property is useless without it, and the ADR isn't written.
  - Readers, each returning MB as `u32`, or `None` when the OS refuses:
    - macOS: `proc_pid_rusage(pid, RUSAGE_INFO_V4)` → `ri_phys_footprint`, for both the app's own process ID and the UI's.
    - Windows app: `GetProcessMemoryInfo` → `PROCESS_MEMORY_COUNTERS_EX.PrivateUsage`.
    - Windows UI: `PlatformWebview::environment()` (from `Webview::with_webview`) cast to `ICoreWebView2Environment8`, then `GetProcessInfos`, summing `PrivateUsage` over every listed process except the app's. Use the `webview2-com` version Tauri already locks.
    - Linux app: `Pss:` from `/proc/self/smaps_rollup`. Linux UI: always `None`.
  - macOS UI process ID: inside `with_webview`, take `PlatformWebview::inner()` as a `WKWebView`, check `respondsToSelector:` for `_webProcessIdentifier`, then read it as `pid_t`. A missing selector or an ID of 0 gives `None`. `with_webview` runs on the main thread, so pass the result back through a channel; the sampler itself runs on a Tokio task.
  - Sample every 30 seconds from the current content webview (`content-N`, see `window::switch_main_window`). `webviews` counts the open content webviews; more than one outside a switch points at a leaked webview. `threads` counts thread rows in the active account's database, read only when a line is written.
  - Growth rule, a pure function: log the first sample that has an app number, then any sample where either number reaches 1.25 times its last logged value. A new UI process ID resets the UI baseline.
  - Termination hooks. Each records `webview.ended` with a reason and the last UI sample, then reloads the page:
    - macOS: register `on_web_content_process_terminate` on `tauri::Builder` under `#[cfg(target_os = "macos")]`, with `reason=unknown`. It must call `webview.reload()`, because a custom hook replaces Tauri's built-in reload.
    - Windows: in `window::build_content`, through `with_webview` → `controller()` → `CoreWebView2()`, add a `ProcessFailed` handler with `webview2-com`'s handler type. Record only the kinds that take down the page: `RenderProcessExited` and `RenderProcessUnresponsive`. Map the reason: out of memory → `out_of_memory`, crashed → `crashed`, unresponsive → `unresponsive`, anything else → `other`. Read the exact enum values from the locked `webview2-com-sys` source. An unresponsive renderer raises the event about every 15 seconds, so record it once per renderer process. Reload only after an exit, not while it's unresponsive.
    - Linux: in `window::build_content`, through `with_webview` → `inner()`, connect `connect_web_process_terminated` on the `webkit2gtk::WebView`. Map `ExceededMemoryLimit` → `out_of_memory`, `Crashed` → `crashed`, and skip `TerminatedByApi`, which the app itself causes.
    - First check, on each platform, whether the page already reloads on its own after the process dies. Add the reload only where it doesn't, so the page never loads twice.
  - Write the ADR per `docs/adr/README.md`: the private property and why there is no public one, the `respondsToSelector:` guard and what happens without it, the Mac App Store as the case that would rule it out (App Review accepts public APIs only; GitThreads ships outside the store), and what to revisit: a public WebKit API, or wry or Tauri exposing the ID. Alternatives: app memory only, and walking the process tree, which can't work because WebContent is parented to launchd.
- **Tests:** a table test of the growth rule: the first sample logs; 1.24× doesn't; 1.25× does; a new UI process ID resets the UI baseline. Breaking the factor or the reset must fail it.
- **Done when:** the test passes. In the mock debug app the log shows a first `memory.high` line with both numbers on macOS. After `kill <WebContent pid>`, it shows `webview.ended`, and the window reloads to the inbox. On Windows and Linux, a maintainer kills the UI process (`msedgewebview2` with `--type=renderer`; `WebKitWebProcess`) in a mock debug build and sees the same line and reload.

### Phase 3: Webview errors - ✅ COMPLETE

#### Task 3.1: Capture webview errors - ✅ COMPLETE

- **Goal:** Record render errors, uncaught errors, and unhandled rejections from the webview without their messages.
- **Files:** `src/main.tsx` (`createRoot` options), new `src/diagnostics/report-error.ts` (stack parser and sender), `src/ipc/commands.ts`, new `src-tauri/src/commands/diagnostics.rs` (`record_webview_error`), `src-tauri/src/lib.rs` (`generate_handler!` near line 225), generated bindings via `pnpm gen:types`. `src-tauri/src/diagnostics/event.rs` is not edited; the variant exists from 1.1.
- **Depends on:** PR 1.
- **Steps:**
  - `createRoot(root, { onUncaughtError, onCaughtError })` plus `window` `error` and `unhandledrejection` listeners call `reportError(source, value)`.
  - The parser keeps, from `error.stack`, only frames whose URL is the app origin (`tauri://localhost` on macOS and Linux, `http://tauri.localhost` on Windows) under `/assets/`. It keeps the file name, line, and column, and drops function names. It handles WebKit (`fn@url:line:col`) and Chromium (`at fn (url:line:col)`) formats. Other frames only increase `external_frames`. At most 20 frames.
  - Type: `Error`, `TypeError`, `RangeError`, `ReferenceError`, `SyntaxError`, `EvalError`, `URIError`, `AggregateError`, `DOMException`, `Other`, or `NonError` when the thrown value isn't an `Error`. Never send `message`.
  - `record_webview_error(report: WebviewErrorReport)` is `async` (it writes to disk). Rust validates at the boundary: `AssetName` rejects anything outside its pattern, and serde rejects unknown types and sources.
  - Rate limit: drop repeats of the same type and top frame within 10 seconds, so a render loop can't fill the file.
- **Tests:** vitest for the parser with WebKit and Chromium stacks whose function names and an external URL contain a canary: the output has no canary. Rust test that `AssetName` rejects a path, a URL, and a name with spaces.
- **Done when:** a thrown error in a debug build writes one `webview.error` line with frames and no message text.

#### Task 3.2: Source maps for each release - ✅ COMPLETE

- **Goal:** Make minified frame positions readable for a released version.
- **Files:** `vite.config.ts` (`build.sourcemap: 'hidden'`), `.github/workflows/release.yml` (the build step near line 152 and `gh release upload` near line 278), a small script that moves `.map` files out of `dist` before Tauri bundles it.
- **Depends on:** none.
- **Steps:** keep maps out of the installed app. Upload them as one zip release asset. Check that the JavaScript file names match across the three platform builds; if they do, upload from one job, otherwise per platform. Follow the repo's workflow security rules for the release workflow.
- **Done when:** a draft release from the workflow carries the source map zip, and the installed app contains no `.map` files.

### Phase 4: Settings dialog - ✅ COMPLETE

#### Task 4.1: Diagnostic log dialog in About - ✅ COMPLETE

- **Goal:** Replace "Copy diagnostics" with a button that opens the log in a dialog with Copy.
- **Files:** `src/components/settings/about-settings.tsx` (`handleCopy` builds the current text from `@tauri-apps/plugin-os`), `src/components/settings/about-settings.test.tsx` (the test "should copy the version, operating system, and architecture"), new `src-tauri/src/commands/diagnostics.rs` command `get_diagnostic_log() -> Result<String, AppError>`, `src/ipc/commands.ts`, `src-tauri/src/lib.rs`.
- **Depends on:** 3.1, which creates `commands/diagnostics.rs` and edits the same registration lines.
- **Steps:**
  - Rust builds the whole text: a header with version, OS, OS version, architecture, and a current memory reading (app and UI MB, from Task 2.5's readers in `src-tauri/src/diagnostics/memory.rs`: `app_mb()` and the async `ui_sample(&AppHandle)`, private today, so make them `pub(crate)`), then the newest lines from the current and rotated files, cut to 60,000 characters at a line boundary so it fits in a GitHub issue body. The commonly cited limit is 65,536 characters; confirm it before settling the cap. `async`, since it reads files.
  - The dialog shows one line saying what the log contains and that it holds no notifications, repositories, or account details, then the text in a scrollable, focusable, labeled monospace area, then Copy and Close. Copy announces through the live region and shows "Copied", as the current button does.
  - Load `.claude/rules/ui.md`, the `ui-copy` skill, and the `web-accessibility` skill before writing the dialog.
  - Update the existing copy test to the new flow rather than deleting it.
- **Done when:** the dialog shows the header and recent lines in a debug build, Copy puts the same text on the clipboard, and the UI tests pass.

### Phase 5: Docs - ✅ COMPLETE

#### Task 5.1: Reference docs and ADR - ✅ COMPLETE

- **Depends on:** all above.
- **Files and changes:**
  - New ADR `docs/adr/<date>-diagnostic-log.md` per `docs/adr/README.md`: typed events over scrubbing, dropped crash text, no crash dumps, no action tracking, kept across erase. Alternatives from "Architecture decisions".
  - `README.md`, "Privacy and security": add "GitThreads keeps a small diagnostic log on your computer to help fix bugs. It records app events and errors, never your notifications, repositories, or account. It leaves your computer only if you copy it into a bug report."
  - `docs/architecture.md`: a "Diagnostic log" section (module, event rules, guards, file location, the panic hook, the webview path, the memory sampler and its growth rule); update the "Secrets in output" paragraph (line ~60), which describes the debug request line; update "About".
  - `docs/error-handling.md`: every failure is recorded in the diagnostic log, whether or not the UI shows it.
  - `docs/development.md`: where the log file lives per OS, the mock file name, how to check a crash line in mock mode (`CARGO_PROFILE_DEV_PANIC=abort pnpm debug:mock-app` with a temporary panic), and how to read webview frames with a release's source maps.
  - `docs/glossary.md`: "diagnostic log" with its UI label and code name.
- **Done when:** the doc audit commands from the doc rules return no hits in reference docs.

## Potential issues

- `KeepSome(n)` counting is undocumented. Task 1.1 reads the plugin source.
- If the plugin's file output doesn't flush on `log::logger().flush()`, the `crash` line is lost under `panic = "abort"`. Task 1.3 reads the source and confirms in a mock debug build with abort panics; the fallback is writing the line directly to the file from the hook.
- An update restart or an OS shutdown that skips `RunEvent::Exit` would show a false "ended unexpectedly". The wording says "unexpectedly", not "crashed", for this reason.
- Webview stacks differ across WebKit, WebView2, and WebKitGTK. The parser tests cover the two formats; check Linux by hand once.
- A future GitHub type with a data-keyed map would break the field path guarantee. Task 2.3's guard catches it.
- An out-of-memory death never reaches the panic hook. A Rust allocation failure aborts without calling it, and an OS kill gives no warning. Either one shows only as `app.previous_session ended=unexpectedly`, and the `memory.high` lines before it are the clue.
- Linux has no UI memory number, so its `webview.ended` lines show `last_ui_mb=unknown`. The reason still says whether memory caused it.
- The Windows and Linux hooks are outside Tauri and use platform crates through `with_webview`. A Tauri upgrade that changes `PlatformWebview` breaks them at compile time, not silently.

## Follow-ups

Outside this plan, for a separate branch from `main`:

- **Build kind in the window title.** With a `tauri dev` window and a bundled debug app open at once, nothing tells them apart. Debug builds add the build kind to the title: "GitThreads (dev)" for `tauri dev` (`pnpm dev`, `pnpm dev:mock-app`) and "GitThreads (debug)" for a bundled debug app (`pnpm debug:mock-app`). Mock mode adds "mock" inside the parentheses. Release builds keep "GitThreads".
- **Focus after closing the sign-out and erase-data dialogs.** `SignOutDialog` (`src/components/dialogs/sign-out-dialog.tsx`, opened from `account-menu.tsx`) and `EraseDataDialog` (opened from `data-settings.tsx`) pass no `returnFocusRef`. WebKit doesn't focus a button on click, so Primer's Dialog has nothing to return focus to and it lands on the page. The diagnostic log dialog had the same bug. Its fix and a test that clicks without focusing (`fireEvent.click`) are in `about-settings.tsx` and its test. Check each opener in the debug app before fixing. A menu item that closes its menu may need the menu button as the target.

## Progress

### 2026-12-18: phase 1 run

Commits on `feat/crash-log` (stack: `feat/crash-log` on `main`, `feat/crash-log-ui` on top, set up with `gh stack init`):

- 0463a07 Task 1.1. `KeepSome(1)` keeps the active file plus one older file (the plugin counts older files only). fern flushes after every record, so each `record` call is on disk when it returns, and `log::logger().flush()` reaches the file too. Enums defined from the code: sign-in `token`/`device_flow`; erase steps `marker`/`credential`/`pointer`/`store`/`folder`; queued actions `mark_read`/`mark_done`/`unsubscribe`/`subscribe`. Test helper: `diagnostics::test_log::lines_during` (a capturing logger behind a `OnceLock`), for Task 2.4 to reuse.
- 300220f Task 1.2. The guard also rejects `OsString` and any `str` not written `&'static str`. Shown failing on scratch `String` and `Box<str>` fields.
- c9aa41b Task 1.3. `diagnostics::install_panic_hook()` and `diagnostics::session::SessionMarker` (`begin`, `end`, `resume`), managed as Tauri state. `request_restart` in tauri 2.12.5 emits `RunEvent::Exit` (read in the crate source), so an update restart records `app.exit` and removes the marker. Rust tests: 1127 passed; clippy and fmt clean.

Crash check passed (mock debug build with abort panics, rebased on `main` after the Tauri version fix, so no version-mismatch flag was needed). The log read, in order: `app.started`, `crash at=src/lib.rs:210:17`, `app.started`, `app.previous_session ended=unexpectedly`, `app.exit`, `app.started`, `app.exit`. No tauri or reqwest lines and no "forced panic" text. The temporary panic trigger was reverted and the patch file deleted.

### 2026-12-18: phase 2 run

Commits on `feat/crash-log`. Rust tests 1144 + 1 (from 1127 + 1); clippy (dev and release) and fmt clean.

- b952c57 Task 2.1. `db.opened` is recorded in `db::open`; `db.open_failed` in `auth::session::open_database` (a database newer than the app records `kind=other`). The database opens in `.setup`, so no event is lost. Added `WindowStep::BuildWebview` for a content webview that fails to build in `window::switch_main_window`. `window::failure_kind(&tauri::Error)` maps Tauri errors.
- cae6e20 Task 2.2. REST helpers (`rest_get`, `rest_get_accept`, `rest_send`) take `op: &'static str` first; names: `Notifications`, `Viewer`, `TeamMemberships`, `BotLookup`, `CiRuns`, `CiPulls`, `CiJobs`, `Release`, `MarkRead`, `MarkDone`, `Unsubscribe`, `Subscribe`. `request.failed` is recorded in `GitHubClient::rest` and `send_graphql`, once per sent request, never for a request held locally by the rate-limit gate or for `offline`. `sync.failed` is deduplicated by `FailureStreak` in `sync/poller.rs` (see the catalog note). The debug request, poll, and inbox-changed lines go through `diagnostics::debug_line` (stderr, debug builds only; it prints REST paths, which is why it never touches the log).
- 1b7ded8 Task 2.3. `serde_path_to_error` 0.1.20. `decode_text`/`decode_value` in `github/mod.rs` own the decode and the `parse.failed` record; `RestResponse` carries its `op`. A GraphQL body that fails to decode records both `parse.failed` and `request.failed kind=bad_body status=200`. Guard `should_hold_no_data_keyed_maps_in_github_responses` allowlists `Envelope` and `GraphQlError` (its `path: Vec<Value>` cannot fail).
- ed3d368 Task 2.5. Optional MB values print through `event::MaybeMb`. On Windows the lowest renderer process id stands for the UI process, and an unresponsive renderer is recorded once until it exits. ADR `docs/adr/2026-12-18-webkit-ui-process-memory.md`. Manual macOS check passed in the mock debug app: `memory.high app_mb=30 ui_mb=100 threads=250 webviews=1`, then after `kill -9` of the WebContent process one `webview.ended reason=unknown last_ui_mb=100`, one reload to the inbox, and a new `memory.high ... ui_mb=93` for the new process. The Windows and Linux code can't be tested on the development machine.
- be21313 Task 2.4. The planted-name test (`diagnostics/planted_names.rs`) drives the REST and GraphQL request paths and the panic hook; it does not drive a poller tick, because `FailureStreak` is private to the poller, and every `sync.failed` field is typed, so it can't carry text.

### 2026-12-18: phase 3 run

`feat/crash-log-ui` rebased onto `feat/crash-log` (be21313) with `gh stack rebase --no-trunk`, so the stale `origin/feat/crash-log` was not pulled; its duplicate plan commit dropped out. Commits on `feat/crash-log-ui`. Rust tests 1152; vitest 2040; clippy (dev and release), tsc, eslint clean.

- 5b593e5 Task 3.1. `record_webview_error` in `src-tauri/src/commands/diagnostics.rs`; IPC types `WebviewErrorReport` and `WebviewFrame` (ts-rs). `event.rs` gained only `TS` derives on `WebviewSource` and `WebviewErrorType`. The command needed an entry in `APP_COMMANDS` (`src-tauri/build.rs`) and its own `allow-record-webview-error` capability; the log plugin's permission was not added. A frame whose name fails `AssetName` counts as external. The repeat drop lives in Rust (`admit`, a `static Mutex`): key is type plus first valid frame, 10-second window, at most 32 recent keys, and a full list drops new reports. React 19.3's default `onUncaughtError` calls `window.reportError`; the custom handler replaces it, so a render error is reported once (read in the React source). Debug builds load bundled assets from `tauri://localhost/assets/`, so frames appear; only `tauri dev` reports every frame as external. Manual mock debug check passed: render, uncaught, and rejection lines, a repeat within 10 seconds dropped, no message text.
- 4e39246 Task 3.2. `build.sourcemap: 'hidden'`; `scripts/move-source-maps.mjs` runs at the end of `build:web` (Tauri's `beforeBuildCommand`). Changed from the plan: one `.tar.gz` per platform (`gitthreads-<version>-sourcemaps-<macos|windows|linux>.tar.gz`), because asset names matched across two macOS builds but Windows and Linux couldn't be compared locally, and `zip` isn't guaranteed in the Windows runner's bash. `publish` now expects 12 build files. actionlint, zizmor, and `gh actions-lock --verify` clean. A Windows path bug (`URL.pathname` passed to `path.relative`) was fixed in review with `fileURLToPath`. Not yet run in CI: the draft release, and whether the per-platform maps match the shipped hashes.

### 2026-12-18: phases 4 and 5 run

Commits on `feat/crash-log-ui`. Rust tests 1155 + 1; vitest 2041; clippy, tsc, eslint clean.

- a0d936d Task 4.1. `get_diagnostic_log` returns `String`, not `Result`: an unreadable active file adds "The log file couldn't be read." after the header, and a missing rotated file adds nothing. It reads `mock_mode` from `AppState`, because Tauri rejects an async command that borrows `State` without returning `Result`. `diagnostics::log_file_stem` is shared by the plugin and the command. Rotated names are `<stem>_YYYY-MM-DD_HH-MM-SS.log` (plus `_<n>` within one second), read in `tauri-plugin-log` 2.10.2 and matched strictly. The 65,536-character issue limit was not confirmed; 60,000 stays. Copy is green and `aria-disabled` until the text loads; lines wrap. The manual check found focus not returning on close (WebKit doesn't focus a button on click); fixed with `returnFocusRef` and a test that clicks with `fireEvent.click`. Manual mock debug check passed.
- ae39306 Task 5.1. ADR `docs/adr/2026-12-18-diagnostic-log.md`. `docs/behavior.md` About paragraph also updated. `docs/releasing.md` already described the per-platform source-map archives. Doc audits clean.

## Lessons from planning

- The first plan allowed crash messages and a regex cleanup as a safety net. That couldn't support "no user data", because a name has no pattern to match. The rule became: only values defined in our code ever reach the log.
- Encoding or hashing names was considered and rejected: finding a name in free text is the unsolved part, and a hash of a public name is reversible by guessing.
- The first plan had no memory data. A spike that doesn't crash left no line, and a WebKit kill of the UI process left none either, because the app process survives it.
- Web research said Tauri had no hook for the UI process ending. The locked Tauri 2.13.0 source has one. Check the locked crate source before planning around a missing API.

## Sources

- tauri-plugin-log `Builder`, `TargetKind`, `RotationStrategy`: https://docs.rs/tauri-plugin-log/latest/tauri_plugin_log/ (2.10.2, checked 2026-12-17)
- Tauri logging plugin guide: https://v2.tauri.app/plugin/logging/
- Signal Desktop redaction (pattern-based, the approach rejected here): https://github.com/signalapp/Signal-Desktop/blob/main/ts/util/privacy.node.ts
- Sentry server-side scrubbing defaults: https://docs.sentry.io/security-legal-pii/scrubbing/server-side-scrubbing/
- Memory sources, checked 2026-12-18:
  - Firefox switched its macOS total to `phys_footprint` to match Activity Monitor: https://bugzilla.mozilla.org/show_bug.cgi?id=1786860
  - Chromium memory concepts (private memory, per-OS ground truth): https://chromium.googlesource.com/chromium/src/+/main/docs/memory/key_concepts.md
  - WebView2 `ICoreWebView2Environment8::GetProcessInfos`: https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2environment8
  - WebView2 process failure events: https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/process-related-events
  - WebKitGTK termination reasons: https://webkitgtk.org/reference/webkit2gtk/stable/enum.WebProcessTerminationReason.html
  - `handle_alloc_error` aborts without unwinding: https://doc.rust-lang.org/std/alloc/fn.handle_alloc_error.html
  - `_webProcessIdentifier` is declared in WebKit's `Source/WebKit/UIProcess/API/Cocoa/WKWebViewPrivate.h`.
  - Block's Tauri app reads the WebContent process ID the same way, guarded by `respondsToSelector:`: https://github.com/block/berd/blob/main/src-tauri/src/services/renderer_monitor.rs
  - `memory-stats` 1.2.0 reports resident size on macOS, not the footprint, so it isn't used.
