---
date: 2026-12-17
project: gitthreads
---

# Diagnostic log

## Summary

GitThreads keeps a small diagnostic log on the user's computer. It records app events, failures, and crashes. In Settings > About, "Copy diagnostics" becomes a button that opens the log in a dialog. The dialog shows exactly what will be shared and has a Copy button. The copied text starts with the same system details the button copies today (version, OS, architecture), so nothing is lost.

The log never holds user data: no notifications, titles, repositories, owners, logins, URLs, or GitHub's error text. This is guaranteed by construction, not by cleaning text afterward. Every line is built only from values defined in GitThreads' own code. The compiler, a source-scan test, and a planted-name test enforce it. Nothing leaves the computer unless the user copies it.

Out of scope: tracking user actions (clicks, keys, navigation), native crash dumps, upload of any kind, and a user-facing log level setting.

## Task overview

| Task | Phase                 | PR  | Depends on    | Parallel with | Status |
| ---- | --------------------- | --- | ------------- | ------------- | ------ |
| 1.1  | 1. Foundation         | 1   | none          | none          | todo   |
| 1.2  | 1. Foundation         | 1   | 1.1           | none          | todo   |
| 1.3  | 1. Foundation         | 1   | 1.2           | none          | todo   |
| 2.1  | 2. Record Rust events | 1   | 1.3           | 2.2           | todo   |
| 2.2  | 2. Record Rust events | 1   | 1.3           | 2.1           | todo   |
| 2.3  | 2. Record Rust events | 1   | 2.2           | 2.1           | todo   |
| 2.4  | 2. Record Rust events | 1   | 2.1, 2.2, 2.3 | none          | todo   |
| 3.1  | 3. Webview errors     | 2   | PR 1          | 3.2           | todo   |
| 3.2  | 3. Webview errors     | 2   | none          | 3.1, 4.1      | todo   |
| 4.1  | 4. Settings dialog    | 2   | 3.1           | 3.2           | todo   |
| 5.1  | 5. Docs               | 2   | all above     | none          | todo   |

Why the order is mostly sequential:

- 1.1, 1.2, and 1.3 all edit `src-tauri/src/diagnostics/mod.rs`, and 1.3 and 2.1 both edit `src-tauri/src/lib.rs`.
- 2.2 and 2.3 both edit `src-tauri/src/github/graphql.rs` and `src-tauri/src/github/rest.rs`. 2.2 changes the `read_response` callers there.
- 2.1 and 2.2 touch no common file. They can run in parallel only because 1.1 defines the whole event catalog up front. A phase 2 task that needs a new event variant waits for the others and adds it alone.
- 3.1 and 4.1 both create `src-tauri/src/commands/diagnostics.rs`, edit `generate_handler!` in `src-tauri/src/lib.rs` and `src/ipc/commands.ts`, and regenerate bindings.
- 3.2 touches only the build and the release workflow.

## Pull requests

| PR  | Branch              | Base             | Phases  |
| --- | ------------------- | ---------------- | ------- |
| 1   | `feat/crash-log`    | `main`           | 1, 2    |
| 2   | `feat/crash-log-ui` | `feat/crash-log` | 3, 4, 5 |

PR 1 writes the log file with no UI. It is reviewable alone: the guard tests and the planted-name test prove the privacy rule. PR 2 adds webview capture, the dialog, and the docs.

## Architecture decisions

