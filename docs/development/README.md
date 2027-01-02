# Development

How to build, run, and check GitThreads. Conventions for code and docs are in `AGENTS.md`.

Larger topics have their own docs:

| Doc                                   | Covers                                                                                                            |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| [Mock mode](mock-mode.md)             | The mock server: accounts, tokens, scenarios, mock cases, ticks, sign-in, news feeds, GitHub status, agent access |
| [Local data](local-data.md)           | Where the app keeps its files, and how to reset the mock database                                                 |
| [CI](ci.md)                           | When the Rust checks run, what to do when a job is cancelled or fails, the Actions lockfile, dependency updates   |
| [UI memory](ui-memory.md)             | Why the UI's memory grows on macOS, how to reproduce and measure it, and what has been ruled out                  |
| [Testing updates](testing-updates.md) | How to check a new version and the out-of-date screen end to end                                                  |

## Supported systems

GitThreads runs on macOS 26 or newer (Apple Silicon), Windows 11, and Linux with glibc 2.39 or newer (Ubuntu 24.04, Debian 13, or a system of the same age). The rule: support a system only while its vendor ships security fixes for it, and not when it is within about a year of losing them.
GitThreads is developed on macOS, so macOS is the system every script and check here is known to work on.

- **macOS:** fully supported.
- **Linux and Windows:** CI builds the Rust core and runs its tests on both (see `ci.md`), but only user reports check the app there, so treat the steps below as untested. [Windows and Linux](../platform-notes.md#windows-and-linux) lists how the app differs there: tray icon, badge, alerts, and webview data.

On Windows, the app creates its files without Unix permission modes. The data folder under `%APPDATA%` inherits the user profile's access list, which already keeps other standard users out.

`pnpm dev:web` runs the UI in a browser with no Rust core, so it works on any system with Node.

## Setup

On every system:

- Rust 1.94 or newer (`rustup`)
- Node 26
- pnpm 12

System packages:

- **macOS:** Xcode command line tools (`xcode-select --install`).
- **Linux (Debian and Ubuntu):** the WebKitGTK and build packages Tauri needs:

  ```bash
  sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev
  ```

  For other distributions, see the Linux section of Tauri's [prerequisites](https://tauri.app/start/prerequisites/).

- **Windows:** Microsoft C++ Build Tools with the "Desktop development with C++" workload, and WebView2, which Windows 11 already includes. See the Windows section of Tauri's [prerequisites](https://tauri.app/start/prerequisites/).

Install dependencies with `pnpm install`. This also sets up the Git hook that formats each commit.

## Scripts

Run them from the repository root. `package.json` lists every script. These need more than their name says:

| Script             | Purpose                                                                                                                                                                                        |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev`         | Run the app in a Tauri window                                                                                                                                                                  |
| `pnpm dev:web`     | Run the UI in a browser, with no Rust core                                                                                                                                                     |
| `pnpm build`       | macOS only. Build the release `.app`. It builds no DMG, because the DMG bundler drives Finder and needs Automation access                                                                      |
| `pnpm build:debug` | macOS only. Build a debug `.app`                                                                                                                                                               |
| `pnpm clean`       | Delete the Rust build output ([Build memory and disk space](#build-memory-and-disk-space))                                                                                                     |
| `pnpm gen:types`   | Regenerate `src/ipc/bindings/*.ts` after a change to a Rust type that the UI receives. It leaves the file of a removed type behind, so delete that file by hand                                |
| `pnpm check:docs`  | Check that pointers between docs name a doc and a section that exist, and that a pointer to a long doc names a section. `scripts/doc-paths.json` sets the word limit and which docs are exempt |
| `pnpm check:api`   | Report changes in GitHub's REST and GraphQL APIs that touch the app. A monthly workflow runs it too. [API change watch](../api-notes.md#api-change-watch) says how to handle its pull request  |

## Build memory and disk space

`.cargo/defaults.toml` limits how many compile jobs each Rust build runs at once. The limit applies to each build on its own, so builds in separate worktrees still add up. To use a different number, create `.cargo/local.toml` in the worktree. Git ignores it:

```toml
[build]
jobs = 2
```

For one command, set `CARGO_BUILD_JOBS`, which overrides both files.

`src-tauri/target/` keeps a separate copy of the compiled app for each kind of build and grows to tens of gigabytes. `pnpm clean` deletes all of it. The next build of each kind then recompiles every Rust dependency, so it is slow.

## Checks before a commit

Run all six. Each must pass with no errors:

```bash
pnpm lint
pnpm lint:rust
pnpm format:check
pnpm typecheck
pnpm test
pnpm test:rust
```

`scripts/checks.sh` runs all six on macOS or Linux, along with `pnpm check:docs`, `pnpm db:migration`, and `pnpm gen:types`. It prints one line per check and the errors of a failed one. A first build after `pnpm clean` can pass its time limit, so raise the limit with `CHECK_LIMIT`, in seconds.

While working, run only the affected tests:

```bash
pnpm exec vitest run --reporter=dot <test files>
cargo test --manifest-path src-tauri/Cargo.toml --lib <filter>
```

## Check the UI in a browser

In a plain browser the UI shows no data, because its data comes from Rust. `scripts/browser-stub.js` replaces the Rust backend with a stub that has sample threads. Its header says how to change what the backend returns. When the UI calls a new Tauri command, add the command to the stub.

- **It needs a running dev server.** `pnpm dev`, `pnpm dev:mock`, and `pnpm dev:web` each start one, on the fixed port in `vite.config.ts`. A second one can't start while the first runs, so use the one that is already up.
- **Load it by path.** Pass this to the Playwright `browser_run_code_unsafe` tool. The tool prints back the code it runs, so passing the path keeps the whole stub out of the output. A semicolon after the last brace breaks it:

  ```text
  async (page) => {
    await page.addInitScript({ path: 'scripts/browser-stub.js' });
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto('http://localhost:1420/');
    await page.getByRole('grid').waitFor();
  }
  ```

- **It doesn't cover the app's own webview.** Check what depends on it, such as a click on a desktop alert, in the app itself.
- **Some settings start collapsed.** In Settings, expand the Sidebar and Desktop alerts groups to reach their pages.
- **Screenshots.** Save them in `.playwright-mcp/`, which Git ignores. Take them after a dialog's opening animation ends. For the images in the README, follow `docs/readme-screenshots.md`.

## Schema snapshot and test fixtures

- **Schema snapshot.** `src-tauri/src/db/schema_snapshot.sql` holds the `sqlite_master` SQL of a fresh database, and a test fails when the schema differs from it. After a schema change, regenerate it and commit it:

  ```bash
  GITTHREADS_UPDATE_SNAPSHOT=1 cargo test --manifest-path src-tauri/Cargo.toml should_match_the_schema_snapshot
  ```

- **Sample backups.** `src-tauri/src/backup/samples/` holds a complete backup of each released version, as the last release that wrote it did, and the tests check that the user's choices still have the same effect after an import. The list beside the current version's sample holds every field and allowed value of its format, and a test fails when the format differs from it. After raising `BACKUP_VERSION`, add a sample with every field set to something other than its default, add its expected result to `sample_tests.rs`, and write the list. `pnpm db:migration` refuses a change to a file that has shipped:

  ```bash
  GITTHREADS_UPDATE_BACKUP_FORMAT=1 cargo test --manifest-path src-tauri/Cargo.toml should_match_the_listed_format
  ```

- **UI rules fixture.** Two rules about threads run in both languages: which list holds a thread, and the unread item count. The window applies them to the threads it shows, which can lag the database while changes are held, and Rust applies them to the database. `src/test/ui-rules-fixture.json` holds Rust's answers for a set of threads, and the UI tests check theirs against it. When the Rust test says the file is out of date, for example after a field is added to `Thread`, regenerate it, run `pnpm test`, and fix whichever side disagrees:

  ```bash
  GITTHREADS_UPDATE_UI_RULES_FIXTURE=1 cargo test --manifest-path src-tauri/Cargo.toml should_match_the_ui_rules_fixture
  ```

- **Auto-done rules fixture.** `src/test/auto-done-rules-fixture.json` lists complete and incomplete Auto-done rules, because the rule form and the Rust core both decide which rules can be saved. Edit it by hand when the requirements change.
- **Thread search fixture.** `src/test/thread-search-fixture.json` lists titles, numbers, and queries with whether they match, because list search runs in the webview and the command palette's search runs in Rust. Edit it by hand when the rule changes.

## Diagnostic log

The log is `gitthreads-mock.log` in mock mode, in the app's log folder ([Where it is and how it leaves](../diagnostic-log.md#where-it-is-and-how-it-leaves)). Settings, About, View diagnostic log shows the same text.

To check that a crash line is written, add a temporary `panic!()` where a command runs, and do not commit it. Run `CARGO_PROFILE_DEV_PANIC=abort pnpm debug:mock-app` on macOS. A release build aborts on a panic, and the abort setting gives the debug build the same behavior, so the line must be flushed before the process ends. The log then ends with `crash at=src/...`, and the next launch writes `app.previous_session`.

To read a webview error, take its frames, such as `index-Bx3k9.js:1:48213`, and look them up in the source maps of the release the reporter ran, for the reporter's system ([Source maps](../releasing.md#source-maps)).

## Measuring

Measure request counts and local timings in mock mode, so a change can report numbers from before and after it.

- **Inbox size.** `MOCK_THREADS=<n> pnpm dev:mock` generates `<n>` threads per account instead of 200 (see [Environment variables](mock-mode.md#environment-variables)).
- **Requests.** A debug build prints one line to stderr per GitHub request, from `read_response` in `src-tauri/src/github/mod.rs`: `gitthreads: request <method> <path> (<operation>) -> <status> remaining=<n> resource=<name>`. The operation appears for GraphQL only. The line never carries the token, other headers, or the body. Count requests by counting these lines.
- **Ticks.** Each sync tick prints `gitthreads: poll <time>` (`run` in `src-tauri/src/sync/poller.rs`), so requests can be grouped per tick.
- **StrictMode doubles one request.** `src/main.tsx` wraps the app in `StrictMode`, so a dev build mounts the conversation pane twice per open. The conversation requests share one fetch in Rust, but `PullRequestChecks` goes out twice. Halve that count, or measure in a `pnpm build:debug` app (see [Debug build against the mock server](mock-mode.md#debug-build-against-the-mock-server)).
- **A failing request.** The `ci-runs-error` scenario fails every CI runs lookup, and the mock cases fail one thread's request (see [Scenarios](mock-mode.md#scenarios) and [Mock cases](mock-mode.md#mock-cases)).
- **Refetching an open thread.** Run `pnpm mock:tick new mainuser`, open the new top thread, then update it with `pnpm mock:tick comment mainuser`. The app sees the update within 60 seconds. `new` alone adds a different thread, so it never refetches the open one.
- **The database.** Open the mock account's `accounts-mock/<id>/gitthreads.sqlite3` (see `local-data.md`) with `sqlite3 -readonly`, so the measurement never writes to the app's data. Use `EXPLAIN QUERY PLAN` to check that a query uses an index.

Timing code, such as `Instant::now()` around a lock or a query, stays a local patch. Revert it before staging.
