# Development

How to build, run, and check GitThreads. Conventions for code and docs are in `AGENTS.md`.

## Supported systems

GitThreads runs on macOS 26 or newer (Apple Silicon), Windows 11, and Linux with glibc 2.39 or newer (Ubuntu 24.04, Debian 13, or a system of the same age). The rule: support a system only while its vendor ships security fixes for it, and not when it is within about a year of losing them.
GitThreads is developed on macOS, so macOS is the system every script and check here is known to work on.

- **macOS:** fully supported.
- **Linux and Windows:** CI builds the Rust core and runs its tests on both (see "CI"), but only user reports check the app there, so treat the steps below as untested. `docs/platform-notes.md`, "Windows and Linux", lists how the app differs there: tray icon, badge, alerts, and webview data.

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

Install dependencies with `pnpm install`. This also sets up the Git hook that formats each commit ([Formatting](#formatting)).

## Scripts

Run from the repository root.

| Script             | Purpose                                                                                                                                       |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev`         | Run the app in a Tauri window                                                                                                                 |
| `pnpm dev:web`     | Run the UI in a browser (no Rust core)                                                                                                        |
| `pnpm build`       | macOS only. Build the release `.app` (`tauri build --bundles app`; no DMG, because the DMG bundler drives Finder and needs Automation access) |
| `pnpm build:debug` | macOS only. Build a debug `.app`                                                                                                              |
| `pnpm build:web`   | Type-check and build the UI only                                                                                                              |
| `pnpm clean`       | Delete the Rust build output in `src-tauri/target/` ([Free disk space](#free-disk-space))                                                     |
| `pnpm gen:types`   | Regenerate `src/ipc/bindings/*.ts`                                                                                                            |
| `pnpm test`        | Run the UI tests                                                                                                                              |
| `pnpm test:rust`   | Run the Rust tests                                                                                                                            |
| `pnpm lint`        | Lint with ESLint                                                                                                                              |
| `pnpm lint:rust`   | Lint the Rust code with Clippy, with warnings as errors                                                                                       |
| `pnpm typecheck`   | Type-check the UI and `mock-server`                                                                                                           |
| `pnpm check:api`   | Report changes in GitHub's REST and GraphQL APIs that touch the app ([API change watch](#api-change-watch))                                   |

## Limit build memory

Each Rust build runs a limited number of compile jobs at once (`.cargo/defaults.toml`), so that two builds in separate worktrees are less likely to run a computer out of memory. The limit covers the `pnpm` scripts and direct `cargo` commands run inside the repository.

The limit applies to each build on its own. Builds in separate worktrees still run at the same time, and their jobs add up.

To use a different number, create `.cargo/local.toml`, which Git ignores. A lower number uses less memory, and a higher one can build faster:

```toml
[build]
jobs = 2
```

Each worktree reads its own copy of this file. To change the number for one command, set `CARGO_BUILD_JOBS`, which overrides both files:

```bash
CARGO_BUILD_JOBS=2 pnpm test:rust
```

## Free disk space

`pnpm dev`, `pnpm build`, `pnpm build:debug`, and `pnpm test:rust` share one Rust build folder, `src-tauri/target/`. Each script compiles the app with different settings and keeps its own copy of the compiled app, so the folder holds several copies and grows to tens of gigabytes. No build removes it on its own, because every build would then recompile every Rust dependency. To delete it, run `pnpm clean`.

This removes debug, test, and release output alike. The next build of each kind recompiles every Rust dependency, so it is slow.

The library builds as `rlib` only (`crate-type` in `src-tauri/Cargo.toml`). Tauri's starter adds `staticlib` and `cdylib` for iOS and Android, and each adds another full copy of the app library to every build. Add them back only if the app gains a mobile build.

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

`scripts/checks.sh` runs all six on macOS or Linux, along with `pnpm db:migration` and `pnpm gen:types`. It runs independent checks side by side, prints one line per check, and shows the errors of a failed one. Each check has a time limit, so a hung test can't run forever. A first build after `pnpm clean` can pass that limit, so raise it with `CHECK_LIMIT`, in seconds.

While working, run only the affected tests:

```bash
pnpm exec vitest run --reporter=dot <test files>
cargo test --manifest-path src-tauri/Cargo.toml --lib <filter>
```

After a change to a Rust type that the UI receives, run `pnpm gen:types`. It regenerates `src/ipc/bindings/*.ts` but leaves the file of a removed type behind, so delete that file by hand.

## Formatting

A Git pre-commit hook formats the files in each commit with Prettier and `cargo fmt`, so nobody formats by hand. CI runs `pnpm format:check` in case a commit skipped the hook. The hook and its commands are in `package.json` (`simple-git-hooks` and `lint-staged`). `preserveUnused` there keeps any other Git hooks a developer has set up in their clone.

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

## CI

`.github/workflows/ci.yml` runs on every pull request. The Release workflow also calls it on the release commit, and a pass there lets it build the release (see `docs/releasing.md`):

| Job              | Runs on                                                           | What it checks                                                                                                                                                                                                                     |
| ---------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lint-workflows` | Ubuntu                                                            | `actionlint` and `zizmor` on the workflow files                                                                                                                                                                                    |
| `test-webview`   | Ubuntu                                                            | `pnpm check:tauri-versions`, `pnpm db:migration` (one migration per release), `pnpm lint`, `pnpm format:check` (Prettier and `cargo fmt`), `pnpm typecheck`, `pnpm test`, `pnpm build:web`                                         |
| `rust-systems`   | Ubuntu                                                            | Picks the systems `test-rust` runs on (see below)                                                                                                                                                                                  |
| `test-rust`      | macOS 26, Windows, and Ubuntu 24.04, each on its own, when needed | `pnpm build:web`, then `pnpm lint:rust` and `pnpm test:rust`. On Ubuntu it also runs `pnpm gen:types` and fails when `src/ipc/bindings/` changes, so a binding you did not regenerate and commit fails the run                     |
| `ci-passed`      | Ubuntu                                                            | Passes when every job above passed or was skipped. On a pull request other than the release PR, a macOS leg that was cancelled also passes. The ruleset requires this one check, because the `test-rust` legs vary by pull request |

- **`test-rust` runs only where it can catch something.** Each change gets the Rust checks once before it ships, so CI spends no runners checking the same code twice:
  - A pull request that changes a file that can affect these checks runs every leg. Those files are `src-tauri/`, `.cargo/`, `src/ipc/bindings/`, `ci.yml`, `pnpm-lock.yaml` (the web build's tools ship a separate binary per system), and the ones that Rust tests load: `src/test/ui-rules-fixture.json`, `src/test/auto-done-rules-fixture.json`, `src/test/thread-search-fixture.json`, and `docs/diagnostic-log.md`. A Rust test that starts reading another file outside `src-tauri/` needs it added to `paths` in `ci.yml`.
  - Any other pull request skips `test-rust`.
  - The release PR reruns after every merge and covers everything merged since the last release.
  - Both skip a leg that already passed on the same code. Each pass is recorded as a workflow artifact named after the system and a hash of those files. Two pull requests that each passed alone make new code once both are merged, so the release PR runs every leg on the combination. A record expires after 30 days, which only costs another run.
  - GitHub's macOS runners are often unavailable, and GitHub cancels a job that waits too long for one. A cancelled macOS leg doesn't block an ordinary pull request, but a failed one does. On the release PR a cancelled leg blocks the merge, so rerun the failed jobs until one gets a runner.
  - The release commit runs every leg before the release builds.
- **`test-rust` waits for `lint-workflows` and `test-webview`.** The multi-OS matrix is the costly part, so it does not start when a cheap check has already failed. A new push cancels the run in progress.
- **Only `main` saves the Rust build cache.** That means the release commit's run, and every pull request reads its cache. A copy per pull request is about 1 GB per system, and a few of them fill the repository's 10 GB cache allowance, so GitHub evicts `main`'s copy. The cache holds only dependencies, and Cargo rebuilds any whose version changed. A pull request that bumps a crate therefore recompiles that crate on each push.
- **Only `main` saves the npm package cache too.** A pull request starts from `main`'s newest copy, and pnpm downloads the packages that changed since the last release. The lockfile still decides every version, so an old copy costs time, never correctness. GitHub deletes a cache unused for 7 days, and runs then download every package until a release saves a new copy.
- **CI builds keep only line tables for debug info** (`CARGO_PROFILE_DEV_DEBUG`). Panics still name the file and line, and the cache is much smaller than with full debug info.
- **`pnpm build:web` comes first** because `tauri::generate_context!` embeds `dist/` at compile time, and a fresh checkout has none.
- **CI runs on each system's minimum.** A Linux binary needs at least the glibc of the system it was built on, so building on Ubuntu 24.04 sets the glibc 2.39 minimum. `macos-26` is named, not `macos-latest`, so CI stays on the minimum when GitHub moves `macos-latest` to a newer version. GitHub offers no Windows 11 runner. Its Windows Server runners run the same WebView2.
- **Each OS compiles different code:** `objc2` on macOS, and a different credential store on each OS through `keyring`. A Rust change that passes locally on macOS can still fail on the other two.
- **No Rust test opens the system credential store.** Runners have no unlocked Keychain or running Secret Service, so tests use `FileStore` in a temporary folder.

Releases are covered in `docs/releasing.md`.

### API change watch

A monthly workflow watches GitHub's REST and GraphQL descriptions for changes that touch the app. `pnpm check:api` runs the same check locally. How it works and how to handle its pull request: `docs/api-notes.md`, "API change watch".

### Actions and the lockfile

After changing a `uses:` line or adding a workflow, run `gh actions-lock` (install it with `gh extension install github/gh-actions-lock`) and commit the workflow and `.github/workflows/actions.lock` together.

### Dependency updates

- **Tauri moves in one pull request.** The Tauri build refuses a Tauri crate and its JS package on different minor releases: `tauri` with `@tauri-apps/api`, and each `tauri-plugin-<name>` with `@tauri-apps/plugin-<name>`. Patch releases may differ (tauri-cli source, checked 2026-12-18).
  - Dependabot's `tauri` group in `.github/dependabot.yml` spans npm and cargo, so one pull request bumps both sides. The regular npm and cargo entries ignore the Tauri packages, so neither side moves alone. An `ignore` on a regular entry does not apply to the group's entry for the same folder (seen in public repositories using this setup, checked 2026-12-18).
  - The `tauri` crate is pinned exactly (`=2.x.y` in `src-tauri/Cargo.toml`), because its `unstable` window APIs have no semver promise. Dependabot raises the pin (dependabot-core source, checked 2026-12-18).
  - `pnpm check:tauri-versions` runs in CI on every pull request and fails when a pair is on different minor releases. No pull request runs the Tauri build, so without it a mismatch would show up only in the release build.
  - Plugins depend on their own range of `@tauri-apps/api`. The override in `pnpm-workspace.yaml` points them at the version in `package.json`, so one copy ships.
- **A Dependabot pull request can fail `pnpm install`.** `minimumReleaseAge` in `pnpm-workspace.yaml` also applies to transitive packages, which Dependabot's cooldown does not check. Re-run CI once the flagged version is 7 days old. For an urgent security fix, add that exact version (`<package>@<version>`) under `minimumReleaseAgeExclude` in the pull request.
- **npm packages get no Dependabot security alerts.** pnpm 12 writes `pnpm-lock.yaml` as two YAML documents, which GitHub's dependency graph does not read (checked 2026-12-09). Run `pnpm audit` instead.

## Local data

The app keeps its data in a folder named after the `identifier` in `src-tauri/tauri.conf.json`, inside the system's per-user data folder:

| System  | Data folder                                                      | Saved sign-in of a real account                                       |
| ------- | ---------------------------------------------------------------- | --------------------------------------------------------------------- |
| macOS   | `~/Library/Application Support/com.forbetterorworse.gitthreads/` | Keychain                                                              |
| Linux   | `~/.local/share/com.forbetterorworse.gitthreads/`                | Secret Service (GNOME Keyring, KWallet, or KeePassXC must be running) |
| Windows | `%APPDATA%\com.forbetterorworse.gitthreads\`                     | Windows Credential Manager                                            |

Mock mode keeps its sign-ins in files in the data folder, so it needs no credential store on any system. On macOS, Finder search does not look inside `~/Library`. To open the folder, press Cmd+Shift+G in Finder and paste the path.

| File                                                     | What it holds                                                                                                                                          |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `accounts/<id>/gitthreads.sqlite3` (plus `-shm`, `-wal`) | The inbox of the real GitHub account with user id `<id>`. Each account that has signed in has its own folder                                           |
| `accounts-mock/<id>/gitthreads.sqlite3` (and side files) | The same per account in mock mode, a debug build with `GITTHREADS_MOCK=1`. `pnpm dev:mock` sets it                                                     |
| `active-account`                                         | The user id of the signed-in real account. Missing while signed out                                                                                    |
| `active-account-mock`                                    | The user id of the signed-in account in mock mode                                                                                                      |
| `mock-token-<id>`                                        | The mock-mode sign-in of the account with GitHub user id `<id>`. A real sign-in lives in the system credential store, as the item `github-token-<id>`. |
| `update-waiting.json`                                    | When a ready new version first waited, and the version that was running then. Not tied to any account. A debug build uses `update-waiting-debug.json`  |
| `.window-state.json`                                     | The window's size and position                                                                                                                         |
| `.window-state-mock.json`                                | The same in mock mode                                                                                                                                  |
| `webview/<uuid>/`                                        | Linux and Windows only: one webview data folder per account and one for the sign-in screen, real and mock alike (see below)                            |

On Windows, the `webview` folder is in local app data instead, `%LOCALAPPDATA%\com.forbetterorworse.gitthreads\webview\`, where WebView2 keeps browser data by default. On Linux both folders are the same.

Each account's database holds only that account's rows. Sign-out closes the database and deletes the `active-account` file but keeps the account's folder, so signing back in as that account finds its bookmarks, reminders, unread marks, and alert settings again. Signing in as another account opens that account's own folder.

### Reset the mock database

Do this when a change makes cached data stale, such as a new field in a cached conversation, or when an unreleased migration was edited. A database that already ran the migration never runs it again. Quit the app first, then run:

```bash
pnpm mock:reset-db
```

It moves the mock accounts folder and the mock pointer file from the data folder (see "Local data") to the system trash, so they can be restored. Before moving anything, it checks that each path is mock data (directly in the data folder, with a name ending in `-mock`) and stops if one is not, so it cannot remove a real account's data. It also refuses to run while a debug copy of the app is open. An installed GitThreads can stay open.

Start `pnpm dev:mock` again. With no pointer file, the app opens at the sign-in screen. Sign in with `ghp_mainuser`, `ghp_otheruser`, or `ghp_emptyuser` to create that account's folder and sync its mock inbox. The reset deletes every mock account's data. The real accounts' data stays.

The reset leaves each account's webview data store, which holds the theme, keyboard shortcuts toggle, panel widths, expanded sidebar rows, and cached avatars. An account keeps its settings after it signs in again. On macOS, the stores of `pnpm dev` and `pnpm dev:mock` live in `~/Library/WebKit/GitThreads/WebsiteDataStore/<uuid>/`, one folder per account and one for the sign-in screen (`docs/platform-notes.md`, "Webview data stores"). To reset them too, quit the app and move that `WebsiteDataStore` folder to the trash. It holds the stores of real and mock accounts alike. On Linux and Windows, each store is a folder in `webview/` (see "Local data"). Quit the app and move that folder to the trash instead. It holds the stores of real and mock accounts too.

To erase one mock account while the app runs, sign in as it and choose **Erase account data** in the Danger zone of Settings, Data, then type its username to confirm. It:

- Deletes that account's `mock-token-<id>` file.
- Deletes its `accounts-mock/<id>/` folder.
- Deletes its webview data store.
- Clears `active-account-mock`.

Other accounts' folders and stores stay. It works on a database whose rows the app can no longer read, such as one whose schema no longer matches the code. It leaves `.window-state.json`, which the window-state plugin writes again when the app quits. When the app quits before the store is removed, the folder keeps an `erase-pending` file, and the next launch finishes the erase.

### Regenerate the schema snapshot

`src-tauri/src/db/schema_snapshot.sql` holds the `sqlite_master` SQL of a fresh database. The test `should_match_the_schema_snapshot` fails when the schema and the snapshot differ. After a schema change, regenerate the file from the repository root and commit it:

```bash
GITTHREADS_UPDATE_SNAPSHOT=1 cargo test --manifest-path src-tauri/Cargo.toml should_match_the_schema_snapshot
```

### Regenerate the UI rules fixture

Two rules about threads run in both languages, because the window applies them to the threads it shows (which can lag the database while changes are held) and Rust applies them to the database: which list holds a thread (`homeOf` and `alerts::home_of`), and the unread item count (`buildNavTree` and the app icon badge's `unread_item_count`). The Rust test `should_match_the_ui_rules_fixture` writes a set of threads with Rust's answers to `src/test/ui-rules-fixture.json`, and the UI tests of `homeOf` and `buildNavTree` check their answers against it. The Rust test fails when the file is out of date, for example after a field is added to `Thread`. Regenerate it from the repository root, run `pnpm test`, and fix whichever side disagrees:

```bash
GITTHREADS_UPDATE_UI_RULES_FIXTURE=1 cargo test --manifest-path src-tauri/Cargo.toml should_match_the_ui_rules_fixture
```

### The Auto-done rules fixture

`src/test/auto-done-rules-fixture.json` lists complete and incomplete Auto-done rules, because the rule form and the Rust core both decide which rules can be saved. Edit it by hand when the requirements change. The Rust test `should_agree_with_the_form_on_which_auto_done_rules_are_complete` and the tests in `src/components/settings/auto-done-draft.test.ts` read it.

### The thread search fixture

`src/test/thread-search-fixture.json` lists titles, numbers, and queries with whether they match, because list search runs in the webview and the command palette's search runs in Rust. Edit it by hand when the rule changes. The tests in `src/inbox/select-items.test.ts` and `src-tauri/src/db/thread_search.rs` read it.

### Diagnostic log

The log is `gitthreads-mock.log` in mock mode, in the app's log folder (`docs/diagnostic-log.md`, "Where it is and how it leaves"). Settings, About, View diagnostic log shows the same text.

To check that a crash line is written, add a temporary `panic!()` where a command runs, and do not commit it. Run `CARGO_PROFILE_DEV_PANIC=abort pnpm debug:mock-app` on macOS. A release build aborts on a panic, and the abort setting gives the debug build the same behavior, so the line must be flushed before the process ends. The log then ends with `crash at=src/...`, and the next launch writes `app.previous_session`.

To read a webview error, take its frames, such as `index-Bx3k9.js:1:48213`, and look them up in the source maps of the release the reporter ran, for the reporter's system (`docs/releasing.md`, "Source maps").

## Mock mode

The mock server fakes the GitHub REST and GraphQL endpoints the app calls, from a seeded inbox. It runs on `@msw/serve` (MSW handlers served over `node:http`) and listens on `127.0.0.1` only.

The mock server has three accounts, each with its own user id, avatar, and inbox. The login matches the account name.

- `mainuser` and `otheruser` each get a generated inbox, so switching between them shows different threads. Use them to check that one account's actions and data removal leave the other alone. `mainuser` also holds the mock cases (see "Mock cases").
  - Many of the issues, pull requests, and discussions have random labels, and some have more than the conversation header fits. The labels are the same on every start with the same `MOCK_SEED`.
  - Most generated pull requests have a review that approves, comments, or requests changes (`REVIEWED_PULL_REQUEST_SHARE` in `mock-server/src/data/generate-inbox.ts`). The mock cases don't count toward that share.
  - After a change to the generated conversations, such as their labels or reviews, reset the mock database (see "Reset the mock database"). New content alone doesn't refresh a conversation the app has already saved.
- `emptyuser` starts with no notifications, like an account that just signed up. Use it to see the empty states. Ticks that name no account skip it, so it stays empty until a tick names it, and a reset empties it again.

The accounts share the organization and team names (`mock-org/frontend` and others), and nothing else. Mutations, ticks, and tokens act on one account.

A mock-mode app runs next to an installed GitThreads, so the two can be compared side by side. Every other launch of the app, a debug build without `GITTHREADS_MOCK=1` included, shows the window that is already open instead of starting a second copy, because they share one data folder.

In mock mode, both sign-in methods work with no real account. The token step accepts the mock tokens listed under "Mock tokens". "Sign in with GitHub" waits on the code screen until you approve it with `pnpm mock:tick device-flow approve <account>` (see "Device sign-in (OAuth)"), so you choose the account at that moment.

| Script                            | Purpose                                                                                                                                                                                                                                                                                                 |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm mock-server`                | Start the mock server on `http://127.0.0.1:4010`, plus the control listener on `http://127.0.0.1:4011`                                                                                                                                                                                                  |
| `pnpm dev:mock`                   | One terminal: the mock server, the Tauri app pointed at it, and single-key controls (see below)                                                                                                                                                                                                         |
| `pnpm dev:mock-app`               | Start only the app pointed at the mock server (`GITTHREADS_MOCK=1` and the URLs), for running the server in another terminal                                                                                                                                                                            |
| `pnpm debug:mock`                 | macOS only. One terminal: the mock server, a freshly built debug `.app` pointed at it, and single-key controls (see "Debug build against the mock server")                                                                                                                                              |
| `pnpm debug:mock-app`             | macOS only. Build the debug `.app` and start it pointed at the mock server, for running the server in another terminal                                                                                                                                                                                  |
| `pnpm mock:tick [kind] [account]` | Post a tick (default `new`) to one account, or to `mainuser` and `otheruser` when none is named. Also `scenario <name>`, `device-flow <outcome> [account]`, `oauth-lifetime <seconds>`, `oauth-expire`, `github-status <state>`, `offline`, `online`, and `reset`. It calls the control port every time |
| `pnpm mock:reset-db`              | Move every mock account's data to the trash (see "Reset the mock database")                                                                                                                                                                                                                             |

### Single-key controls

`pnpm dev:mock` and `pnpm debug:mock` print a key list once the server is listening and again when the build finishes and the app starts, so the build log does not bury it. Press a key in that terminal. The tick keys act on `mainuser` and `otheruser`. To tick one, use `pnpm mock:tick <kind> <account>`. Each press logs its effect, such as `[mock] offline on` or `[mock] tick: mention`. An unknown key prints the list again. Ctrl+C stops the server and the app and restores the terminal.

| Key      | Effect                                            |
| -------- | ------------------------------------------------- |
| `n`      | Tick `new`                                        |
| `p`      | Tick `new-pr`                                     |
| `m`      | Tick `mention`                                    |
| `t`      | Tick `team-mention`                               |
| `a`      | Tick `approval`                                   |
| `o`      | Toggle offline (the API port refuses connections) |
| `r`      | Scenario `rate-limited`                           |
| `x`      | Scenario `auth-revoked`                           |
| `0`      | Scenario `none`                                   |
| `?`      | Print the key list                                |
| `Ctrl+C` | Quit                                              |

When stdin is not a terminal, the launcher skips the key controls. Use `pnpm mock:tick` then.

### Debug build against the mock server

This section is macOS only: the scripts build and start a `.app` bundle. On macOS, desktop alerts work only in a `pnpm build:debug` app (`docs/platform-notes.md`, "Desktop alerts"). `pnpm debug:mock` runs that check from one terminal: it starts the mock server, builds the debug `.app` so the check never runs an old build, and starts the app's executable with the mock variables. The single-key controls post ticks, and the app picks each one up on its next check, within 60 seconds. Quitting the app or pressing Ctrl+C stops both. Quit `pnpm dev:mock` first, because both use port 4010 and the mock accounts' data.

Opening the `.app` from Finder, or a click on a desktop alert after the app has quit, starts it without the mock variables, so it opens the real accounts' data (`accounts/` and `active-account`) instead of the mock data.

### Offline

`pnpm mock:tick offline` (or `o`) closes the API listener, so the app's requests get a refused connection. The command blocks only the mock server, so the app shows the "Can't reach GitHub" banner. With the computer's network also off, the banner says "You're offline". `pnpm mock:tick online` (or `o` again) listens on the same port again. A `5xx` scenario does not count as offline. The control listener stays up while the API is offline.

### Environment variables

| Variable              | Default | Meaning                                                                             |
| --------------------- | ------- | ----------------------------------------------------------------------------------- |
| `MOCK_PORT`           | `4010`  | Port for the API server, which the app calls                                        |
| `MOCK_CONTROL_PORT`   | `4011`  | Port for the control listener (`/__mock/*`), which `mock:tick` and `dev:mock` call  |
| `MOCK_SEED`           | `1`     | Seed for the generated inboxes (`mainuser` uses it, `otheruser` uses it plus 1000)  |
| `MOCK_THREADS`        | `200`   | Number of generated threads                                                         |
| `MOCK_UPDATE_DIR`     | unset   | Folder of signed packages for the update route (below). Needs `MOCK_UPDATE_VERSION` |
| `MOCK_UPDATE_VERSION` | unset   | The version `latest.json` announces. Needs `MOCK_UPDATE_DIR`                        |

Invalid values fall back to the default.

### News feeds

The mock server answers `GET /changelog/feed/?paged=n` and `GET /blog/feed/?paged=n` with GitHub's changelog and blog feed formats, each from its own fixture. Each pages 10 at a time and answers 404 past the end. Images and videos load from the live `https://blog.github.com`, so media needs a network connection.

Every post is a real one from GitHub's feeds, because a made-up post would show false news about GitHub. A new account loads only the first page of each feed, so keep the cases worth seeing among each fixture's ten newest posts. To add a post, copy its title, link, guid, date, and categories from the live feed into `mock-server/src/data/news-posts.ts` or `blog-posts.ts`. Copy only the opening paragraph and any passage needed to check how something renders, such as a table or a video. The text belongs to GitHub, and this repo is public.

The fixtures keep each post's real date. The mock server moves all of a feed's dates forward by the same number of days, so the newest post always looks recent. A date inside a post's text or link stays as GitHub published it.

In mock mode the app reads both feeds, with no override needed. `GITTHREADS_CHANGELOG_URL` and `GITTHREADS_BLOG_URL` point one at another feed, such as a captured copy of the live one. The variables work only in a debug build with `GITTHREADS_MOCK=1`, and only for a loopback URL. Any other value falls back to the mock server's feed, and a release build never reads them. The news requests carry no token and are not part of the mock scenarios, so `rate-limited` and `server-error` leave it alone. `pnpm mock:tick offline` closes the listener, so the checks fail and the screen's empty state shows when the next check runs.

### GitHub status

The mock server answers `GET /github-status/summary.json` in the format of githubstatus.com's `summary.json`, with GitHub's component ids and names (observed 2026-12-17), so the services that affect the app match. Incident times are relative to the request, so incidents look current. Set the state with `pnpm mock:tick github-status <state>` or `POST /__mock/github-status {"state": "<state>"}`. A restart or `pnpm mock:tick reset` sets it back to `normal`.

`githubStatusStates` in `mock-server/src/mock-state.ts` lists the states. Three show what a name alone does not say:

- `incident-unlisted`: every service works, but an open incident names no service, so there is an incident and no outage banner.
- `two-incidents`: one incident names a service the app needs, and the other names none.
- `down`: the status page itself fails with a `503`.

A new state shows at the next scheduled check, which waits while the window is hidden. Opening the status page checks at once, unless the last check was less than a minute ago. The summary is not part of the mock scenarios, so combine a scenario with a state to see a failing sync explained: `pnpm mock:tick scenario server-error` plus `pnpm mock:tick github-status incident-unlisted` shows the failing banner naming an incident, and with `partial-pulls` one outage banner gives the next try. `pnpm mock:tick offline` closes the listener, so status checks fail too.

`GITTHREADS_STATUS_URL` points the app at another summary, such as a captured copy of the live one. Like the feed overrides, it works only in a debug build with `GITTHREADS_MOCK=1`, and only for a loopback URL.

### New versions

Debug builds never look for a new version, so `pnpm dev` and `pnpm dev:mock` never replace the dev binary. The one exception is mock mode with `GITTHREADS_UPDATE_URL` set to a loopback URL. The app then checks that URL instead of the release endpoint. `pnpm debug:mock-app` sets it to `http://127.0.0.1:4010/updates/latest.json`; `pnpm dev:mock-app` does not. Release builds ignore the variable.

The mock server answers two routes on the API listener:

| Route                      | Answer                                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /updates/latest.json` | `204` (no update) unless `MOCK_UPDATE_DIR` and `MOCK_UPDATE_VERSION` are both set. Then a manifest built from the folder on each request: one entry per package that has a `<package>.sig` file, keyed by the server's own system and architecture (`darwin`, `windows`, or `linux`, then `aarch64` or `x86_64`). `*.app.tar.gz`, `*-setup.exe`, and `*.AppImage` go under `<os>-<arch>`, and `*.deb` under `<os>-<arch>-deb`. |
| `GET /updates/<name>`      | The package, only when `<name>` is a package file listed in the folder. `404` otherwise.                                                                                                                                                                                                                                                                                                                                       |

The app installs only a package signed with the private key that matches `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`. A maintainer who holds the project's updater key signs the test package with it and builds the app under test as it is. A contributor without that key generates a throwaway pair (`pnpm tauri signer generate`) and passes its public key with `--config '{"plugins":{"updater":{"pubkey":"<public key>"}}}'` to both builds. Put the packages and their `.sig` files in one folder, start the server with both variables, and run `pnpm debug:mock-app`. With no folder set, the app logs nothing about new versions.

#### Check a new version end to end

Run this on macOS. The maintainer runs `prepare` because only the maintainer holds the updater private key. The script asks for the key's path (default `~/.tauri/gitthreads.key`) and gives it to that one build only. The Tauri CLI asks for the key's password, so it never lands in shell history. Never put the key in a shell profile, a file in the repo, or an agent session.

Each step is `pnpm check:new-version <step>`, and it prints what to look for. Run `serve` in one terminal and `app` in another.

1. `prepare`: builds the signed next patch version (`0.1.1` when `src-tauri/Cargo.toml` says `0.1.0`) and copies its package and `.sig` file to `$TMPDIR/gitthreads-update`.
2. `serve` in one terminal: starts the mock server with that package.
3. `app` in another: rebuilds the debug app at the current version (`0.1.0`) and starts it pointed at the mock server. Sign in with `ghp_mainuser` if the sign-in screen shows.
4. Within a few seconds the account menu button shows a green dot. The menu has a green **Restart to update GitThreads** item at the bottom.
   To see yellow or orange, quit the app and open `update-waiting-debug.json` in the app data folder (see "Local data"). Move `since` back 8 days for yellow ("GitThreads update recommended") or 15 days for orange ("GitThreads update strongly recommended"), keep `fromVersion` equal to the running version, and run `app` again. Another debug copy shares this file, so launching a debug copy of another version deletes it. An installed release copy keeps its own `update-waiting.json`.
5. Open the account menu and click **Restart to update GitThreads**. The menu item shows its spinner while the update installs, then the app closes and a new window opens. macOS relaunches the app through `open`, which drops the mock variables, so the new copy opens the real accounts' data: expect the sign-in screen, or the real inbox and a Keychain prompt if a real account is signed in (Deny is fine). If a real account is signed in, it shows no dot. If no window opens after the restart, the relaunch failed.
6. Quit the new copy, then run `version`. It prints `0.1.1`.
7. Run `app` again (back to `0.1.0`). When the dot shows, quit with Cmd+Q. `version` prints `0.1.1`.
8. Refusals. Stop the server and run `serve 0.1.2` (the signature says `0.1.1`), then `app`. No dot shows, and the app's terminal logs `gitthreads: could not download GitThreads 0.1.2: ...`. Then stop the server, run `tamper` (it corrupts the prepared package), and run `serve` and `app` again: no dot, and the same kind of log line. `prepare` restores the package.
9. Offline: with the server running, run `pnpm mock:tick offline`, then `app`. The app logs `gitthreads: could not check for a new version: ...` and shows no dot. Run `pnpm mock:tick online` afterwards.
10. `clean`: deletes the update folder and rebuilds the debug bundle, so it is back at the current version.

#### Show the out-of-date screen in mock mode

The out-of-date screen shows when the active account's database has a `PRAGMA user_version` above `db::SCHEMA_VERSION`. With the app quit and a mock account signed in at least once, `pnpm check:new-version outdate` sets the active mock account's database to one above `SCHEMA_VERSION`, and `pnpm check:new-version restore` sets it back. Then `pnpm check:new-version app` (or `pnpm debug:mock-app`) opens the screen. Both steps refuse to run while the app runs. Run `restore` before signing in again: an out-of-date database never opens.

#### Check the update from the out-of-date screen

Run this on macOS, after a mock account has signed in once (`pnpm debug:mock`, `ghp_mainuser`) and the app is quit. `prepare` is the same maintainer-only step as above. Each step prints what to look for.

1. `prepare`, unless `$TMPDIR/gitthreads-update` already holds a `0.1.1` package. Then `outdate`.
2. `serve` in one terminal and `app` in another. The sign-in frame shows "This version of GitThreads is out of date." Within a few seconds the button reads **Restart to update**, with "GitThreads 0.1.1 is ready." above it and no release page link.
3. Click **Restart to update**. The app reopens as `0.1.1` (the relaunch drops the mock variables, as above). Quit it, then run `version`: it prints `0.1.1`.
4. Stop the server and run `serve none`, then `app`. It starts at `0.1.0` and shows **Update GitThreads**. Click it: the warning "No newer version is available yet. Go to the release page to check." shows above the button, and the button stays focused.
5. Offline: run `pnpm mock:tick offline` and click **Update GitThreads**. The warning "You're offline. Connect to the internet to download the new version." shows. Run `pnpm mock:tick online` afterwards.
6. With nothing ready, click **Go to the release page**: the browser opens the latest release.
7. Quit the app. Run `restore`, then `clean`.

### Scenarios

Set one with `pnpm mock:tick scenario <name>` or `POST /__mock/scenario {"name": "<name>"}`. `none` clears it.

| Scenario         | REST                                                               | GraphQL                                                        |
| ---------------- | ------------------------------------------------------------------ | -------------------------------------------------------------- |
| `none`           | Normal responses                                                   | Normal responses                                               |
| `rate-limited`   | `403` with `retry-after: 120` and `x-ratelimit-remaining: 0`       | `200` with a `RATE_LIMITED` error and `rateLimit.remaining: 0` |
| `server-error`   | `500`                                                              | `500`                                                          |
| `empty`          | `GET /notifications` returns an empty list                         | Normal responses                                               |
| `slow`           | 3 second delay on every call                                       | 3 second delay on every call                                   |
| `auth-revoked`   | `401` Bad credentials                                              | `401` Bad credentials                                          |
| `action-failure` | Thread writes (`PATCH`, `DELETE`, `PUT subscription`) return `422` | Normal responses                                               |
| `forbidden-repo` | Normal responses                                                   | `FORBIDDEN` error for operations on the first private repo     |
| `ci-runs-error`  | `GET /repos/:owner/:repo/actions/runs` returns `500`               | Normal responses                                               |

### Mock cases

`mainuser`'s inbox also holds a public repository, `mock-org/mock-cases`, for checking cases that the generated threads don't show reliably. Most threads in it fail one request in one way, to show each error the app can have for one thread. The rest load without trouble and show certain content, such as many labels or code blocks. Each title names its case, such as "PR checks: access denied". Open the thread to see the case. There is nothing to switch on, and a restart or `pnpm mock:tick reset` keeps the threads.

- **One thread, not every request.** When a case fails a request, only the thread's own request fails. The inbox sync and the activity check succeed for these threads, so the app shows no sync banner. The sync's own CI run lookup also gets the CI run case's `404`, which it treats as a thread with no stored run match, so opening the thread sends the runs request and shows the case. The `server-error`, `rate-limited`, and `auth-revoked` scenarios fail every request instead, the sync included, and win over a mock case while set.
- **Out of the way.** The threads are read and older than every generated thread, so they sit at the bottom of the inbox and add nothing to unread counts. Find them in the sidebar under `mock-org` > `mock-cases`, except the Delete branch cases and the two merged "Stack:" cases: `mainuser` opened those pull requests, so they are in Your PRs (status Merged or Closed). Ticks never add a thread to this repository. A "Refresh" case moves to the top of the inbox once it has been opened, and the mock keeps it read.
- **Refresh over a saved copy.** A "Refresh" case loads the first time it is opened, and the mock then gives it new activity (a later `updated_at`). Press sync, or wait for the next sync: the sync sees the change, the open pane asks again, and that request fails, so the pane shows its warning box at the top of the saved copy. Every request after that sync fails too. After a mock server restart or `pnpm mock:tick reset`, the next request loads again.
- **Delete branch.** The Delete branch cases are merged pull requests by `mainuser` whose head branch still exists, and one that was closed without merging. A failure never deletes the branch, so each case can be tried again.
- **A pull request that changes.** "Delete branch: new commits after merge" and "Delete branch: became the default branch" load unchanged at first. Later answers show a new commit on the branch, or the branch as the repository's default, so the app's check right before deleting refuses. Wait two seconds after the pull request loads before pressing Delete branch: answers in the first two seconds still show it unchanged, because a dev build sends its first request twice. The mock never deletes these branches. If the delete request reaches it, it refuses with its own message.
- **Org restriction.** The "org hasn't approved" cases answer with GitHub's OAuth App restriction message for `mock-org`. The app shows that case only with an OAuth sign-in, and reads it as access denied with a token. The "Delete branch: org hasn't approved" case follows the same rule: an OAuth sign-in gets a refusal naming `mock-org`, and a token gets GitHub's message. To see it, choose "Sign in with GitHub" and approve with `pnpm mock:tick device-flow approve mainuser`.

The titles start with the request the case is about, such as "Conversation:", "Refresh:", "PR checks:", "Delete branch:", or "Stack:". `mock-server/src/data/generate-inbox.ts` holds the full list. Some cases need a note:

- **CI run.** Its title is "Conversation: CI run not found workflow run failed for mock-case-ci branch", because the app asks for a CI run's details only when the title is in GitHub's format.
- **Unreadable row.** "Conversation: cross-reference from a private repository" fails nothing. It sets one timeline node to `null` with a `FORBIDDEN` error, so the thread loads without that row.
- **Labels.** "Conversation: more labels than the header fits" and "Conversation: discussion with labels" fail nothing. They show the header's labels, its "+N" button, and the panel with all of them.
- **Code blocks.** "Conversation: code blocks in several languages" fails nothing. It shows the syntax colors, a block with no language, and inline code.
- **Required checks.** "PR checks: required checks not started" fails nothing. Its base branch requires four checks and none has reported, so each shows as expected.
- **Stacks.** The "Stack:" cases fail nothing. Each shows a pull request in a stack, a chain of pull requests that build on each other: one open in the middle of an open stack, one open with auto-merge on, one merged with its branch already deleted, and one merged by `mainuser` whose branch can still be deleted. The base branch of both open ones requires a check that hasn't started. The other pull requests in a stack have no threads of their own.
- **A bulk run.** The "Delete branch: merged pull request" cases fail nothing, so a Delete merged branches run has work to do. For a run that stops partway, include a failing case such as "Delete branch: server error". `pnpm mock:tick reset` brings the branches back on the mock server, but the app keeps them as deleted, because its branch check asks only about branches it last saw. To run them again, also follow "Reset the mock database" and sign in again.

### Ticks

`POST /__mock/tick {"kind": "<kind>", "account": "<account>"}` changes one account's inbox so its next poll sees new activity. Leave `account` out to tick `mainuser` and `otheruser`, each with its own change. A `409` stops the run, so accounts earlier in the order keep their change. Every tick except `checks`, `draft`, `ci-passed`, `ci-merged`, and `own-merge` sets `unread: true`, gives the thread an `updated_at` later than every other thread, and changes the `ETag`. Those five change only a pull request, so the app learns of the change by asking about the pull request. As on GitHub, `DELETE` marks a thread done and read and keeps it in `all=true` listings, `is_done=true` lists only done threads, and `is_done=false` is ignored. A thread marked done leaves the done listing when a tick updates it.

| Kind                      | Effect                                                                                                                                                                                                                  |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `new`                     | Opens an issue in a watched repository (reason `subscribed`), with its post and random labels                                                                                                                           |
| `new-pr`                  | Opens a pull request in a watched repository (reason `subscribed`), with its description and random labels                                                                                                              |
| `mention`                 | Adds a comment mentioning the account's login to the oldest `mention` thread, or adds a thread                                                                                                                          |
| `team-mention`            | Adds a comment mentioning a team (`@mock-org/frontend` and others) to the oldest `team_mention` thread, or adds a thread                                                                                                |
| `comment-without-mention` | Adds a comment with no mention to a mention thread (`409` when none exists)                                                                                                                                             |
| `comment`                 | Adds a comment with no mention to the newest issue, pull request, or discussion, the top one after a `new` or `new-pr` tick                                                                                             |
| `approval`                | Adds a deployment review request (type `WorkflowRun`, reason `approval_requested`). By turns, its run waits for the user, was approved, or only had a wait timer, which leaves GitHub's title                           |
| `close-issue`             | Closes the newest open issue another person opened, skipping mention threads, with a `closed` event (`409` when none exists)                                                                                            |
| `label`                   | Adds a label to the newest issue or pull request. Housekeeping: a read thread stays read and keeps its place                                                                                                            |
| `push`                    | Pushes a commit by someone else to the newest pull request, so its head commit changes. The row shows "Pushed" (`409` when none exists)                                                                                 |
| `own-push`                | Pushes a commit by the ticked account to the newest pull request. The row stays quiet                                                                                                                                   |
| `team-review-request`     | Asks a team for a review of the newest pull request. Housekeeping: the badge and alerts stay unchanged (`409` when none exists)                                                                                         |
| `checks`                  | Moves the check status of the newest open pull request the account opened or can write to: passing, failing, running, no checks, then passing again. Changes nothing else, not even the `ETag` (`409` when none exists) |
| `draft`                   | Moves the newest open pull request the account opened or can write to between draft and ready for review. Like `checks`, it changes nothing else (`409` when none exists)                                               |
| `ci-failed`               | Adds a failed `E2E` run and its CI notification to the first CI pull request, and makes its checks fail if they don't already (`409` when it doesn't exist)                                                             |
| `ci-succeeded`            | Adds a succeeded `E2E` run and its CI notification to the first CI pull request. Its checks stay as they are (`409` when it doesn't exist)                                                                              |
| `ci-passed`               | Turns the first CI pull request's checks passing (`409` when it doesn't exist)                                                                                                                                          |
| `ci-merged`               | Merges the CI-only pull request and keeps its branch (`409` when it doesn't exist or is already merged)                                                                                                                 |
| `own-merge`               | The ticked account merges the first CI pull request and deletes its branch (`409` when it doesn't exist or is already merged)                                                                                           |

The CI ticks act on two pull requests that `mainuser` and `otheruser` each opened, both starting with failing checks and a failed run:

- **The first CI pull request** has its own notification and a CI notification. It is on the branch `feat/login-form` in `<account>/notes`. In `mainuser`'s default inbox it is #16.
- **The CI-only pull request** has a CI notification and none of its own. It is "feat: export the list as CSV", on the branch `feat/export-csv` in `<account>/side-project`.

Each of these accounts also has an unread failed run that belongs to no pull request, because the account started it by hand from the Actions tab. It is "Publish workflow run failed for main branch". Find it in the sidebar under `<account>` > `side-project`, not in Your PRs. No tick changes it.

`mention` mentions the ticked account's own login (such as `@mainuser`). The response is `{ "kind": "...", "threads": { "<account>": "<threadId>" } }`, with one entry per ticked account.

### Control routes

Control routes ignore scenarios and need no token. Scenarios, offline, `oauth-lifetime`, and `oauth-expire` describe the whole server, so they apply to every account.

`pnpm mock:tick` calls these routes. `mock-server/src/control.ts` defines them. A reset regenerates every inbox and clears done threads, the scenario, the device outcome, and the GitHub status.

### Device sign-in (OAuth)

The API listener serves `POST /login/device/code` and `POST /login/oauth/access_token`, the endpoints behind "Sign in with GitHub". Only the client id `mock-client-id` works. Any other gets `incorrect_client_credentials`, as on GitHub. The code is `MOCK-0000` and the poll interval is 1 second, so a mock sign-in does not drag.

Set the outcome of codes issued from then on with `pnpm mock:tick device-flow <outcome> [account]` or `POST /__mock/device-flow {"outcome": "<outcome>", "account": "<account>"}`. An outcome that signs an account in (`approve`, `pending-then-approve`, `slow-down`) needs the account (`mainuser`, `otheruser`, or `emptyuser`), and the command fails with `400` without one. The other outcomes take no account. A reset restores the default.

To sign in as an account in the app: click "Sign in with GitHub", and while the code screen waits, run `pnpm mock:tick device-flow approve otheruser` (or `mainuser`). The waiting code follows the new outcome, and the app signs in as that account. The issued token's scope is the union of the scopes requested for that account so far, so asking for `read:project` once keeps it on every later sign-in, as on GitHub. A conversation query with the project part fails with `INSUFFICIENT_SCOPES` for a token without `read:project`.

| Outcome                | Polling result                                                                                                                                                   |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pending-then-approve` | `authorization_pending` on the first poll, then approved                                                                                                         |
| `approve`              | Approved on the first poll                                                                                                                                       |
| `slow-down`            | `slow_down` with a 6 second interval on the first poll, then approved                                                                                            |
| `hold`                 | `authorization_pending` on every poll, so the code screen stays up. The default. A waiting code follows the next outcome you set, for example `approve mainuser` |
| `deny`                 | `access_denied`                                                                                                                                                  |
| `expire`               | `expired_token`                                                                                                                                                  |
| `disabled`             | The code request answers `device_flow_disabled`                                                                                                                  |
| `server-error`         | The code request answers `503`                                                                                                                                   |
| `other`                | The code request answers an error the app does not know                                                                                                          |

An approved poll returns a new pair `gho_<n>_<account>` / `ghr_<n>_<account>` for the account the outcome names, with scope `notifications,read:org,repo`, `expires_in` equal to the configured lifetime (default 28800), and `refresh_token_expires_in` 15897600. A code is spent once approved, denied, or expired.

### Token refresh (OAuth)

`POST /login/oauth/access_token` with `grant_type=refresh_token` issues a new pair for the same account and kills both old tokens. Reusing an old refresh token returns `{"error": "bad_refresh_token"}`. An issued access token past its lifetime gets `401` on REST and GraphQL. A `gho_*` token the mock never issued (such as `gho_mainuser`) is accepted with no expiry.

- `pnpm mock:tick oauth-lifetime <seconds>` sets the lifetime of tokens issued from then on. Under 300 seconds, every unit of work refreshes first.
- `pnpm mock:tick oauth-expire` expires every issued access token now, to exercise the `401` refresh path.
- A reset restores the default lifetime and keeps issued tokens, so a signed-in app stays signed in.

### Mock tokens

Send any of these as `Authorization: Bearer <token>`. Every token names its account in its last `_` segment (`mainuser`, `otheruser`, or `emptyuser`), and every request answers for that account: `/user`, notifications, threads, teams, and GraphQL. A token with a known prefix (`ghp_`, `github_pat_`, `gho_`) but no account segment (`ghp_nobody`, `ghp_mainuser_x`) gets `401`, like a token with any other prefix and like `ghp_invalid`. Tokens issued by the device flow follow the same rule (`gho_3_otheruser`).

| Token                        | Behavior                                                                                        |
| ---------------------------- | ----------------------------------------------------------------------------------------------- |
| `ghp_<account>`              | All scopes (`notifications, read:org, repo`) and an expiry 60 days out                          |
| `ghp_no_expiry_<account>`    | All scopes and no expiry header                                                                 |
| `ghp_missing_repo_<account>` | Scopes without `repo`, expiry 60 days out                                                       |
| `ghp_extra_scopes_<account>` | All scopes plus `user` and `workflow`, expiry 60 days out                                       |
| `ghp_read_project_<account>` | All scopes plus `read:project`, expiry 60 days out                                              |
| `ghp_project_<account>`      | All scopes plus `project` (which the app does not accept as `read:project`), expiry 60 days out |
| `ghp_expiring_<account>`     | All scopes and an expiry 3 days out                                                             |
| `github_pat_<account>`       | Fine-grained shape: no `x-oauth-scopes` header, expiry 60 days out                              |
| `gho_<account>`              | OAuth-shaped token the mock never issued: all scopes, never expires                             |
| `ghp_invalid`                | `401` on every endpoint (it names no account)                                                   |

Other `ghp_*` and `github_pat_*` values that end in an account behave like `ghp_<account>` and `github_pat_<account>`, and other `gho_*` values like `gho_<account>`. So the full set is, for example, `ghp_mainuser`, `ghp_otheruser`, `ghp_no_expiry_mainuser`, and `ghp_no_expiry_otheruser`.

To test Replace token, sign in with one token and replace it with another for the same account. Replace token refuses the saved token, so `ghp_mainuser` cannot replace itself. In mock mode the form names two tokens for the signed-in account under the field, such as `ghp_mainuser` and `ghp_2_mainuser`, to switch between. To see the refusal for another account, use `ghp_otheruser`.

### Agent access in mock mode

Mock mode for development reads the signed-in mock account's database: the `active-account-mock` pointer names the account, and the server opens `accounts-mock/<id>/gitthreads.sqlite3` in the app data directory. Sign in to the mock app first. It needs a debug binary (`pnpm dev:mock` or `cargo build --manifest-path src-tauri/Cargo.toml` builds `src-tauri/target/debug/GitThreads`) and `GITTHREADS_MOCK=1`; release builds ignore the variable:

```bash
claude mcp add --env GITTHREADS_MOCK=1 --transport stdio gitthreads-mock -- "$PWD/src-tauri/target/debug/GitThreads" --mcp
```

Run that from the repository root so `$PWD` expands to the absolute path. The tools and their result shapes are in `src-tauri/src/mcp/tools.rs`.

## Measuring

Measure request counts and local timings in mock mode, so a change can report numbers from before and after it.

- **Inbox size.** `MOCK_THREADS=<n> pnpm dev:mock` generates `<n>` threads per account instead of 200 (see "Environment variables").
- **Requests.** A debug build prints one line to stderr per GitHub request, from `read_response` in `src-tauri/src/github/mod.rs`: `gitthreads: request <method> <path> (<operation>) -> <status> remaining=<n> resource=<name>`. The operation appears for GraphQL only. The line never carries the token, other headers, or the body. Count requests by counting these lines.
- **Ticks.** Each sync tick prints `gitthreads: poll <time>` (`run` in `src-tauri/src/sync/poller.rs`), so requests can be grouped per tick.
- **StrictMode doubles one request.** `src/main.tsx` wraps the app in `StrictMode`, so a dev build mounts the conversation pane twice per open. The conversation requests share one fetch in Rust, but `PullRequestChecks` goes out twice. Halve that count, or measure in a `pnpm build:debug` app (see "Debug build against the mock server").
- **A failing request.** The `ci-runs-error` scenario fails every CI runs lookup, and the mock cases fail one thread's request (see "Scenarios" and "Mock cases").
- **Refetching an open thread.** Run `pnpm mock:tick new mainuser`, open the new top thread, then update it with `pnpm mock:tick comment mainuser`. The app sees the update within 60 seconds. `new` alone adds a different thread, so it never refetches the open one.
- **The database.** Open the mock account's `accounts-mock/<id>/gitthreads.sqlite3` (see "Local data") with `sqlite3 -readonly`, so the measurement never writes to the app's data. Use `EXPLAIN QUERY PLAN` to check that a query uses an index.

Timing code, such as `Instant::now()` around a lock or a query, stays a local patch. Revert it before staging.