- **Typed events, not log strings.** Code records an event by building a value of `DiagEvent` (see "Event catalog"). There is no function that takes free text. Fields may only be enums defined in this repo, numbers, booleans, timestamps, `&'static str`, and the two validated types below. A `&'static str` can only be a literal compiled into the app, so it can't hold data from GitHub.
- **Two validated types for code locations.** `CodeLocation` is built only from `std::panic::Location`, so it holds a source path and line from the build. `AssetName` is built only through a constructor that accepts `^[A-Za-z0-9_-]{1,64}\.js$`, for webview stack frames.
- **No cleaning step.** Pattern-based scrubbing (Signal Desktop's approach) only removes shapes it knows. A repository called `docs` has no shape. Hashing names still identifies them, since anyone can hash a public repo name and compare. Matching against stored names misses data the app hasn't saved yet, which is when parse crashes happen. All three were rejected.
- **Crash text is dropped.** A Rust panic message or a JavaScript error message can quote the data being handled (serde quotes the rejected value; reqwest errors include the URL; WebKit's JSON error quotes the token). The log keeps only the location: the file and line for Rust, and the error type plus stack frame positions for the webview. The version in the log plus the line number identify the exact code.
- **Parse failures record the field path, not the value.** A failed response decode records the operation, the Rust type being read, and the path of field names, such as `repository.pullRequest.timelineItems.nodes[3].author`. Field names come from GitHub's schema as declared by our `Deserialize` types; indices are numbers. See Task 2.3 for why this holds and the guard that keeps it true.
- **No crash dumps.** A minidump is a megabyte-plus binary that a user can't paste into an issue, needs per-release debug symbols to read, and is a memory snapshot that can hold a token or notification text. Rust panics are caught by the hook instead. macOS and Windows already save their own reports for native crashes. Adding dumps later would be an additive feature, but it would change the README's privacy promise, so it would need to be opt-in.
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
  ```

### Event catalog

Defined in full in Task 1.1 so phase 2 tasks don't edit the same file. `FailureKind` is one enum used everywhere: `offline`, `timeout`, `rate_limited`, `unauthorized`, `not_found`, `forbidden`, `server_error` (5xx), `client_error` (other 4xx), `graphql_error`, `bad_body`, `sign_in_unreadable`, `io`, `database`, `other`.

| Event                  | Level      | Fields                                                                     | Recorded from                                    |
| ---------------------- | ---------- | -------------------------------------------------------------------------- | ------------------------------------------------ |
| `app.started`          | info       | version, os, os_version, arch, mock                                        | `lib.rs` `run`, after the plugin is set up       |
| `app.previous_session` | warn       | ended (`unexpectedly`); recorded only when the marker was left behind      | `lib.rs` `run`                                   |
| `app.exit`             | info       | none                                                                       | `RunEvent::Exit` in `lib.rs`                     |
| `db.opened`            | info       | schema_version, migrated_from (optional)                                   | database open in launch                          |
| `db.open_failed`       | error      | kind (`busy`, `corrupt`, `read_only`, `disk_full`, `cannot_open`, `other`) | database open in launch                          |
| `session.signed_in`    | info       | method (sign-in method enum)                                               | `commands/session.rs`                            |
| `session.signed_out`   | info       | none                                                                       | `commands/session.rs`                            |
| `session.erase`        | info/error | step (enum), ok                                                            | `commands/session.rs`, `auth/session.rs`         |
| `request.failed`       | warn       | api (`rest`, `graphql`), op (`&'static str`), kind, status (optional)      | `github/mod.rs` `read_response`                  |
| `rate_limit.hold`      | warn       | resource (`core`, `graphql`, `search`, `other`), resume_in_secs            | the rate-limit gate in `github/limits.rs`        |
| `rate_limit.cleared`   | info       | none                                                                       | the rate-limit gate                              |
| `parse.failed`         | error      | op, type (`std::any::type_name`), path (validated field path)              | `github/graphql.rs`, `github/rest.rs`            |
| `sync.failed`          | warn       | stage (`&'static str`), kind, consecutive                                  | `sync/poller.rs`                                 |
| `sync.recovered`       | info       | after (failure count)                                                      | `sync/poller.rs`                                 |
| `check.failed`         | warn       | check (`activity`, `branch`, `ci_run`), kind                               | `sync/activity_check.rs`, `sync/branch_check.rs` |
| `action.failed`        | warn       | action (queued action enum), kind, attempt                                 | `actions.rs`                                     |
| `news.check_failed`    | info       | source (`changelog`, `blog`), kind                                         | `news/check.rs`                                  |
| `status.check_failed`  | info       | kind                                                                       | `github_status/check.rs`                         |
| `update.failed`        | warn       | step (`check`, `download`, `install`, `cleanup`), kind                     | `app_update.rs`, `commands/app_update.rs`        |
| `backup.failed`        | warn       | op (`export`, `import`), kind                                              | `commands/backup.rs`                             |
| `window.failed`        | warn       | step (`tray`, `clear_browsing_data`, `remove_store`), kind                 | `lib.rs`, `window.rs`                            |
| `crash`                | error      | at (`CodeLocation`)                                                        | the panic hook (Task 1.3)                        |
| `webview.error`        | error      | source (`render`, `uncaught`, `rejection`), type, frames, external_frames  | `record_webview_error` command (Task 3.1)        |

Successful syncs and requests are not recorded. A poll runs every minute and would push useful lines out of a 1 MB file. `sync.recovered` marks the end of a failure run.

Values that look safe but aren't, and their replacement:

- `RequestError::Forbidden(String)`, `Http { message }`, `GraphQl(Vec<String>)` in `src-tauri/src/github/limits.rs` carry GitHub's text. Record `FailureKind` and the status only.
- The `x-ratelimit-resource` header is GitHub's string. Map it to the resource enum, with `other` for anything unknown.
- REST paths contain owner and repo. Record the operation name, never the path.
- The update version from the release feed: parse to semver numbers or drop it.
- `rusqlite` and `std::io` errors can contain file paths with the user's name. Map them to `FailureKind`.

## Tasks

### Phase 1: Foundation

#### Task 1.1: Diagnostics module, event types, and the log file

- **Goal:** A `diagnostics` module that writes typed events to the log file, set up in the app, with no caller yet besides `app.started`.
- **Files:** new `src-tauri/src/diagnostics/mod.rs` (`record`, setup), `src-tauri/src/diagnostics/event.rs` (`DiagEvent`, `FailureKind`, every field enum, `CodeLocation`, `AssetName`), `src-tauri/Cargo.toml`, `src-tauri/src/lib.rs`, `src-tauri/src/github/limits.rs` (`RequestError::kind() -> FailureKind`).
- **Depends on:** none.
- **Steps:**
  - Add `tauri-plugin-log` and `log`. Build the plugin with `clear_targets()`, one `LogDir` target with the file name from "File and size", `level(LevelFilter::Off)` and `level_for("diagnostics", LevelFilter::Info)`, `max_file_size`, `rotation_strategy`, and a `format` that writes the line shape above.
  - Register it first in the builder chain in `run` (`src-tauri/src/lib.rs`, around the `.plugin(..)` calls near line 174), so events from launch are captured.
  - `pub fn record(event: DiagEvent)` calls `log::log!(target: TARGET, level, "{event}")` with `const TARGET: &str = "diagnostics"`. The filter matches `record.target()`, so `level_for` must use the same string. A mismatch gives an empty file with no error; the `Display` test should also check one line reaches a test logger with that target. `DiagEvent` implements `Display` by matching each variant and writing its name and `key=value` fields.
  - `CodeLocation::from(&std::panic::Location)` keeps the path relative to the crate (`src/...`) for this crate, and `<crate>/<path after src/>` for a dependency (dependency paths on a builder include its home folder).
  - Record `app.started`. The OS version comes from `tauri_plugin_os::version()` in Rust.
  - The plugin installs the global logger while the Tauri app builds. A `record` call before that is dropped silently. Record `app.started` and the marker check (Task 1.3) in `.setup(..)` (`lib.rs` ~190) or later. `finish_pending_erases` already runs after the first webview exists, so its events are safe.
  - Verify `KeepSome(n)` semantics with a small file size in a debug build, and set `n` so exactly one older file is kept.
- **Done when:** a debug build writes `app.started` to the file in the OS log folder. No tauri or reqwest lines appear in it. `cargo test` covers `Display` output for a few variants, and `CodeLocation` for a crate path and a dependency path.

#### Task 1.2: Guard tests

- **Goal:** Make the privacy rule fail the build when broken, in the style of `should_expose_token_values_only_where_they_are_sent_or_stored` in `src-tauri/src/auth/mod.rs` (it scans source files with a regex and allowlists files).
- **Files:** `src-tauri/src/diagnostics/mod.rs` (tests).
- **Depends on:** 1.1.
- **Steps:**
  - `should_hold_no_free_text_in_diagnostic_events`: scan `diagnostics/event.rs` and fail on `String`, `&str` without `'static`, `Cow`, `Box<dyn`, `serde_json::Value`, `Vec<String>`, `PathBuf`, `Path`.
  - The second guard (only `diagnostics` writes output) can't pass until phase 2 removes the existing `eprintln!` calls, so it lives in Task 2.4.
- **Done when:** the test passes and fails when a `String` field is added to an event in a scratch edit.

#### Task 1.3: Panic hook and unclean-exit marker

- **Goal:** Record `crash` with its location, and `app.previous_session` when the last run didn't exit cleanly.
- **Files:** `src-tauri/src/diagnostics/mod.rs`, `src-tauri/src/lib.rs` (the `.run(|app, event| ..)` closure near line 283, which already matches `RunEvent::Exit`), `src-tauri/src/commands/app_update.rs` (`restart_to_update`).
- **Depends on:** 1.2.
- **Steps:**
  - `std::panic::set_hook` that records `crash` with `CodeLocation` from `info.location()`, then calls `log::logger().flush()`, then calls the previous hook. Never read `info.payload()`.
  - Release builds use `panic = "abort"` (`src-tauri/Cargo.toml`, `[profile.release]`), so the process ends right after the hook. The flush is what gets the line to disk. Confirm with a deliberate panic in a release build.
  - Marker file `session-running` (`session-running-mock` in mock mode) in the app data folder: if present at launch, record `app.previous_session`; then write it. Delete it on `RunEvent::Exit`. Check whether `restart_to_update` reaches `RunEvent::Exit`; if not, delete the marker before restarting.
- **Done when:** a release build with a forced panic shows a `crash` line with the right file and line after relaunch, followed by `app.previous_session ended=unexpectedly`. A normal quit and an update restart leave no such line.

### Phase 2: Record Rust events

The phase replaces every `eprintln!` outside `mcp/` (listed per task) and adds the events in the catalog. Each task uses only the variants from Task 1.1.

#### Task 2.1: Lifecycle, session, update, backup, and window events

- **Files:** `src-tauri/src/lib.rs` (lines ~148–158 unfinished erases, ~209 tray icon), `src-tauri/src/window.rs` (~405, ~507), `src-tauri/src/app_update.rs` (~232, 323, 477, 482, 617, 678), `src-tauri/src/commands/app_update.rs` (~48), `src-tauri/src/commands/session.rs` (~172), `src-tauri/src/auth/session.rs` (~353, ~436), `src-tauri/src/commands/backup.rs`, the database open path in launch.
- **Depends on:** 1.3.
- **Done when:** no `eprintln!` remains in these files; each failure path records its event with a `FailureKind`, never the error text.

#### Task 2.2: Request, rate-limit, sync, check, action, news, and status events

- **Files:** `src-tauri/src/github/mod.rs` (`read_response`), `src-tauri/src/github/limits.rs` (the gate), `src-tauri/src/sync/poller.rs` (`tolerate_other` ~line 680, the poll and inbox-changed debug lines ~101 and ~1271, `Failure` at ~254), `src-tauri/src/sync/activity_check.rs`, `src-tauri/src/sync/branch_check.rs`, `src-tauri/src/actions.rs`, `src-tauri/src/news/check.rs` (~72), `src-tauri/src/github_status/check.rs` (~98), and the two `read_response` callers: `src-tauri/src/github/graphql.rs` (~450) and `src-tauri/src/github/rest.rs` (~96).
- **Depends on:** 1.3.
- **Steps:**
  - The `operation: Option<&str>` parameter of `read_response` becomes `Option<&'static str>`; callers pass literals. `tolerate_other`'s `stage: &str` becomes `&'static str`.
  - The debug-only request line (`request_log_line` in `src-tauri/src/github/mod.rs`) moves into `diagnostics` as a debug-build stderr helper. It never goes to the file.
  - `sync.failed` carries a consecutive count; `sync.recovered` fires on the first good sync after failures.
  - The per-poll and inbox-changed lines stay debug-only stderr through the diagnostics helper, never the file.
- **Done when:** no `eprintln!` remains in these files. Running the mock server with a failing fixture (see `docs/development.md`, mock server) writes `request.failed` and `sync.failed` lines, then `sync.recovered`.

#### Task 2.3: Field path for parse failures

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
  - Format the path as dot-separated keys with `[index]`; enum segments use the variant name.
- **Done when:** a mock fixture with a wrong field type writes a `parse.failed` line whose path names the field. The guard test fails on a scratch `HashMap<String, String>` field.

#### Task 2.4: Planted-name test

- **Goal:** Prove end to end that no response data reaches the log.
- **Files:** a new test module in `src-tauri/src/diagnostics/` or under `src-tauri/tests/`, using `wiremock` (already a dev-dependency) and a test logger that captures formatted lines.
- **Depends on:** 2.1, 2.2, 2.3.
- **Steps:**
  - Add `should_write_to_the_log_only_from_diagnostics` in `src-tauri/src/diagnostics/mod.rs`, in the style of the token test. It scans every `.rs` file under `src-tauri/src` and fails on `log::`, `eprintln!`, `println!`, `eprint!`, `print!`, and `dbg!` outside `src-tauri/src/diagnostics/` and `src-tauri/src/mcp/`. MCP keeps its stderr lines because MCP mode has no log file. Build the forbidden names from parts, as the token test does, so the test file doesn't match itself.
  - Serve responses where every string is a canary (`canary-owner`, `canary-repo`, `canary-login`, `canary title`), including: a 403 whose message names the canary repo, a 502, a GraphQL error list with canary text, a body with a canary value in a wrongly typed field, and a rate limit with a canary resource header. Drive the request functions and one poller tick through them. Trigger a panic whose message contains a canary under `catch_unwind` with the hook installed. Assert no captured line contains `canary`.
- **Done when:** both tests pass. The planted-name test fails when one recorder is changed to log the error's `Display`, and the output guard fails on a scratch `eprintln!`.

### Phase 3: Webview errors

#### Task 3.1: Capture webview errors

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

#### Task 3.2: Source maps for each release

- **Goal:** Make minified frame positions readable for a released version.
- **Files:** `vite.config.ts` (`build.sourcemap: 'hidden'`), `.github/workflows/release.yml` (the build step near line 152 and `gh release upload` near line 278), a small script that moves `.map` files out of `dist` before Tauri bundles it.
- **Depends on:** none.
- **Steps:** keep maps out of the installed app. Upload them as one zip release asset. Check that the JavaScript file names match across the three platform builds; if they do, upload from one job, otherwise per platform. Follow the repo's workflow security rules for the release workflow.
- **Done when:** a draft release from the workflow carries the source map zip, and the installed app contains no `.map` files.

### Phase 4: Settings dialog

#### Task 4.1: Diagnostic log dialog in About

- **Goal:** Replace "Copy diagnostics" with a button that opens the log in a dialog with Copy.
- **Files:** `src/components/settings/about-settings.tsx` (`handleCopy` builds the current text from `@tauri-apps/plugin-os`), `src/components/settings/about-settings.test.tsx` (the test "should copy the version, operating system, and architecture"), new `src-tauri/src/commands/diagnostics.rs` command `get_diagnostic_log() -> Result<String, AppError>`, `src/ipc/commands.ts`, `src-tauri/src/lib.rs`.
- **Depends on:** 3.1, which creates `commands/diagnostics.rs` and edits the same registration lines.
- **Steps:**
  - Rust builds the whole text: a header with version, OS, OS version, and architecture, then the newest lines from the current and rotated files, cut to 60,000 characters at a line boundary so it fits in a GitHub issue body. The commonly cited limit is 65,536 characters; confirm it before settling the cap. `async`, since it reads files.
  - The dialog shows one line saying what the log contains and that it holds no notifications, repositories, or account details, then the text in a scrollable, focusable, labeled monospace area, then Copy and Close. Copy announces through the live region and shows "Copied", as the current button does.
  - Load `.claude/rules/ui.md`, the `ui-copy` skill, and the `web-accessibility` skill before writing the dialog.
  - Update the existing copy test to the new flow rather than deleting it.
- **Done when:** the dialog shows the header and recent lines in a debug build, Copy puts the same text on the clipboard, and the UI tests pass.

### Phase 5: Docs

#### Task 5.1: Reference docs and ADR

- **Depends on:** all above.
- **Files and changes:**
  - New ADR `docs/adr/<date>-diagnostic-log.md` per `docs/adr/README.md`: typed events over scrubbing, dropped crash text, no crash dumps, no action tracking, kept across erase. Alternatives from "Architecture decisions".
  - `README.md`, "Privacy and security": add "GitThreads keeps a small diagnostic log on your computer to help fix bugs. It records app events and errors, never your notifications, repositories, or account. It leaves your computer only if you copy it into a bug report."
  - `docs/architecture.md`: a "Diagnostic log" section (module, event rules, guards, file location, the panic hook, the webview path); update the "Secrets in output" paragraph (line ~60), which describes the debug request line; update "About".
  - `docs/error-handling.md`: every failure is recorded in the diagnostic log, whether or not the UI shows it.
  - `docs/development.md`: where the log file lives per OS, the mock file name, and how to read webview frames with a release's source maps.
  - `docs/glossary.md`: "diagnostic log" with its UI label and code name.
- **Done when:** the doc audit commands from the doc rules return no hits in reference docs.

## Potential issues

- `KeepSome(n)` counting is undocumented. Task 1.1 verifies it.
- If the plugin's file output doesn't flush on `log::logger().flush()`, the `crash` line is lost under `panic = "abort"`. Task 1.3 confirms in a release build; the fallback is writing the line directly to the file from the hook.
- An update restart or an OS shutdown that skips `RunEvent::Exit` would show a false "ended unexpectedly". The wording says "unexpectedly", not "crashed", for this reason.
- Webview stacks differ across WebKit, WebView2, and WebKitGTK. The parser tests cover the two formats; check Linux by hand once.
- A future GitHub type with a data-keyed map would break the field path guarantee. Task 2.3's guard catches it.

## Lessons from planning

- The first plan allowed crash messages and a regex cleanup as a safety net. That couldn't support "no user data", because a name has no pattern to match. The rule became: only values defined in our code ever reach the log.
- Encoding or hashing names was considered and rejected: finding a name in free text is the unsolved part, and a hash of a public name is reversible by guessing.

## Sources

- tauri-plugin-log `Builder`, `TargetKind`, `RotationStrategy`: https://docs.rs/tauri-plugin-log/latest/tauri_plugin_log/ (2.10.2, checked 2026-12-17)
- Tauri logging plugin guide: https://v2.tauri.app/plugin/logging/
- Signal Desktop redaction (pattern-based, the approach rejected here): https://github.com/signalapp/Signal-Desktop/blob/main/ts/util/privacy.node.ts
- Sentry server-side scrubbing defaults: https://docs.sentry.io/security-legal-pii/scrubbing/server-side-scrubbing/
