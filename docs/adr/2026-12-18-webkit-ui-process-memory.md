---
date: 2026-12-18
status: accepted
---

# ADR: Read the macOS UI process's memory through a private WebKit property

## Context

The diagnostic log writes `memory.high` when the app's memory, or the UI's, grows by a quarter since the last line. A report of high memory or a window that keeps reloading then has numbers behind it.

On macOS the UI does not run in the app's process. WebKit renders it in a separate `com.apple.WebKit.WebContent` process. In a mock debug run, that process used 99 MB and the app's own process used 28 MB. The page's data and rendering live in the UI process, so a log of the app process alone misses the number most likely to spike.

Reading another process's memory needs its process ID. The WebContent process is a child of launchd, not of the app, so the app cannot find it by walking its own children. WebKit has no public API that returns it (checked 2026-12-18), and Tauri and wry expose none.

WebKit does have a private property, `-[WKWebView _webProcessIdentifier]`, declared in WebKit's `WKWebViewPrivate.h`. It returns the WebContent process's ID as a `pid_t`. Block's open-source Tauri app `berd` reads it the same way for its renderer monitor.

With that ID, `proc_pid_rusage` with `RUSAGE_INFO_V4` gives the process's physical footprint, the number Activity Monitor shows in its Memory column. An ordinary unsigned process with no entitlements may read it for another process of the same user (checked 2026-12-18: 49 MB from the call against 49 MB from `footprint`).

## Decision

1. **The app reads the UI process ID from `_webProcessIdentifier` on the content webview's `WKWebView`.** It reads on the main thread every 30 seconds, then reads that process's footprint with `proc_pid_rusage`.
2. **The app checks `respondsToSelector:` before every read.** If a WebKit release removes or renames the property, the check fails and `memory.high` prints `ui_mb=unknown`. Nothing else changes: the app number, the growth rule, and `webview.ended` keep working. A process ID of 0, which WebKit returns while the webview has no WebContent process, is treated the same way.
3. **The UI's growth baseline follows the process ID.** When WebKit starts a new WebContent process, such as after a crash, the next sample starts a new baseline and writes a line.

## Alternatives considered

- **Log the app process only.** No private API. It misses the UI process, which held about three quarters of the memory in a mock run. Rejected.
- **Walk the app's process tree.** Public calls only. The WebContent process's parent is launchd, so the walk never reaches it. Rejected because it cannot work.
- **Use the `memory-stats` crate.** It reports resident size on macOS, not physical footprint, so its number would not match Activity Monitor. It also covers only the calling process. Rejected.

## Consequences

- The app depends on one private WebKit selector. The `respondsToSelector:` check makes its removal harmless: the UI number disappears from the log, and nothing crashes.
- Builds for the Mac App Store could not ship this. App Review accepts public APIs only. GitThreads ships outside the store, where nothing reviews its API use.
- Windows reads the UI's memory through public WebView2 APIs. Linux logs the app number only, because WebKitGTK has no way to find its web process.

## Revisit when

- WebKit adds a public API for the WebContent process ID, or Tauri or wry exposes it.
- GitThreads plans a Mac App Store build.
