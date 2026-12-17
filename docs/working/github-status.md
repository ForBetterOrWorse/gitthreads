---
date: 2026-12-17
updated: 2026-12-17
project: gitthreads
---

# GitHub status in the app

## Summary

When GitHub has an incident, the user can see it inside GitThreads without opening githubstatus.com:

- **Footer button.** A status icon sits in the navigation footer next to Refresh. It stays gray in every state and uses an outlined check when every service is normal. Its tooltip names it "GitHub status" and states the overall state.
- **Status page.** Pressing the button opens a full page, like Settings. It lists the open incidents, with each one's latest update and a link to its page on githubstatus.com. Below them, every GitHub service shows its state.
- **Outage banner.** An app banner shows when a service GitThreads needs (API Requests, Issues, or Pull Requests) has a partial or major outage. Other services and lighter states change only the footer icon.
- **Failing sync explained.** When the inbox sync is failing and GitHub has any open incident, the failing banner says so and offers View GitHub status.

GitHub status never changes when or how often the app retries. The sync's own backoff (1, 2, 4, then 5 minutes) and the rate-limit gate stay as they are. See "Decisions".

## Task overview

| Task | Phase        | Goal                                                             | Depends on    | Parallel with              | Status |
| ---- | ------------ | ---------------------------------------------------------------- | ------------- | -------------------------- | ------ |
| 1.1  | 1. Rust core | Status client and parser                                         | none          | 1.3                        | Done   |
| 1.2  | 1. Rust core | Check loop, state, command, event, config                        | 1.1           | 1.3                        | Done   |
| 1.3  | 1. Rust core | Mock server status endpoint and control                          | none          | 1.1, 1.2                   | Done   |
| 2.1  | 2. UI        | Status store and footer button                                   | 1.2           | none (2.2 and 2.3 need it) | Done   |
| 2.2  | 2. UI        | Status page                                                      | 2.1           | 2.3                        | Done   |
| 2.3  | 2. UI        | Outage banner and failing-banner sentence                        | 2.1           | 2.2                        | Done   |
| 3.1  | 3. Docs      | ADR, behavior, error handling, architecture, glossary, dev guide | 1.2, 2.2, 2.3 | none                       | Done   |

Tasks 2.2 and 2.3 both touch `src/components/feedback/github-errors.ts` only if 2.2 adds copy there. Keep the page's copy in the page component so the two can run in parallel.

The work ships as one branch and one pull request.

## Decisions

- **Status explains failures; it doesn't change retries.** The status page is a late and coarse signal:
  - Incidents are often posted many minutes after errors start.
  - 14 of GitHub's last 50 incidents named no service (observed 2026-12-17).
  - An incident open on 2026-12-16 affected only Docker downloads in Actions, while `status.indicator` stayed `none`.

  Holding the sync during such an incident would stall a working inbox. Retrying less during a real outage would save only a few requests, since the sync already waits up to 5 minutes between failed tries.

- **Token-free, outside the GitHub API machinery.** githubstatus.com is a public Atlassian Statuspage site, not the GitHub API. The client sends no `Authorization` header and imports nothing from `auth` or `github`. The rate-limit gate (`RateLimitGate`) doesn't apply to it, the same as the news feed client (`news::fetch::FeedClient`). Rust fetches it, so the webview's `connect-src` doesn't widen.
- **One request per check.** `GET https://www.githubstatus.com/api/v2/summary.json` returns everything the feature needs. A CDN serves it (`cache-control: max-age=10`), so a check every 5 minutes is negligible load (observed 2026-12-17).
- **In memory only.** The result lives in `AppState`, like `news_check`. There's no migration, no backup entry, and a restart checks again.
- **Services come from the data, not a hard-coded list.** The page shows components with `showcase == true` and `group == false`, sorted by `position`. That drops the filler row "Visit www.githubstatus.com for more information", and a service GitHub adds shows without an app release. Only the "affects the app" set is fixed, by component id (see "Reference: status data").
- **The app claims only what GitHub's data states.** The outage banner shows only when GitHub marks API Requests, Issues, or Pull Requests as in an outage. An incident that names no service could be about anything, so it changes the footer icon and is listed on the status page, but never raises the banner. Guessing from severity or from words in the title would sometimes warn about an outage that doesn't affect the app. How GitHub tags an incident is GitHub's call, and the app reflects it as given. Untagged incidents are common: 14 of GitHub's last 50 named no service (observed 2026-12-17).
- **The footer icon uses state icons, not the GitHub logo.** GitHub's logo rules forbid modifying the logo or combining it with other design elements, so a check badge on the Invertocat is out.
- **No dot on the account avatar.** That dot means a new app version is ready.
- **The page matches GitHub's five states**, each with its icon, color, and state name written beside it. Color is never the only signal.
- **No maintenance notices.** The app shows current status only. Planned maintenance appears only as a service's state while the work runs.
- **No 90-day uptime bars.** The public JSON has no history of a service's state, and GitHub's page draws those bars from data it doesn't publish as JSON.

