---
date: 2026-12-18
status: accepted
---

# ADR: A diagnostic log built from typed events

## Context

A maintainer cannot reproduce most reports of a crash, a window that reloads, or a sync that keeps failing. The app has no server and sends no analytics, so a report holds only what the reporter can paste.

GitThreads handles private data: notification titles, repository and organization names, and a token. Error text from the libraries it uses can quote any of it. A serde error can quote a field's value, a reqwest error can quote a URL, and a WebKit error can quote page content. A panic message can quote whatever the code formatted into it. A log that records that text can leak a private repository's name into a public bug report.

## Decision

1. **Every line is a typed event.** `DiagEvent` (`src-tauri/src/diagnostics/event.rs`) has fields that are enums, numbers, flags, literals from the app's code, or three checked types in `validated.rs`: a code location, a bundled script name, and a field path. No function takes free text. The log holds no data because it has no way to take any, so nothing is scrubbed afterward. Two tests keep it so: one fails when `event.rs` gains an owned text type, a path, or an open-ended value, and one fails when code outside `diagnostics` and the MCP server writes output through the `log` crate or the print macros.
2. **Error messages are dropped.** A crash records the source location of the panic and flushes it. A webview error records its class and the file, line, and column of each frame in the app's own scripts, and counts every other frame. A failed request records its kind and status. The message text is never read.
3. **A parse failure records the field path, not the value.** The path (for example `items[3].author`) names a field in GitHub's schema. The app drops the path when a name in it is not a plain identifier. A guard test fails when a response type is keyed by data, such as a map from repository name to value, because that key would hold a name.
4. **No crash dumps.** A dump is large, needs the build's debug symbols to read, and can hold the token or a notification's text. Adding dumps later needs a new decision and an opt-in.
5. **No record of what the user does.** The log holds failures, launches, and memory growth. It holds no clicks, screens, or searches.
6. **One log for the whole app.** The file lives in the app's log folder, and sign-out and Erase account data leave it alone. It holds no account data, so there is nothing to erase, and a crash that happens while signed out still has a record.
7. **The user sees the exact text before copying it.** Settings, About has a View diagnostic log button. It opens a dialog showing the text that Copy puts on the clipboard. Nothing is uploaded, and the log leaves the computer only when the user pastes it into a report.

## Alternatives considered

- **Pattern-based scrubbing.** Signal Desktop redacts phone numbers, tokens, and similar strings from its logs. That works because those strings have a shape. A repository named `docs`, or an organization named `team`, has none. Rejected.
- **Hashing names.** The names that appear in GitHub are public or guessable, so a maintainer or anyone else can hash a list of candidates and match them. A hash hides nothing here. Rejected.
- **Matching text against the names stored in the database and removing hits.** It misses data the app has not saved yet. A parse failure happens before the response is stored, so the log would hold the values at the moment they are most likely to appear. Rejected.
- **Memory lines at a fixed interval.** A line every 30 seconds fills a 512 KB file in days and pushes the failures out of the roughly 1 MB the log keeps. The app samples every 30 seconds and writes a line only on the first sample and when a number has grown by a quarter since its last line.

## Consequences

- A new event needs a variant in `DiagEvent`, with fields from the allowed kinds. A field that is open text is a compile-time or test failure, never a review comment.
- A report holds less than a typical crash report. A maintainer reads the failure kind, the code location or field path, and the memory numbers, and asks the reporter for more when they are not enough.
- A webview error shows minified positions. The release's source maps turn them back into source lines ([Source maps](../releasing.md#source-maps)).
- The log is capped at 512 KB, with one older file of the same size kept, so it grows no further.
- The memory lines depend on a private WebKit property on macOS (`2026-12-18-webkit-ui-process-memory.md`).

## Revisit when

- A kind of report keeps needing more than the log holds. Add an event type first. Add crash dumps only with an opt-in and a plan for their contents.
