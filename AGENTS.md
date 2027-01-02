# GitThreads: agent instructions

GitThreads is a desktop inbox for GitHub notifications on macOS, Windows, and Linux. It is a Tauri 2 app: a Rust core in `src-tauri/` and a React + TypeScript UI in `src/`.

## What to read before a change

These docs are the source of truth. Read only the sections that cover the change, not the whole doc. `grep -n '^#' <doc>` lists a doc's headings with their line numbers, and a section runs to the next heading of the same level. Follow a pointer to another section only when the change touches what it covers.

- **Behavior:** the table in [Find the section for a change](docs/behavior/README.md#find-the-section-for-a-change) names the section for each feature.
- **An error message, banner, or empty state:** [Rules](docs/error-handling.md#rules) and [How a message looks](docs/error-handling.md#how-a-message-looks), and the section in that doc on the feature, if it has one.
- **A request or an action that can fail:** [The model](docs/error-handling.md#the-model) and [Rules](docs/error-handling.md#rules), and the work's row in [Where failures show](docs/error-handling.md#where-failures-show).
- **A new request, or a schedule:** [Rules](docs/fetch-strategy.md#rules) and the request's row in [Schedule](docs/fetch-strategy.md#schedule). For a new request, also [Questions to answer before adding a request](docs/api-usage.md#questions-to-answer-before-adding-a-request).
- **A new failure path:** [What the log never holds](docs/diagnostic-log.md#what-the-log-never-holds), [Field kinds](docs/diagnostic-log.md#field-kinds), and [Adding an event](docs/diagnostic-log.md#adding-an-event).
- **Code that crosses modules:** [Module map](docs/architecture.md#module-map) says which module owns what. Then read the section in that doc on the area.
- **A name for a concept:** search the glossary for the term. Read its [Rules](docs/glossary.md#rules) before naming something new or writing UI text.
- **Key decisions:** before changing a behavior, read the ADRs in `docs/adr/` that cover it and are not `superseded`. The sections above name most of them, and the filenames show the rest. Read `docs/adr/README.md` before adding or changing one.
- **Checks and tools:** [Checks before a commit](docs/development/README.md#checks-before-a-commit), and [Check the UI in a browser](docs/development/README.md#check-the-ui-in-a-browser) for a UI change. The table at the top of that doc lists the docs for the mock server, local data and how to reset it, CI, UI memory on macOS, and testing updates.
- **A visible change to a screen the README shows:** [When to retake one](docs/readme-screenshots.md#when-to-retake-one). Read the rest of that doc only to add or retake an image.
- **A release:** [Normal flow](docs/releasing.md#normal-flow), and the section in that doc on the step.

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
- **Compatibility during beta.** Breaking changes are fine. Write no compatibility code (serde defaults, old-shape parsing, fallbacks) for data the app can fetch or rebuild, such as cached conversations and derived thread data; make it refetch or rebuild instead (`CONVERSATION_FORMAT`, `CHECK_VERSION`). Import reads backups of the current version only, so a change to the backup format needs no conversion either. Data only the user has in the database (bookmarks, read and cleared flags, alert settings) follows the schema rules, because losing it cannot be undone.
- **Platform behavior.** Before touching keyboard handling, alerts, or the dock badge, read [Keyboard](docs/platform-notes.md#keyboard), [Desktop alerts](docs/platform-notes.md#desktop-alerts), or [Dock badge](docs/platform-notes.md#dock-badge), and [Windows and Linux](docs/platform-notes.md#windows-and-linux). Verify alerts only in a `pnpm build:debug` app with another app frontmost.
- **Mock mode first.** Develop and test against the mock server and the fixture tokens ([Mock mode](docs/development/mock-mode.md#mock-mode), [Mock tokens](docs/development/mock-mode.md#mock-tokens)). A maintainer checks behavior that needs the real GitHub API.

## Rust or webview

Rust decides what is true. The webview decides how it looks and how the user moves through it.

- **Rust:** fetching, parsing, and storing data, and every rule that derives a fact from data or time. Examples: whether a check is stale, which services an outage affects, the overall state, the next retry time. A schedule or timer that changes what a fact says also belongs in Rust, and Rust emits an event when it does. Test: would the answer be the same with no window open? Rust sends alerts, sets the dock badge, and answers MCP queries, so anything those could need goes in Rust even if only the UI reads it today.
- **Webview:** wording, icons, colors, layout, focus, navigation, and which of several messages wins a spot on screen. It also reports facts only it can see, such as page visibility, back to Rust.
- **Send only what the UI reads.** A field Rust uses internally, such as an id list used to work out another field, stays out of the type sent to the UI.
- **A rule both sides must apply.** Write it in both languages and check that they agree with a shared test fixture ([Schema snapshot and test fixtures](docs/development/README.md#schema-snapshot-and-test-fixtures)).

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
- The compiler, tests, and lint rules guard the token boundary ([GitHub access](docs/architecture.md#github-access); `docs/adr/2026-12-03-token-containment-guards.md`). When a guard fails, change the code, not the guard. Widening a guard's allowlist is a security decision: say so and give the reason.
- MCP mode (`--mcp`) is read-only, and new tools must stay read-only ([Agent access](docs/architecture.md#agent-access)).