## Reference: status data

Shape of `summary.json`, read 2026-12-17. Parse only these fields with serde. Ignore the rest.

| Field                                                                    | Values                                                                                                 | Use                                            |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------- |
| `status.indicator`                                                       | `none`, `minor`, `major`, `critical`, `maintenance`                                                    | Overall state, combined with incidents (below) |
| `components[].id`, `name`, `status`, `position`, `showcase`, `group`     | `status`: `operational`, `degraded_performance`, `partial_outage`, `major_outage`, `under_maintenance` | Service rows                                   |
| `incidents[]`                                                            | Only unresolved incidents are listed                                                                   | Incident list                                  |
| `incidents[].id`, `name`, `status`, `impact`, `started_at`, `updated_at` | `status`: `investigating`, `identified`, `monitoring`. `impact`: `none`, `minor`, `major`, `critical`  | Incident heading and state                     |
| `incidents[].incident_updates[0].body`                                   | Plain text, newest update first                                                                        | Latest update                                  |
| `incidents[].components[].id`                                            | Often empty                                                                                            | Services the incident names                    |

The app doesn't read `scheduled_maintenances`. It holds upcoming and finished maintenance notices too, which the app has no use for. A service under maintenance right now still shows through its component `status` (`under_maintenance`).

**Components that affect the app** (ids observed 2026-12-17):

| Component     | Id             |
| ------------- | -------------- |
| API Requests  | `brv1bkgrwx7q` |
| Issues        | `kr09ddfgbfsf` |
| Pull Requests | `hhtssxt0f5v2` |

**Overall state.** The footer button reflects the worst of:

- `status.indicator`
- each open incident's `impact`
- each showcased component's `status`

The incidents are needed because `status.indicator` can stay `none` while an incident is open. Mapping, from best to worst:

| State          | From                                          | Octicon (`@primer/octicons-react`) | Color token           |
| -------------- | --------------------------------------------- | ---------------------------------- | --------------------- |
| Normal         | `none`, `operational`, incident impact `none` | `CheckCircleFillIcon`              | `--fgColor-success`   |
| Maintenance    | `maintenance`, `under_maintenance`            | `ToolsIcon`                        | `--fgColor-accent`    |
| Degraded       | `minor`, `degraded_performance`               | `AlertFillIcon`                    | `--fgColor-attention` |
| Partial outage | `major`, `partial_outage`                     | `AlertFillIcon`                    | `--fgColor-severe`    |
| Major outage   | `critical`, `major_outage`                    | `XCircleFillIcon`                  | `--fgColor-danger`    |
| Unknown        | No good check in the last 15 minutes          | `QuestionIcon`                     | `--fgColor-muted`     |

Unknown sorts below every other state, so a known state always wins. Check the final icon choice against `.claude/rules/ui.md` and the `icon-set` skill.

The status page uses the state icons and colors in the table. The footer button stays gray in every state and uses `CheckCircleIcon` for the normal state.

**Links.** Build an incident's link as `https://www.githubstatus.com/incidents/{id}`. Accept an `id` only when it matches `^[a-z0-9]{1,32}$`, and drop the incident's link otherwise. Don't use `shortlink`, which points at a third-party shortener. The page's own link is `https://www.githubstatus.com`. Both open through `openLink` (`src/ipc/commands.ts`), which `validate_external_url` in `src-tauri/src/links.rs` checks.

## Phase 1: Rust core - ✅ COMPLETE

What phase 2 builds on:

