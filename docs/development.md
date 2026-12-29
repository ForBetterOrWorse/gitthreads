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

Install dependencies with `pnpm install`. This also sets up the Git hook that formats each commit.

## Scripts

Run them from the repository root. `package.json` lists every script. These need more than their name says:

| Script             | Purpose                                                                                                                                                                           |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev`         | Run the app in a Tauri window                                                                                                                                                     |
| `pnpm dev:web`     | Run the UI in a browser, with no Rust core                                                                                                                                        |
| `pnpm build`       | macOS only. Build the release `.app`. It builds no DMG, because the DMG bundler drives Finder and needs Automation access                                                         |
| `pnpm build:debug` | macOS only. Build a debug `.app`                                                                                                                                                  |
| `pnpm clean`       | Delete the Rust build output ([Build memory and disk space](#build-memory-and-disk-space))                                                                                        |
| `pnpm gen:types`   | Regenerate `src/ipc/bindings/*.ts` after a change to a Rust type that the UI receives. It leaves the file of a removed type behind, so delete that file by hand                   |
| `pnpm check:api`   | Report changes in GitHub's REST and GraphQL APIs that touch the app. A monthly workflow runs it too. `docs/api-notes.md`, "API change watch", says how to handle its pull request |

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

`scripts/checks.sh` runs all six on macOS or Linux, along with `pnpm db:migration` and `pnpm gen:types`. It prints one line per check and the errors of a failed one. A first build after `pnpm clean` can pass its time limit, so raise the limit with `CHECK_LIMIT`, in seconds.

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

## CI

`.github/workflows/ci.yml` runs on every pull request. The Release workflow also calls it on the release commit, and a pass there lets it build the release (`docs/releasing.md`). The comments in the workflow file explain each job, the caches, and how a pass is recorded. This section covers what a contributor or maintainer has to act on.

- **`test-rust` runs only where it can catch something.** It builds and tests the Rust core on macOS, Windows, and Ubuntu:
  - A pull request runs it only when it changes a file in `paths` in `ci.yml`. A Rust test that starts reading another file outside `src-tauri/` needs that file added to `paths`.
  - The release PR reruns after every merge and covers everything merged since the last release. Two pull requests that each passed alone make new code once both are merged, so the release PR tests the combination.
  - The release commit runs every system before the release builds.
- **A cancelled macOS job.** GitHub's macOS runners are often unavailable, and GitHub cancels a job that waits too long for one. A cancelled macOS job doesn't block an ordinary pull request, but a failed one does. On the release PR a cancelled job blocks the merge, so rerun the failed jobs until one gets a runner.
- **Uncommitted bindings fail the run.** The Ubuntu job runs `pnpm gen:types` and fails when `src/ipc/bindings/` changes.
- **CI runs on each system's minimum.** A Linux binary needs at least the glibc of the system it was built on, so building on Ubuntu 24.04 sets the glibc 2.39 minimum. `macos-26` is named, not `macos-latest`, so CI stays on the minimum when GitHub moves `macos-latest` to a newer version. GitHub offers no Windows 11 runner. Its Windows Server runners run the same WebView2.
- **Each OS compiles different code:** `objc2` on macOS, and a different credential store on each OS through `keyring`. A Rust change that passes locally on macOS can still fail on the other two.
- **No Rust test opens the system credential store.** Runners have no unlocked Keychain or running Secret Service, so tests use `FileStore` in a temporary folder.

### Actions and the lockfile

After changing a `uses:` line or adding a workflow, run `gh actions-lock` (install it with `gh extension install github/gh-actions-lock`) and commit the workflow and `.github/workflows/actions.lock` together.

### Dependency updates

- **Tauri moves in one pull request.** The Tauri build refuses a Tauri crate and its JS package on different minor releases, but accepts different patch releases (tauri-cli source, checked 2026-12-18). Dependabot's `tauri` group in `.github/dependabot.yml` bumps both sides together.
  - The regular npm and cargo entries ignore the Tauri packages, so neither side moves alone. An `ignore` on a regular entry does not apply to the group's entry for the same folder (seen in public repositories using this setup, checked 2026-12-18).
  - Dependabot raises the exact version pin of the `tauri` crate in `src-tauri/Cargo.toml` (dependabot-core source, checked 2026-12-18).
  - `pnpm check:tauri-versions` fails a pull request that puts a pair on different minor releases. No pull request runs the Tauri build, so without it a mismatch would show up only in the release build.
- **A Dependabot pull request can fail `pnpm install`.** `minimumReleaseAge` in `pnpm-workspace.yaml` also applies to transitive packages, which Dependabot's cooldown does not check. Re-run CI once the flagged version is old enough. For an urgent security fix, add that exact version (`<package>@<version>`) under `minimumReleaseAgeExclude` in the pull request.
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

It moves every mock account's data to the system trash, so it can be restored. It never touches a real account's data, and it refuses to run while a debug copy of the app is open. An installed GitThreads can stay open.

Start `pnpm dev:mock` again and sign in with a mock token (see "Mock tokens") to create that account's folder and sync its inbox.

The reset leaves each account's webview data store, which holds the theme, keyboard shortcuts toggle, panel widths, expanded sidebar rows, and cached avatars. To reset the stores too, quit the app and move their folder to the trash. It holds the stores of real and mock accounts alike:

- **macOS:** `~/Library/WebKit/GitThreads/WebsiteDataStore/`, for `pnpm dev` and `pnpm dev:mock` (`docs/platform-notes.md`, "Webview data stores").
- **Linux and Windows:** the `webview` folder (see "Local data").

To erase one mock account while the app runs, sign in as it and choose **Erase account data** in the Danger zone of Settings, Data. This also deletes the account's webview data store and its saved sign-in, and leaves the other accounts alone. It works on a database whose rows the app can no longer read, such as one whose schema no longer matches the code.

## Schema snapshot and test fixtures

- **Schema snapshot.** `src-tauri/src/db/schema_snapshot.sql` holds the `sqlite_master` SQL of a fresh database, and a test fails when the schema differs from it. After a schema change, regenerate it and commit it:

  ```bash
  GITTHREADS_UPDATE_SNAPSHOT=1 cargo test --manifest-path src-tauri/Cargo.toml should_match_the_schema_snapshot
  ```

- **UI rules fixture.** Two rules about threads run in both languages: which list holds a thread, and the unread item count. The window applies them to the threads it shows, which can lag the database while changes are held, and Rust applies them to the database. `src/test/ui-rules-fixture.json` holds Rust's answers for a set of threads, and the UI tests check theirs against it. When the Rust test says the file is out of date, for example after a field is added to `Thread`, regenerate it, run `pnpm test`, and fix whichever side disagrees:

  ```bash
  GITTHREADS_UPDATE_UI_RULES_FIXTURE=1 cargo test --manifest-path src-tauri/Cargo.toml should_match_the_ui_rules_fixture
  ```

- **Auto-done rules fixture.** `src/test/auto-done-rules-fixture.json` lists complete and incomplete Auto-done rules, because the rule form and the Rust core both decide which rules can be saved. Edit it by hand when the requirements change.
- **Thread search fixture.** `src/test/thread-search-fixture.json` lists titles, numbers, and queries with whether they match, because list search runs in the webview and the command palette's search runs in Rust. Edit it by hand when the rule changes.

## Diagnostic log

The log is `gitthreads-mock.log` in mock mode, in the app's log folder (`docs/diagnostic-log.md`, "Where it is and how it leaves"). Settings, About, View diagnostic log shows the same text.

To check that a crash line is written, add a temporary `panic!()` where a command runs, and do not commit it. Run `CARGO_PROFILE_DEV_PANIC=abort pnpm debug:mock-app` on macOS. A release build aborts on a panic, and the abort setting gives the debug build the same behavior, so the line must be flushed before the process ends. The log then ends with `crash at=src/...`, and the next launch writes `app.previous_session`.

To read a webview error, take its frames, such as `index-Bx3k9.js:1:48213`, and look them up in the source maps of the release the reporter ran, for the reporter's system (`docs/releasing.md`, "Source maps").

## Mock mode

The mock server fakes the GitHub REST and GraphQL endpoints the app calls, from a seeded inbox. It listens on `127.0.0.1` only.

It has three accounts, each with its own user id, avatar, and inbox. The login matches the account name.

- `mainuser` and `otheruser` each get a generated inbox, so switching between them shows different threads. Use them to check that one account's actions and data removal leave the other alone. `mainuser` also holds the mock cases (see "Mock cases").
- `emptyuser` starts with no notifications, like an account that just signed up. Use it to see the empty states. Ticks that name no account skip it.

The accounts share the organization and team names (`mock-org/frontend` and others), and nothing else. Mutations, ticks, and tokens act on one account. The generated content is the same on every start with the same `MOCK_SEED`. After a change to the code that generates conversations, reset the mock database (see "Reset the mock database"), because new content alone doesn't refresh a conversation the app has already saved.

A mock-mode app runs next to an installed GitThreads, so the two can be compared side by side. Every other launch of the app, a debug build without `GITTHREADS_MOCK=1` included, shows the window that is already open instead of starting a second copy, because they share one data folder.

Both sign-in methods work with no real account. The token step accepts the tokens under "Mock tokens". "Sign in with GitHub" waits on the code screen until you approve it (see "Device sign-in (OAuth)").

| Script                | Purpose                                                                                                                                                    |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev:mock`       | One terminal: the mock server, the Tauri app pointed at it, and single-key controls                                                                        |
| `pnpm debug:mock`     | macOS only. The same with a freshly built debug `.app` (see "Debug build against the mock server")                                                         |
| `pnpm mock-server`    | Start only the mock server                                                                                                                                 |
| `pnpm dev:mock-app`   | Start only the app pointed at the mock server                                                                                                              |
| `pnpm debug:mock-app` | macOS only. Build the debug `.app` and start only it, pointed at the mock server                                                                           |
| `pnpm mock:tick`      | Change what the running server answers: new activity, scenarios, sign-in outcomes, GitHub status, offline, and reset. An unknown argument prints the usage |
| `pnpm mock:reset-db`  | Move every mock account's data to the trash (see "Reset the mock database")                                                                                |

`pnpm dev:mock` and `pnpm debug:mock` print their single-key controls once the app starts. The tick keys act on `mainuser` and `otheruser`. To tick one, use `pnpm mock:tick <kind> <account>`. When stdin is not a terminal, the key controls are off, so use `pnpm mock:tick` then.

### Debug build against the mock server

This section is macOS only: the scripts build and start a `.app` bundle. On macOS, desktop alerts work only in a `pnpm build:debug` app (`docs/platform-notes.md`, "Desktop alerts"). `pnpm debug:mock` runs that check from one terminal: it starts the mock server, builds the debug `.app` so the check never runs an old build, and starts the app's executable with the mock variables. The single-key controls post ticks, and the app picks each one up on its next check, within 60 seconds. Quitting the app or pressing Ctrl+C stops both. Quit `pnpm dev:mock` first, because both use port 4010 and the mock accounts' data.

Opening the `.app` from Finder, or a click on a desktop alert after the app has quit, starts it without the mock variables, so it opens the real accounts' data (`accounts/` and `active-account`) instead of the mock data.

### Offline

`pnpm mock:tick offline` closes the API listener, so the app's requests get a refused connection, and `pnpm mock:tick online` opens it again. Only the mock server is blocked, so the app shows the "Can't reach GitHub" banner. To see "You're offline", turn the computer's network off too. A `5xx` scenario does not count as offline.

### Environment variables

| Variable              | Default | Meaning                                                                                                                  |
| --------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------ |
| `MOCK_PORT`           | `4010`  | Port for the API server, which the app calls                                                                             |
| `MOCK_CONTROL_PORT`   | `4011`  | Port for the control listener (`/__mock/*`), which `mock:tick` and `dev:mock` call. It stays up while the API is offline |
| `MOCK_SEED`           | `1`     | Seed for the generated inboxes (`mainuser` uses it, `otheruser` uses it plus 1000)                                       |
| `MOCK_THREADS`        | `200`   | Number of generated threads                                                                                              |
| `MOCK_UPDATE_DIR`     | unset   | Folder of signed packages for the update route (below). Needs `MOCK_UPDATE_VERSION`                                      |
| `MOCK_UPDATE_VERSION` | unset   | The version `latest.json` announces. Needs `MOCK_UPDATE_DIR`                                                             |

Invalid values fall back to the default.

### News feeds

The mock server serves GitHub's changelog and blog feeds, each from its own fixture. Images and videos load from the live `https://blog.github.com`, so media needs a network connection.

Every post is a real one from GitHub's feeds, because a made-up post would show false news about GitHub. A new account loads only the first page of each feed, so keep the cases worth seeing among each fixture's ten newest posts. To add a post, copy its title, link, guid, date, and categories from the live feed into `mock-server/src/data/news-posts.ts` or `blog-posts.ts`. Copy only the opening paragraph and any passage needed to check how something renders, such as a table or a video. The text belongs to GitHub, and this repo is public.

Keep each post's real date in the fixture. The mock server moves all of a feed's dates forward by the same number of days, so the newest post always looks recent. A date inside a post's text or link stays as GitHub published it.

`GITTHREADS_CHANGELOG_URL` and `GITTHREADS_BLOG_URL` point one feed at another copy, such as a captured copy of the live one. They work only in a debug build with `GITTHREADS_MOCK=1`, and only for a loopback URL. The mock scenarios leave the feeds alone, so use `pnpm mock:tick offline` to see a news check fail.

### GitHub status

The mock server answers with a copy of githubstatus.com's `summary.json`, with GitHub's component ids and names (observed 2026-12-17), so the services that affect the app match. Set the state with `pnpm mock:tick github-status <state>`. Three states show what a name alone does not say:

- `incident-unlisted`: every service works, but an open incident names no service, so there is an incident and no outage banner.
- `two-incidents`: one incident names a service the app needs, and the other names none.
- `down`: the status page itself fails with a `503`.

A new state shows at the next scheduled check, which waits while the window is hidden. Opening the status page checks at once, unless the last check was less than a minute ago.

The mock scenarios leave the summary alone, so combine a scenario with a state to see a failing sync explained. For example, `pnpm mock:tick scenario server-error` plus `pnpm mock:tick github-status incident-unlisted` shows the failing banner naming an incident. With `partial-pulls` instead, one outage banner gives the next try.

`GITTHREADS_STATUS_URL` points the app at another summary, under the same limits as the feed variables (see "News feeds").

### New versions

Debug builds never look for a new version, so `pnpm dev` and `pnpm dev:mock` never replace the dev binary. The one exception is mock mode with `GITTHREADS_UPDATE_URL` set to a loopback URL, which the app then checks instead of the release endpoint. `pnpm debug:mock-app` sets it to the mock server; `pnpm dev:mock-app` does not. Release builds ignore the variable.

The mock server offers a version only when `MOCK_UPDATE_DIR` and `MOCK_UPDATE_VERSION` are both set. The folder holds the packages, each with its `.sig` file.

The app installs only a package signed with the private key that matches `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`. A maintainer who holds the project's updater key signs the test package with it and builds the app under test as it is. A contributor without that key generates a throwaway pair (`pnpm tauri signer generate`) and passes its public key with `--config '{"plugins":{"updater":{"pubkey":"<public key>"}}}'` to both builds, then starts the server with both variables and runs `pnpm debug:mock-app`.

#### Check a new version end to end

Run this on macOS. The maintainer runs `prepare`, because only the maintainer holds the updater private key. The script asks for the key's path and gives it to that one build only. The Tauri CLI asks for the key's password, so it never lands in shell history. Never put the key in a shell profile, a file in the repo, or an agent session.

Each step is `pnpm check:new-version <step>`, and it prints what to look for. Below, "current" is the version in `src-tauri/Cargo.toml`, and "next" is the patch version after it.

1. `prepare`: builds the signed next version.
2. `serve` in one terminal: starts the mock server with that package.
3. `app` in another: rebuilds the debug app at the current version and starts it. Sign in with `ghp_mainuser` if the sign-in screen shows.
4. Within a few seconds the account menu button shows a green dot. The menu has a green **Restart to update GitThreads** item at the bottom.
   To see yellow or orange, quit the app and open `update-waiting-debug.json` in the app data folder (see "Local data"). Move `since` back 8 days for yellow ("GitThreads update recommended") or 15 days for orange ("GitThreads update strongly recommended"), keep `fromVersion` equal to the running version, and run `app` again. Another debug copy shares this file, so launching a debug copy of another version deletes it.
5. Click **Restart to update GitThreads**. The menu item shows its spinner while the update installs, then the app closes and a new window opens. macOS relaunches the app through `open`, which drops the mock variables, so the new copy opens the real accounts' data: expect the sign-in screen, or the real inbox and a Keychain prompt if a real account is signed in (Deny is fine). It shows no dot. If no window opens after the restart, the relaunch failed.
6. Quit the new copy, then run `version`. It prints the next version.
7. Run `app` again, which goes back to the current version. When the dot shows, quit with Cmd+Q. `version` prints the next version.
8. Refusals. Stop the server and run `serve` with a version one patch above the next one, which the signature does not match, then `app`. No dot shows, and the app's terminal logs `gitthreads: could not download GitThreads <version>: ...`. Then stop the server, run `tamper` (it corrupts the prepared package), and run `serve` and `app` again: no dot, and the same kind of log line. `prepare` restores the package.
9. Offline: with the server running, run `pnpm mock:tick offline`, then `app`. The app logs `gitthreads: could not check for a new version: ...` and shows no dot. Run `pnpm mock:tick online` afterwards.
10. `clean`: deletes the update folder and rebuilds the debug bundle, so it is back at the current version.

#### Check the out-of-date screen

The out-of-date screen shows when the active account's database has a schema version above the app's own (`db::SCHEMA_VERSION`). Run this on macOS, after a mock account has signed in once (`pnpm debug:mock`, `ghp_mainuser`) and the app is quit. To see only the screen, run `outdate`, then `app`, then `restore`.

1. `prepare`, unless a package from an earlier `prepare` is still there. It is the same maintainer-only step as in "Check a new version end to end". Then `outdate`.
2. `serve` in one terminal and `app` in another. The sign-in frame shows "This version of GitThreads is out of date." Within a few seconds the button reads **Restart to update**, with "GitThreads <next version> is ready." above it and no release page link.
3. Click **Restart to update**. The app reopens as the next version, without the mock variables. Quit it, then run `version`: it prints the next version.
4. Stop the server and run `serve none`, then `app`. It starts at the current version and shows **Update GitThreads**. Click it: the warning "No newer version is available yet. Go to the release page to check." shows above the button, and the button stays focused.
5. Offline: run `pnpm mock:tick offline` and click **Update GitThreads**. The warning "You're offline. Connect to the internet to download the new version." shows. Run `pnpm mock:tick online` afterwards.
6. With nothing ready, click **Go to the release page**: the browser opens the latest release.
7. Quit the app. Run `restore` before signing in again, because an out-of-date database never opens. Then run `clean`.

### Scenarios

Set one with `pnpm mock:tick scenario <name>`. `none` clears it. A scenario applies to every account.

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

`mainuser`'s inbox also holds a public repository, `mock-org/mock-cases`, for checking cases that the generated threads don't show reliably. Most threads in it fail one request in one way, to show each error the app can have for one thread. The rest load without trouble and show certain content, such as many labels or code blocks. Each title names its case, such as "PR checks: access denied". Open the thread to see the case. There is nothing to switch on. `mockCases` in `mock-server/src/data/generate-inbox.ts` lists them all.

- **One thread, not every request.** When a case fails a request, only the thread's own request fails, so the app shows no sync banner. The `server-error`, `rate-limited`, and `auth-revoked` scenarios fail every request instead, the sync included, and win over a mock case while set.
- **Where to find them.** The threads are read and older than every generated thread, so they sit at the bottom of the inbox. Find them in the sidebar under `mock-org` > `mock-cases`, except the Delete branch cases and the two merged "Stack:" cases: `mainuser` opened those pull requests, so they are in Your PRs (status Merged or Closed). Ticks never add a thread to this repository.

Some cases need a note:

- **Refresh.** A "Refresh" case loads the first time it is opened, and the mock then gives it new activity. Press sync, or wait for the next sync: the open pane asks again, that request fails, and the pane shows its warning box at the top of the saved copy. Every request after that sync fails too. After a mock server restart or `pnpm mock:tick reset`, the next request loads again.
- **Delete branch.** A failure never deletes the branch, so each case can be tried again. For "new commits after merge" and "became the default branch", wait two seconds after the pull request loads before pressing Delete branch: answers in the first two seconds still show it unchanged, because a dev build sends its first request twice.
- **A bulk run.** The "Delete branch: merged pull request" cases fail nothing, so a Delete merged branches run has work to do. For a run that stops partway, include a failing case such as "Delete branch: server error". `pnpm mock:tick reset` brings the branches back on the mock server, but the app keeps them as deleted, because its branch check asks only about branches it last saw. To run them again, also follow "Reset the mock database" and sign in again.
- **Org hasn't approved.** These cases answer with GitHub's OAuth App restriction message for `mock-org`. The app shows that case only with an OAuth sign-in, and reads it as access denied with a token. To see it, choose "Sign in with GitHub" and approve with `pnpm mock:tick device-flow approve mainuser`.
- **CI run.** Its title is "Conversation: CI run not found workflow run failed for mock-case-ci branch", because the app asks for a CI run's details only when the title is in GitHub's format.
- **Cross-reference from a private repository.** It fails nothing. One timeline node is `null` with a `FORBIDDEN` error, so the thread loads without that row.
- **Stacks.** The other pull requests in a stack have no threads of their own.

### Ticks

`pnpm mock:tick <kind> <account>` changes one account's inbox so its next poll sees new activity. Leave the account out to tick `mainuser` and `otheruser`, each with its own change. A `409` stops the run, so accounts earlier in the order keep their change. Every tick except `checks`, `draft`, `ci-passed`, `ci-merged`, and `own-merge` sets `unread: true`, gives the thread an `updated_at` later than every other thread, and changes the `ETag`. Those five change only a pull request, so the app learns of the change by asking about the pull request. As on GitHub, `DELETE` marks a thread done and read and keeps it in `all=true` listings, `is_done=true` lists only done threads, and `is_done=false` is ignored. A thread marked done leaves the done listing when a tick updates it.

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

`pnpm mock:tick reset` regenerates every inbox and clears done threads, the scenario, the device outcome, and the GitHub status.

### Device sign-in (OAuth)

To sign in as an account: click "Sign in with GitHub", and while the code screen waits, run `pnpm mock:tick device-flow approve otheruser` (or `mainuser`). The app signs in as that account.

`pnpm mock:tick device-flow <outcome> [account]` sets the outcome of codes issued from then on. An outcome that signs an account in (`approve`, `pending-then-approve`, `slow-down`) needs the account. `mock:tick` prints every outcome when run with an unknown argument. These need a note:

- `hold` is the default. The code screen stays up, and a waiting code follows the next outcome you set.
- `disabled`, `server-error`, and `other` fail the request for a code, so no code screen shows. `other` is an error the app does not know.

The issued token's scope is the union of the scopes requested for that account so far, so asking for `read:project` once keeps it on every later sign-in, as on GitHub. A conversation query with the project part fails with `INSUFFICIENT_SCOPES` for a token without `read:project`.

### Token refresh (OAuth)

As on GitHub, a refresh issues a new pair for the same account and kills both old tokens, and an issued access token past its lifetime gets `401`. A `gho_*` token the mock never issued (such as `gho_mainuser`) is accepted with no expiry.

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

Other `ghp_*` and `github_pat_*` values that end in an account behave like `ghp_<account>` and `github_pat_<account>`, and other `gho_*` values like `gho_<account>`.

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
