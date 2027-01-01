# Mock mode

The mock server fakes the GitHub REST and GraphQL endpoints the app calls, from a seeded inbox. It listens on `127.0.0.1` only.

It has three accounts, each with its own user id, avatar, and inbox. The login matches the account name.

- `mainuser` and `otheruser` each get a generated inbox, so switching between them shows different threads. Use them to check that one account's actions and data removal leave the other alone. `mainuser` also holds the mock cases (see "Mock cases").
- `emptyuser` starts with no notifications, like an account that just signed up. Use it to see the empty states. Ticks that name no account skip it.

The accounts share the organization and team names (`mock-org/frontend` and others), and nothing else. Mutations, ticks, and tokens act on one account. The generated content is the same on every start with the same `MOCK_SEED`. After a change to the code that generates conversations, reset the mock database (see [Reset the mock database](local-data.md#reset-the-mock-database)), because new content alone doesn't refresh a conversation the app has already saved.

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
| `pnpm mock:reset-db`  | Move every mock account's data to the trash (see [Reset the mock database](local-data.md#reset-the-mock-database))                                         |

`pnpm dev:mock` and `pnpm debug:mock` print their single-key controls once the app starts. The tick keys act on `mainuser` and `otheruser`. To tick one, use `pnpm mock:tick <kind> <account>`. When stdin is not a terminal, the key controls are off, so use `pnpm mock:tick` then.

## Debug build against the mock server

This section is macOS only: the scripts build and start a `.app` bundle. On macOS, desktop alerts work only in a `pnpm build:debug` app ([Desktop alerts](../platform-notes.md#desktop-alerts)). `pnpm debug:mock` runs that check from one terminal: it starts the mock server, builds the debug `.app` so the check never runs an old build, and starts the app's executable with the mock variables. The single-key controls post ticks, and the app picks each one up on its next check, within 60 seconds. Quitting the app or pressing Ctrl+C stops both. Quit `pnpm dev:mock` first, because both use port 4010 and the mock accounts' data.

Opening the `.app` from Finder, or a click on a desktop alert after the app has quit, starts it without the mock variables, so it opens the real accounts' data (`accounts/` and `active-account`) instead of the mock data.

## Offline

`pnpm mock:tick offline` closes the API listener, so the app's requests get a refused connection, and `pnpm mock:tick online` opens it again. Only the mock server is blocked, so the app shows the "Can't reach GitHub" banner. To see "You're offline", turn the computer's network off too. A `5xx` scenario does not count as offline.

## Environment variables

| Variable              | Default | Meaning                                                                                                                  |
| --------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------ |
| `MOCK_PORT`           | `4010`  | Port for the API server, which the app calls                                                                             |
| `MOCK_CONTROL_PORT`   | `4011`  | Port for the control listener (`/__mock/*`), which `mock:tick` and `dev:mock` call. It stays up while the API is offline |
| `MOCK_SEED`           | `1`     | Seed for the generated inboxes (`mainuser` uses it, `otheruser` uses it plus 1000)                                       |
| `MOCK_THREADS`        | `200`   | Number of generated threads                                                                                              |
| `MOCK_UPDATE_DIR`     | unset   | Folder of signed packages for the update route (see `testing-updates.md`). Needs `MOCK_UPDATE_VERSION`                   |
| `MOCK_UPDATE_VERSION` | unset   | The version `latest.json` announces. Needs `MOCK_UPDATE_DIR`                                                             |

Invalid values fall back to the default.

## News feeds

The mock server serves GitHub's changelog and blog feeds, each from its own fixture. Images and videos load from the live `https://blog.github.com`, so media needs a network connection.

Every post is a real one from GitHub's feeds, because a made-up post would show false news about GitHub. A new account loads only the first page of each feed, so keep the cases worth seeing among each fixture's ten newest posts. To add a post, copy its title, link, guid, date, and categories from the live feed into `mock-server/src/data/news-posts.ts` or `blog-posts.ts`. Copy only the opening paragraph and any passage needed to check how something renders, such as a table or a video. The text belongs to GitHub, and this repo is public.

Keep each post's real date in the fixture. The mock server moves all of a feed's dates forward by the same number of days, so the newest post always looks recent. A date inside a post's text or link stays as GitHub published it.

`GITTHREADS_CHANGELOG_URL` and `GITTHREADS_BLOG_URL` point one feed at another copy, such as a captured copy of the live one. They work only in a debug build with `GITTHREADS_MOCK=1`, and only for a loopback URL. The mock scenarios leave the feeds alone, so use `pnpm mock:tick offline` to see a news check fail.

## GitHub status

The mock server answers with a copy of githubstatus.com's `summary.json`, with GitHub's component ids and names (observed 2026-12-17), so the services that affect the app match. Set the state with `pnpm mock:tick github-status <state>`. Three states show what a name alone does not say:

- `incident-unlisted`: every service works, but an open incident names no service, so there is an incident and no outage banner.
- `two-incidents`: one incident names a service the app needs, and the other names none.
- `down`: the status page itself fails with a `503`.

A new state shows at the next scheduled check, which waits while the window is hidden. Opening the status page checks at once, unless the last check was less than a minute ago.

The mock scenarios leave the summary alone, so combine a scenario with a state to see a failing sync explained. For example, `pnpm mock:tick scenario server-error` plus `pnpm mock:tick github-status incident-unlisted` shows the failing banner naming an incident. With `partial-pulls` instead, one outage banner gives the next try.

`GITTHREADS_STATUS_URL` points the app at another summary, under the same limits as the feed variables (see "News feeds").

## Scenarios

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

## Mock cases

`mainuser`'s inbox also holds a public repository, `mock-org/mock-cases`, for checking cases that the generated threads don't show reliably. Most threads in it fail one request in one way, to show each error the app can have for one thread. The rest load without trouble and show certain content, such as many labels or code blocks. Each title names its case, such as "PR checks: access denied". Open the thread to see the case. There is nothing to switch on. `mockCases` in `mock-server/src/data/generate-inbox.ts` lists them all.

- **One thread, not every request.** When a case fails a request, only the thread's own request fails, so the app shows no sync banner. The `server-error`, `rate-limited`, and `auth-revoked` scenarios fail every request instead, the sync included, and win over a mock case while set.
- **Where to find them.** They sit together below the newest generated threads, the latest group first, and are already read. The sidebar also lists them under `mock-org` > `mock-cases`, except the Delete branch cases and the two merged "Stack:" cases: `mainuser` opened those pull requests, so they are in Your PRs (status Merged or Closed). Ticks never add a thread to this repository.
- **Adding one.** Put a new group at the start of `mockCases`, and a new case beside its group, so the latest cases lead the others.

Some cases need a note:

- **Refresh.** A "Refresh" case loads the first time it is opened, and the mock then gives it new activity. Press sync, or wait for the next sync: the open pane asks again, that request fails, and the pane shows its warning box at the top of the saved copy. Every request after that sync fails too. After a mock server restart or `pnpm mock:tick reset`, the next request loads again.
- **Delete branch.** A failure never deletes the branch, so each case can be tried again. For "new commits after merge" and "became the default branch", wait two seconds after the pull request loads before pressing Delete branch: answers in the first two seconds still show it unchanged, because a dev build sends its first request twice.
- **A bulk run.** The "Delete branch: merged pull request" cases fail nothing, so a Delete merged branches run has work to do. For a run that stops partway, include a failing case such as "Delete branch: server error". `pnpm mock:tick reset` brings the branches back on the mock server, but the app keeps them as deleted, because its branch check asks only about branches it last saw. To run them again, also follow [Reset the mock database](local-data.md#reset-the-mock-database) and sign in again.
- **Org hasn't approved.** These cases answer with GitHub's OAuth App restriction message for `mock-org`. The app shows that case only with an OAuth sign-in, and reads it as access denied with a token. To see it, choose "Sign in with GitHub" and approve with `pnpm mock:tick device-flow approve mainuser`.
- **CI run.** Its title is "Conversation: CI run not found workflow run failed for mock-case-ci branch", because the app asks for a CI run's details only when the title is in GitHub's format.
- **Cross-reference from a private repository.** It fails nothing. One timeline node is `null` with a `FORBIDDEN` error, so the thread loads without that row.
- **Stacks.** Each "Stack:" case has an "added this pull request to stack" event in its timeline. The other pull requests in a stack have no threads of their own.
- **Details.** The cases are "Details: every reviewer status", "Details: assignee, milestone, project, and linked pull request", "Details: nothing to show", and "Details: server error". Seeing the project needs a sign-in with `read:project`, such as `ghp_read_project_mainuser`, and the Read project changes setting on.

## Ticks

`pnpm mock:tick <kind> <account>` changes one account's inbox so its next poll sees new activity. Leave the account out to tick `mainuser` and `otheruser`, each with its own change. A `409` stops the run, so accounts earlier in the order keep their change. Every tick except `checks`, `draft`, `ci-passed`, `ci-merged`, `own-merge`, and `workflows-approved` sets `unread: true`, gives the thread an `updated_at` later than every other thread, and changes the `ETag`. Those six change only pull requests, so the app learns of the change by asking about the pull request. As on GitHub, `DELETE` marks a thread done and read and keeps it in `all=true` listings, `is_done=true` lists only done threads, and `is_done=false` is ignored. A thread marked done leaves the done listing when a tick updates it.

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
| `workflows-approved`      | Approves the held workflows of every waiting pull request (`409` when none waits)                                                                                                                                       |

The CI ticks act on two pull requests that `mainuser` and `otheruser` each opened, both starting with failing checks and a failed run:

- **The first CI pull request** has its own notification and a CI notification. It is on the branch `feat/login-form` in `<account>/notes`. In `mainuser`'s default inbox it is #16.
- **The CI-only pull request** has a CI notification and none of its own. It is "feat: export the list as CSV", on the branch `feat/export-csv` in `<account>/side-project`.

Each of these accounts also has two open pull requests whose workflows wait for approval, so their rows are labeled "Workflows need approval". Run `pnpm mock:tick workflows-approved <account>`, then press Refresh:

- **The first CI pull request** loses the label.
- **"feat: follow the system's dark mode"**, on the branch `feat/dark-mode` in `<account>/side-project`, has no notification, so it leaves the list.

Each of these accounts also has an unread failed run that belongs to no pull request, because the account started it by hand from the Actions tab. It is "Publish workflow run failed for main branch". Find it in the sidebar under `<account>` > `side-project`, not in Your PRs. No tick changes it.

`pnpm mock:tick reset` regenerates every inbox and clears done threads, the scenario, the device outcome, and the GitHub status.

## Device sign-in (OAuth)

To sign in as an account: click "Sign in with GitHub", and while the code screen waits, run `pnpm mock:tick device-flow approve otheruser` (or `mainuser`). The app signs in as that account.

`pnpm mock:tick device-flow <outcome> [account]` sets the outcome of codes issued from then on. An outcome that signs an account in (`approve`, `pending-then-approve`, `slow-down`) needs the account. `mock:tick` prints every outcome when run with an unknown argument. These need a note:

- `hold` is the default. The code screen stays up, and a waiting code follows the next outcome you set.
- `disabled`, `server-error`, and `other` fail the request for a code, so no code screen shows. `other` is an error the app does not know.

The issued token's scope is the union of the scopes requested for that account so far, so asking for `read:project` once keeps it on every later sign-in, as on GitHub. A conversation or details query with the project part fails with `INSUFFICIENT_SCOPES` for a token without `read:project`.

## Token refresh (OAuth)

As on GitHub, a refresh issues a new pair for the same account and kills both old tokens, and an issued access token past its lifetime gets `401`. A `gho_*` token the mock never issued (such as `gho_mainuser`) is accepted with no expiry.

- `pnpm mock:tick oauth-lifetime <seconds>` sets the lifetime of tokens issued from then on. Under 300 seconds, every unit of work refreshes first.
- `pnpm mock:tick oauth-expire` expires every issued access token now, to exercise the `401` refresh path.
- A reset restores the default lifetime and keeps issued tokens, so a signed-in app stays signed in.

## Mock tokens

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

## Agent access in mock mode

Mock mode for development reads the signed-in mock account's database: the `active-account-mock` pointer names the account, and the server opens `accounts-mock/<id>/gitthreads.sqlite3` in the app data directory. Sign in to the mock app first. It needs a debug binary (`pnpm dev:mock` or `cargo build --manifest-path src-tauri/Cargo.toml` builds `src-tauri/target/debug/GitThreads`) and `GITTHREADS_MOCK=1`; release builds ignore the variable:

```bash
claude mcp add --env GITTHREADS_MOCK=1 --transport stdio gitthreads-mock -- "$PWD/src-tauri/target/debug/GitThreads" --mcp
```

Run that from the repository root so `$PWD` expands to the absolute path. The tools and their result shapes are in `src-tauri/src/mcp/tools.rs`.