- TS: `getGithubStatus(): Promise<GithubStatusCheck | null>` and `refreshGithubStatus()` in `src/ipc/commands.ts`, `onGithubStatusChanged(callback)` in `src/ipc/events.ts`. Bindings `GithubStatusCheck`, `GithubStatus`, `Service`, `Incident`, `IncidentStage`, `ServiceState` in `src/ipc/bindings/`. `ServiceState` values are `operational`, `maintenance`, `degraded`, `partialOutage`, `majorOutage`.
- Rust: the result lives in `AppState.github_status_check` (the loop handle is `AppState.github_status`). The 60 s refresh limit is enforced in the loop, so the UI can call `refreshGithubStatus()` freely.
- Mock: the control route `/__mock/github-status` is on the control port 4011; the summary is on 4010. A new Tauri command also needs an entry in `APP_COMMANDS` (`src-tauri/build.rs`) and an `allow-*` entry in `src-tauri/capabilities/default.json`.
- Each mock state serves as described against a running `pnpm dev:mock`. An unknown state gets 400, and `down` answers 503.

### Task 1.1: Status client and parser - ✅ COMPLETE

**Goal.** Fetch and parse `summary.json` into a typed `GithubStatus`.

**Files.**

- New module `src-tauri/src/github_status/` with `mod.rs`, `fetch.rs`, and `parse.rs`.
- Register it in `src-tauri/src/lib.rs`.
- Don't put it under `github/`, which holds the token-bearing client.

**Current state to copy.** `src-tauri/src/news/fetch.rs` builds a token-free `reqwest::Client`:

- `https_only(!config.mock_mode)`
- 20 s `TIMEOUT`
- `user_agent("GitThreads")`
- a body cap (`MAX_BODY_BYTES`)
- `FetchError` with no response body

Use the same settings, with a 1 MB cap and no redirects (`Policy::none()`).

**Types.**

- `ServiceState`: `Operational`, `Degraded`, `PartialOutage`, `MajorOutage`, `Maintenance`. Derive `Serialize` and `TS`. Use `#[serde(rename_all = "camelCase")]`, and export to `src/ipc/bindings/`.
- `Service { id, name, state: ServiceState, affects_app: bool }`
- `ServiceState` severity, best to worst: `Operational` < `Maintenance` < `Degraded` < `PartialOutage` < `MajorOutage`. Declare the variants in this order (or rank them explicitly) so "worst" can't pick Maintenance over an outage.
- `Incident { id, name, stage: IncidentStage, impact: ServiceState, started_at, updated_at, latest_update: Option<String>, url: Option<String>, service_ids: Vec<String> }`
  - `IncidentStage` is `Investigating`, `Identified`, or `Monitoring`.
- `GithubStatus { overall: ServiceState, services: Vec<Service>, incidents: Vec<Incident>, app_outage: Vec<String> }`
  - `app_outage` holds the names of affects-the-app services in `PartialOutage` or `MajorOutage`, in `position` order.
- `pub fn parse(body: &str) -> Result<GithubStatus, ParseError>`

**Rules.**

- An unknown enum value fails the parse.
- Trim `latest_update`, and treat an empty string as `None`.

**Tests** (`should_` names, fixtures in `src-tauri/src/github_status/fixtures/`):

- Parses an all-normal response: `overall` is `Operational`, the filler row is dropped, and services are in `position` order.
- An open incident with `impact: minor` and `indicator: none` gives `overall` `Degraded`. Use the 2026-12-16 shape.
- `partial_outage` on Pull Requests fills `app_outage`. The same state on Actions leaves it empty.
- A response with scheduled maintenance notices still parses, and they don't appear in `incidents`.
- A malformed incident id gives `url: None`.
- An unknown component status fails the parse.

**Done when** `cargo test github_status` passes and `cargo clippy` is clean.

### Task 1.2: Check loop, state, command, and event - ✅ COMPLETE

**Goal.**

- Check every 5 minutes while a session holds an account.
- Check at once on request, at most once a minute.
- Hold the last result and push it to the webview.

**Files.**

- `src-tauri/src/github_status/check.rs` (new)
- `src-tauri/src/state.rs`
- `src-tauri/src/lib.rs`
- `src-tauri/src/config.rs`
- `src-tauri/src/commands/github_status.rs` (new) and `src-tauri/src/commands/mod.rs`
- `src-tauri/src/dto.rs`
- `src/ipc/commands.ts` and `src/ipc/events.ts`

