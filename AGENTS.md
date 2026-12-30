# GitThreads: agent instructions

GitThreads is a desktop inbox for GitHub notifications on macOS, Windows, and Linux. It is a Tauri 2 app: a Rust core in `src-tauri/` and a React + TypeScript UI in `src/`.

Source of truth (read before changing behavior):

- `docs/behavior/README.md`: what each core feature is for, its model and key decisions, known gaps, and how the app differs from GitHub's inbox. Read it, then only the docs in its folder that cover your change. Its table says which.
- `docs/error-handling.md`: how each failure is handled: who started the work, who retries, and where the user sees it. Read it before adding a request, an action, or an error message.
- `docs/glossary.md`: one name per concept, with its UI label and code name.
- `docs/fetch-strategy.md`: when the app sends each request, how often, and how it backs off. Read it before adding a request or changing a schedule.
- `docs/api-usage.md`: how much of the user's hourly GitHub allowance the app uses, what uses it, and what makes it grow. Read it before adding a request.
- `docs/architecture.md`: module map, how data flows between modules, the rules that hold across files, and the token security boundary.
- `docs/diagnostic-log.md`: what the diagnostic log records and never records, and when and how to add an event. Read it before adding a failure path.
- `docs/development/README.md`: setup, scripts, checks before a commit, checking the UI in a browser, test fixtures. Read it, then only the docs in its folder that cover your task: the mock server, local data and how to reset it, CI, UI memory on macOS, testing updates.
- `docs/readme-screenshots.md`: when and how to add or retake a README screenshot. Read it after a visible change to a screen the README shows.
- `docs/releasing.md`: release batching, the release workflow, and its keys.
- `docs/adr/`: why key decisions were made. Before changing a behavior, read the ADRs that cover it and are not `superseded`. `docs/adr/README.md` says when to add one and how.

## Conventions

- **UI.** Before changing UI (`src/**/*.tsx`, `src/**/*.css`), read `.claude/rules/ui.md`.
- **Exports.** Named exports only.
- **Comments.** Comment only where the intent isn't obvious, in American English. Describe the code as it is now, with no dates, change history, or references to a plan or its task numbers.
- **Failure handling.** Handle only failures that can happen: name the event that triggers a guard, fallback, or default, or leave it out. Validate at trust boundaries, such as input from the webview, GitHub's responses, and imported files.
- **Unused code.** Delete code your change leaves unused.
- **GitHub calls live only in Rust.** The webview reaches GitHub through typed Tauri commands (`src/ipc/commands.ts`) and events (`src/ipc/events.ts`).
- **Tauri commands.** A synchronous `#[tauri::command]` runs on the main thread and freezes the window. Commands that wait on the network, disk, or a timer are `async`.
- **Generated code.** `src/ipc/bindings/*.ts` comes from ts-rs (`pnpm gen:types`). Never edit it by hand.
- **Database schema.** Before changing the schema or the backup code, read `.claude/rules/db.md`.
- **Compatibility during beta.** Breaking changes are fine. Write no compatibility code (serde defaults, old-shape parsing, fallbacks) for data the app can fetch or rebuild, such as cached conversations and derived thread data; make it refetch or rebuild instead (`CONVERSATION_FORMAT`, `CHECK_VERSION`). Data only the user has (bookmarks, read and cleared flags, alert settings, backups, the database file) follows the schema rules, because losing it cannot be undone.
- **Platform behavior.** See `docs/platform-notes.md` before touching keyboard handling, alerts, or the dock badge. Verify alerts only in a `pnpm build:debug` app with another app frontmost.
- **Mock mode first.** Develop and test against the mock server and the fixture tokens in `docs/development/mock-mode.md`. A maintainer checks behavior that needs the real GitHub API.

## Rust or webview

Rust decides what is true. The webview decides how it looks and how the user moves through it.

- **Rust:** fetching, parsing, and storing data, and every rule that derives a fact from data or time. Examples: whether a check is stale, which services an outage affects, the overall state, the next retry time. A schedule or timer that changes what a fact says also belongs in Rust, and Rust emits an event when it does. Test: would the answer be the same with no window open? Rust sends alerts, sets the dock badge, and answers MCP queries, so anything those could need goes in Rust even if only the UI reads it today.
- **Webview:** wording, icons, colors, layout, focus, navigation, and which of several messages wins a spot on screen. It also reports facts only it can see, such as page visibility, back to Rust.
- **Send only what the UI reads.** A field Rust uses internally, such as an id list used to work out another field, stays out of the type sent to the UI.
- **A rule both sides must apply.** Write it in both languages and check that they agree with a shared test fixture (`docs/development/README.md`, "Schema snapshot and test fixtures").

## When a change needs a test

- Write a test only when you can name the regression it catches: a plausible later edit that breaks behavior a user or caller relies on, and that the compiler, lint, or a look at the running app would not catch.
- No test for styling, copy, static markup, constants, wiring, type-only changes, or refactors the suite already covers.
- Always test a bug fix (one regression test from the reproducer), parsing at a trust boundary, security checks, persisted data and schema changes, and logic with branches.
- A new test must fail when the code is wrong: revert the fix, or break the logic once. Derive expected values from the spec, not the code's output. Mock only out-of-process systems the project does not own.
- Use a table of cases for one function with different inputs. Test each rule once, at the lowest layer that owns it.
- Never delete, skip, loosen, or rewrite an existing test to make a run pass. If a test looks wrong, say so. When a change deliberately alters what a test states, update the test and name it in your summary.
- Rust test names start with `should_`.

## Token handling

- An agent may run `gh` and `git` with the sign-in they already have, for work on this repo such as pull requests and CI runs. It never sees or handles the token itself: it never prints, reads, stores, or passes one, whether in an environment variable, a shell profile, a repo file, or a `!` command.
- Agents run and test the app only with the fixture tokens. Deny a credential store prompt (the macOS Keychain Allow prompt) that the app raises while an agent is working.
- The compiler, tests, and lint rules guard the token boundary (`docs/architecture.md`, "GitHub access"; `docs/adr/2026-12-03-token-containment-guards.md`). When a guard fails, change the code, not the guard. Widening a guard's allowlist is a security decision: say so and give the reason.
- MCP mode (`--mcp`) is read-only, and new tools must stay read-only (`docs/architecture.md`, "Agent access").
