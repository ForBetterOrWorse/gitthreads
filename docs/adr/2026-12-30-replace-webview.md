---
date: 2026-12-30
status: accepted
---

# ADR: Replace the webview to free the UI's memory on macOS

## Context

On macOS the UI runs in WebKit's own process, and its memory climbs past 500 MB as the user reads threads. Two things outside the app cause this. `docs/development/ui-memory.md` has the measurements.

- **A WebKit bug.** WebKit keeps the drawing of scrolling content that grew or shrank across a certain height until its process ends. A layer around the content (`ScrollContent`) prevents the known cases.
- **A cleanup that starts too late.** WebKit frees unused memory on its own only above about 1 GB, or when the whole Mac runs low (WebKit source, read December 2026). No setting lowers that.

The layer does nothing for working memory, which was half the total or more in a mock run. Only the end of the process frees everything.

## Decision

1. **The app replaces its webview with a new one in the same data store.** The new webview gets a new process, and the old process ends. In a mock run this took the UI from 493 to 167 MB.
2. **Only while the user is away.** The window has been out of focus for a while, or is closed. A window left open behind others counts as away, because many users never close it. The user's return cancels a replacement that has not shown yet.
3. **Two levels.** Moderately high memory waits for a longer absence and a longer time since the last replacement. Very high memory needs less of both, so a long session with short breaks is covered too.
4. **The new page shows the same view in the same place.** The old page hands over its view through Rust, which keeps it in memory and gives it only to the new webview. It is never written to disk, because it can hold search text and thread ids. The page declines when something can't be handed over, such as an open dialog or an action in progress.
5. **macOS only.** The problem was measured only there. The reading on Windows adds up several processes, so the same limits would not fit, and Linux has no reading.

## Alternatives considered

- **Reload the page.** Simpler, but the process stays, and so do the drawings. Only part of the working memory is freed. Rejected.
- **Trigger WebKit's own cleanup.** The system-wide signal reaches every app that uses WebKit, and freed only working memory. The private call for one webview freed nothing. Rejected.
- **Wait for a fix from Apple.** Users on current macOS versions would keep the problem, and a fix for the bug would not change the late cleanup. Rejected.
- **Bundle Chromium instead of using the system's WebKit.** It would take the app from 17 MB to 100 MB or more, and this project would have to ship Chromium's security updates. Tauri's version of it was an alpha for Tauri 3 (checked December 2026). Rejected.

## Consequences

- Two webviews exist for a moment during a replacement, so the total rises briefly.
- State that lives only in the page is lost unless the saved view holds it or the page declines while it exists. New UI state has to take one of the two.
- A user who never leaves the window gets no replacement.
- The decision rests on the memory reading from `2026-12-18-webkit-ui-process-memory.md`. If WebKit removes the private property behind it, replacements stop, and nothing else changes.

## Revisit when

- `scripts/ui-memory/measure.swift` shows that the bug is gone, and WebKit cleans up well below 1 GB.
- Diagnostic logs show that `webview.replaced` frees little.