**Current state to copy.**

- `NewsHandle` (`src-tauri/src/news/check.rs`) has `start`, `refresh`, and `stop`. It starts in `AppState::start_sync` and stops in `stop_sync` (`state.rs`, around lines 120 and 142). It writes `AppState.news_check` and emits `NEWS_CHANGED_EVENT` through a closure passed to `start`.
- `wait_until_next_check` follows the wall clock, so a computer that slept checks soon after waking. Reuse it.

**Build.**

- **Config** (`config.rs`): add `github_status_url`.
  - Default: `https://www.githubstatus.com/api/v2/summary.json`.
  - Mock: `http://127.0.0.1:4010/github-status/summary.json`, overridable by `GITTHREADS_STATUS_URL`. Copy the changelog URL's mock handling.
- **Loop** (`GithubStatusHandle`).
  - Check at start, then 5 minutes after each check starts, good or failed.
  - `refresh()` runs a check now, unless the last one started less than 60 s ago.
  - A failed check logs one line and keeps the last good result.
- **State.** `AppState.github_status: Arc<Mutex<Option<GithubStatusCheck>>>`, cleared on stop.
  - `GithubStatusCheck { status: Option<GithubStatus>, checked_at: Option<String>, last_attempt_ok: bool }` goes in `dto.rs`, with ts-rs export.
  - `checked_at` is the time of the last good check.
- **Commands.**
  - `get_github_status() -> Option<GithubStatusCheck>`
  - `refresh_github_status()`
  - Both are `async`.
- **Event.** `github-status-changed`, no payload, after every check. The store calls `get_github_status` again.
- Run `pnpm gen:types`.

**Tests.**

- A refresh within 60 s of a check sends no request.
- A failed check keeps the previous `status` and sets `last_attempt_ok: false`.
- Use `wiremock` as in `src-tauri/src/sync/poller.rs` tests.

**Done when** `cargo test` passes, `pnpm gen:types` leaves no diff after a second run, and `pnpm typecheck` passes.

### Task 1.3: Mock server endpoint and control - ✅ COMPLETE

**Goal.** Serve `summary.json` in mock mode in each state the UI must show.

**Files.**

- `mock-server/src/handlers/github-status.ts` (new) and its registration in `mock-server/src/server.ts`
- `mock-server/src/control.ts`
- `mock-server/src/mock-state.ts`
- `mock-server/src/tick-cli.ts`

**Current state to copy.**

- `mock-server/src/handlers/news.ts` serves the feeds.
- `control.ts` has `POST /__mock/scenario`, which checks a name with `isScenario` and stores it on `MockState`.

**Build.**

- `GET /github-status/summary.json` renders the current mock status. Use the real component ids and names from "Reference: status data".
- `POST /__mock/github-status {"state": "<name>"}` returns `400` for an unknown name. `POST /__mock/reset` restores `normal`. Also add `pnpm mock:tick github-status <name>`.
- States:
  - `normal`
  - `degraded-actions`: Actions degraded, with a minor incident
  - `incident-unlisted`: a minor incident naming no service, with every component operational
  - `partial-pulls`: Pull Requests in partial outage
  - `major-api`: API Requests in major outage
  - `maintenance`: Codespaces under maintenance
  - `down`: answers `503`

**Tests.** In `mock-server/src/server.test.ts`:

- An unknown state gets `400`.
- `down` answers `503`.

**Done when** `pnpm test` passes for `mock-server`, and `curl http://127.0.0.1:4010/github-status/summary.json` returns each state after `pnpm dev:mock`.

## Phase 2: UI - ✅ COMPLETE

What's built (commits on `feat/github-status`, not pushed):

- **Store:** `useGithubStatusStore` (`src/store/github-status-store.ts`) holds `check`, `unknown`, `load()`, and `subscribe()`. Its selectors are `selectOverallState` and `selectIsUnknown`, and it exports `STALE_AFTER_MS`. `AppShell` loads and subscribes to it, like news.
- **Shared display:** `describeStatusState(state)` (`src/components/github-status/state-display.ts`) returns `{ icon, className, label, summary }` for each `ServiceState` and for `'unknown'`. The button, page, and banner all use it.
- **Footer button:** `src/components/app-shell/github-status-button.tsx`, placed before `SyncControl`.
- **Status page:** `src/components/github-status/github-status-page.tsx`, a `FadePanel` in `src/app.tsx`. `useViewStore` gained `openStatus`, `closeStatus`, and `statusReturnScreen`.
- **Banners:** `src/components/app-shell/app-banners.tsx`. Copy comes from `describeGithubOutage`, plus `describeSyncFailure`'s new `incidents` context and `viewStatus` flag, both in `src/components/feedback/github-errors.ts`.
- **Checks:** lint, format:check, typecheck, `pnpm test` (2000), and `pnpm test:rust` (1088) all pass.

**Owner check (all passed)** (run with `pnpm dev:mock`; the app checks every 5 minutes, and opening the status page checks right away):

- [x] Footer icon and tooltip change for each state: `pnpm mock:tick github-status <normal|degraded-actions|incident-unlisted|partial-pulls|major-api|maintenance>`.
- [x] `partial-pulls`: a yellow banner names Pull Requests, offers View GitHub status, and can be dismissed.
- [x] `degraded-actions`: no banner, and a yellow footer icon.
- [x] `maintenance`: Codespaces shows Under maintenance on the page.
- [x] `down`: after 15 minutes, a question-mark icon, and the page warns its data may be out of date.
- [x] `pnpm mock:tick scenario server-error` plus `github-status incident-unlisted`: a single banner names the incident.
- [x] Status page in light and dark themes. The back button returns to the previous screen, and Escape does nothing.
- [x] Narrowest navigation panel: the account menu, status button, and Refresh all fit.

**Decided: no Escape on full pages.** Neither Settings nor the status page closes on Escape. The back button is the way out, and the status page keeps no `window` key listener.

Read `.claude/rules/ui.md` before any task in this phase. Load the `ui-copy` and `web-accessibility` skills. The copy below is a draft for the `ui-copy` pass.

### Task 2.1: Status store and footer button

**Goal.** Show the overall state next to Refresh. Pressing it opens the status page.

**Files.**

- `src/store/github-status-store.ts` (new)
- `src/components/app-shell/github-status-button.tsx` (new) and its `.module.css`
- `src/components/app-shell/app-shell.tsx`
- `src/store/view-store.ts`

**Current state.**

- The footer (`app-shell.tsx`, the `footer` constant) renders `navFooter` (the `AccountMenu`) and `SyncControl` in a horizontal `Stack`.
- `SyncControl` (`sync-control.tsx`) is a small invisible `IconButton` with `description` for its tooltip.
- `useNewsStore` (`src/store/news-store.ts`) loads on start and reloads on its event. Copy that pattern.

**Build.**

- **Store.** It holds the `GithubStatusCheck` and an `unknown` flag, which is true when `checked_at` is missing or more than 15 minutes old. Re-read on `github-status-changed`, and re-evaluate staleness each minute. `selectOverallState` returns a `ServiceState` or `'unknown'`.
- **Button.** An `IconButton`, `variant="invisible"`, `size="small"`, placed before `SyncControl`.
  - `aria-label` is "GitHub status".
  - `description` gives the state, such as "All systems normal", "Partial outage", or "Couldn't check GitHub status".
  - The icon and color come from "Reference: status data".
- **View store.** Add `screen: 'status'` with `openStatus()` and `closeStatus()`, returning to the screen it came from, like `openSettings` and `settingsReturnScreen`.

**Tests** (`src/store/github-status-store.test.ts`):

- The overall state is `unknown` with no check and after 15 minutes without a good check.
- It follows the last good check otherwise.

**Done when** `pnpm typecheck`, `pnpm lint`, and `pnpm test` pass. In `pnpm dev:mock`, each mock state changes the icon within one check after `refresh_github_status`.

### Task 2.2: Status page

**Goal.** A full page with open incidents and every service's state.

**Files.**

- `src/components/github-status/github-status-page.tsx` (new), its `.module.css`, and a test
- `src/app.tsx`

**Current state.** `src/app.tsx` renders screens in `FadeStack`. Settings is `<FadePanel active={screen === 'settings'} unmountWhenHidden><SettingsPage … onBack={closeSettings} /></FadePanel>`. Copy its header and back control from `src/components/settings/settings-page.tsx`.

**Build.**

- **On open.** Call `refreshGithubStatus()`.
- **Header.**
  - The title is "GitHub status", plus a muted "Checked at 3:42 PM".
  - Add an `ExternalButton` (`src/components/external-button.tsx`), "Open githubstatus.com".
- **Incidents section.** It's shown only when there are any.
  - Each incident shows:
    - its name
    - its impact icon with the state name
    - its stage ("Investigating")
    - when it started
    - the latest update as plain text (never HTML)
  - Add "Read more on githubstatus.com" when `url` is set.
- **Services section.** A list of services in `position` order, each with its icon and state name. A grid of two columns where width allows, one on a narrow window.
- **States.**
  - **No good check yet:** "Couldn't check GitHub status." in place of both sections. Keep the external button.
  - **Data older than 15 minutes:** a warning box at the top, "This status may be out of date.", over the last good data.
- **Shortcut.** None. The back button returns to the previous screen, as in Settings.

**Tests.**

- The page renders an incident's update as text, not markup (the body contains `<b>`).
- Unknown state shows the error text with no sections.

**Done when** the checks pass, and each mock state looks right in `pnpm dev:mock` in light and dark themes.

### Task 2.3: Outage banner and failing-banner sentence

**Goal.** Say once, at the window's top, when an outage affects GitThreads. Explain a failing sync when GitHub reports an incident.

**Files.**

- `src/components/app-shell/app-banners.tsx` and its test
- `src/components/feedback/github-errors.ts` and its test

**Current state.**

- `AppBanners` picks the banners from the sync store:
  - `connectionNotice` handles offline and rate limits.
  - `describeSyncFailure(kind, { retryAt, hasInbox })` returns `{ title, text, variant, tryAgain }`.
  - The failing text is "Couldn't update your inbox. You don't need to do anything. GitThreads will try again at 3:42 PM."
- `useAnnounceOnShow` announces a banner once, keyed so a new time doesn't announce again.

**Build.**

- **Outage banner.** It shows when `app_outage` is non-empty, the store isn't `unknown`, and the app isn't offline.
  - Variant: `warning` for both outage levels, since the inbox stays readable and a red banner would outrank the cause.
  - Text: "GitHub reports an outage in Pull Requests. Some updates may not reach GitThreads until it's fixed." Name up to two services, or "several services".
  - One action: View GitHub status, which opens the status page.
  - It's dismissible. Dismissing hides it until `app_outage` changes. The key is the joined names, and it lives in memory only.
  - It's announced once when it appears.
- **Failing sync during an incident.** When the sync is `failing` and any incident is open, one banner shows instead of two:
  - With an app outage, the outage banner says "Couldn't update your inbox because GitHub has an outage in Pull Requests." plus the retry time, and the failing banner is hidden.
  - Without one, the failing banner says "Couldn't update your inbox because GitHub has an incident." (or "incidents") plus the retry time, and offers View GitHub status. The incident's name is on the status page.
  - Put both texts in `describeSyncFailure` (extend its context) and a new `describeGithubOutage`, so the copy stays in the catalog.
- **When `failing` starts**, call `refreshGithubStatus()` once, so the banner doesn't wait up to 5 minutes for the next check.
- **Rate limit** banners stay as they are. A rate limit is the token's own state and has a different cause.

**Tests** (in `github-errors.test.ts` and `app-banners.test.tsx`):

- One banner, not two, when the sync is failing during an app outage.
- The failing banner names the incident when one is open and no app service is down.
- No outage banner when offline.
- A dismissed outage banner returns when another service joins the outage.

**Done when** the checks pass. In `pnpm dev:mock`, `partial-pulls` shows the banner and `degraded-actions` doesn't. With the `server-error` scenario plus `incident-unlisted`, the failing banner names the incident.

## Phase 3: Docs - ✅ COMPLETE

The ADR is `docs/adr/2026-12-17-github-status-page.md`. Each reference doc in the task has a GitHub status section or rows. The audits found nothing new, and Prettier leaves no diff.

### Task 3.1: Reference docs and ADR - ✅ COMPLETE

**Goal.** Record the decision and describe the feature as built.

**Files.**

- **`docs/adr/2026-12-17-github-status-page.md`** (new). Follow `docs/adr/README.md`. Cover:
  - Depending on githubstatus.com, an outside service: its JSON endpoint, a 5-minute check, and component ids fixed in code. Alternatives: the RSS history feed (no current state), and checking every minute.
  - Status never changes the retry schedule, and why (from "Decisions"). It sits beside `2026-12-05-retry-limits.md` and `2026-12-07-sync-timing-and-retries.md`, so a later change to retries finds it. Alternative: holding retries during an incident.
- **`docs/behavior.md`**: a "GitHub status" section with its purpose, the model (overall state, services that affect the app, incidents), and these decisions with their reasons:
  - The banner shows only for an outage GitHub ties to a service the app needs.
  - The footer uses state icons, not the GitHub logo, because GitHub's logo rules forbid adding a badge to it.

  Known gaps:
  - incidents posted late
  - incidents that name no service
  - no uptime history

- **`docs/error-handling.md`**:
  - Add the status check to "The app" in "Who started the work".
  - Add a row to "Where failures show": the app starts it, it retries in 5 min, and the user sees the footer icon as unknown and the page's message.
  - Add a rule: GitHub status explains a failure and never changes a retry.
- **`docs/architecture.md`**:
  - module map rows for `github_status/` and `components/github-status/`
  - the commands and the event
  - a "GitHub status" section that mirrors "GitHub news": client, loop, in-memory state, no token
- **`docs/glossary.md`**: "GitHub status" (UI label "GitHub status", code `github_status`, `GithubStatus`), and "service" (GitHub's "component").
- **`docs/development.md`**: the `/__mock/github-status` control and its states, and `GITTHREADS_STATUS_URL`.

Follow the doc-writing rules. Reference docs hold current state only, and claims about githubstatus.com keep their observed date. Run the audit commands from those rules on the changed reference docs.

**Done when** the audits are clean and `pnpm format` (or the repo's format hook) leaves no diff.

## Lessons learned

- **A new library import can blank the dev window.** `app-banners.tsx` is the first file to import `zustand/react/shallow`. Vite found it after the Tauri window had loaded and re-bundled its dependencies. The window kept requesting the old bundle hashes, which got `504 (Outdated Optimize Dep)`, so the window went blank. Neither Cmd+R nor disabling the cache fixed it. Restarting `pnpm dev:mock` did. Release builds aren't affected.
- **Port 1420 in a plain browser can't show this feature.** That page has no Tauri IPC behind it, so the UI stops at launch. Visual checks happen in the `pnpm dev:mock` app window.
- **Prettier and the parser fixtures.** The fixtures in `src-tauri/src/github_status/fixtures/` are Prettier-formatted, and the parser tests change a component's status through `serde_json`. Don't match the fixtures' exact spacing in a test.

- **Editing the status store while the app window is open breaks it.** Vite swaps in a second, empty copy of the store, and the window's listener stays on the old one. The page then shows "Couldn't check GitHub status." until the dev server restarts. Edit the store with the app closed, or restart `pnpm dev:mock` afterward.
- **Primer's account button never shrinks by default.** It sets `min-inline-size: max-content` and a non-shrinking content wrapper, so a long login pushed the caret out of the button. `src/components/app-shell/app-shell.module.css` overrides both. The navigation panel's minimum is 15rem, so a login like "mainuser" shows whole beside the status button and Refresh. A longer one ends in an ellipsis and the caret stays.
- **A failing sync within a minute of launch misses the incident sentence.** The status refresh limit (60 s) skips the check the banner requests, and the next check is up to 5 minutes away.

## Potential issues

- **Component ids could change** if GitHub rebuilds its status page. The banner would then stop showing. The parse still works, and the page still lists services. Task 3.1's known gaps should say the ids are fixed in code.
- **Statuspage may add an enum value.** The parse fails, and the footer turns unknown after 15 minutes. That's loud enough to notice, and it shows nothing false.
- **Footer width.** The footer holds the account menu, the status button, and Refresh. Check the narrowest navigation panel (`minSize="15rem"`) with a long login.

## Links

- `docs/error-handling.md`: the failure model this feature plugs into.
- `docs/adr/2026-12-05-retry-limits.md` and `docs/adr/2026-12-07-sync-timing-and-retries.md`: the retry schedule this feature leaves alone.
- `docs/adr/2026-12-15-github-changelog-feed.md`: the token-free outside feed this design copies.
- Skills: `ui-copy`, `web-accessibility`, `icon-set`, `pr-description`.
