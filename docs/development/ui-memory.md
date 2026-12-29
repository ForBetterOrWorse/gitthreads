# UI memory on macOS

The UI runs in its own process, `com.apple.WebKit.WebContent`, and its memory can pass 500 MB while the user reads threads. This doc is for developers looking into it: the known cause, how to reproduce it in 15 seconds, how to measure, and what has been ruled out.

Two kinds of memory grow, for different reasons:

| Kind            | Row in `footprint` | What it is                                      | Cause of the growth                      |
| --------------- | ------------------ | ----------------------------------------------- | ---------------------------------------- |
| Graphics memory | `(graphics)`       | Pixels WebKit has drawn, kept in surfaces       | A WebKit bug, below                      |
| Working memory  | `WebKit malloc`    | The page's elements, scripts, and WebKit's data | Mostly late cleanup. The rest is unknown |

## The WebKit bug: drawings that stay

WebKit draws scrolling content up to 2048 CSS px tall as one surface, and taller content as tiles. **When content already on screen grows or shrinks across that height, WebKit keeps the old drawing until its process ends,** even after the element is gone. On a 2x display, a conversation leaves 15 to 27 MB each time. Observed on macOS 26.6.2 (WebKit 21624.5.1.11.3) in December 2026.

It happens in a plain page with none of the app's code:

```bash
swift scripts/ui-memory/measure.swift
```

| Case     | What each of the 8 scroll areas does  | Graphics memory at the end |
| -------- | ------------------------------------- | -------------------------- |
| `tall`   | Starts above the limit, never changes | 21 MB (the control)        |
| `grow`   | Grows across the limit                | 155 MB                     |
| `shrink` | Shrinks across the limit              | 140 MB                     |
| `layer`  | Grows, with its content in a layer    | 21 MB                      |

Run it again after a macOS update. When `grow` and `shrink` end near `tall`, Apple has fixed the bug, and `ScrollContent` can go.

**How the app avoids it:** `ScrollContent` (`src/components/scroll-content/`) wraps everything inside a scroll area and gives it a drawing layer of its own (`will-change: transform`). WebKit then frees the old drawing, whatever changed the height. Every scroll area whose content can cross the limit while it is on screen needs one: the conversation, news posts, the lists, the sidebar, Settings, and the GitHub status page.

**What the layer costs:** a thread with large screenshots takes 45 to 85 MB more while it is open. The cost levels off as screenshots are added, and it goes away when the thread closes. Text costs nothing extra, however long the thread. Measured on macOS 26.6.2 in December 2026, with screenshots at least 2400 px wide:

| Open thread               | Without the layer | With the layer |
| ------------------------- | ----------------- | -------------- |
| Text only, 63,000 px tall | 141 MB            | 135 MB         |
| 10 large screenshots      | 165 MB            | 210 to 233 MB  |
| 20 large screenshots      | 223 to 236 MB     | 309 MB         |
| 80 large screenshots      | 235 MB            | 229 MB         |

So high memory with such a thread open is not the bug. Close the thread before looking for drawings that stay.

**What crosses the limit in the app:** PR checks that arrive after the conversation, a saved copy replaced by a newer one, and an image that loads late. Without `ScrollContent`, each one left a drawing every time.

**What doesn't trigger it, or only rarely:** opening a thread that is tall from the start, and switching between threads at reading speed. Switching within a fraction of a second sometimes leaves a drawing.

## Measuring the app

1. Run `pnpm dev:mock`, and find the UI's process ID in Activity Monitor or with `pgrep -n -f WebKit.WebContent.xpc`, which prints the newest one.
2. Open about 40 different threads, then go to a view with no thread open. Wait 20 seconds, because WebKit frees most memory with a delay.
3. Run `footprint <pid>` and compare the two rows above with a fresh start. A fresh `pnpm dev:mock` UI takes 150 to 175 MB, and an installed one about 105 MB.
4. To see each drawing, run `vmmap <pid> | grep '(graphics)'`. `PURGE=N` marks one that WebKit holds, and `PURGE=E` one that is already empty. Several `PURGE=N` rows above 10 MB with no thread open are this bug.

To compare the memory of an open thread with and without a change:

- Scroll through the whole thread first, and check that its images have loaded. Images load as they come into view and make the thread taller, so a scroll to the height it had at the start stops short. A run whose images didn't load can't be compared.
- Test text and screenshots separately, and more than one number of screenshots. One size alone can't show whether a cost keeps growing.
- To turn off only the layer, override `will-change` on `ScrollContent` with `auto` in the same build.

In a user's diagnostic log, `memory.changed` gives the graphics memory (`graphics_mb`) and how often content crossed the limit (`height_crossings`). One high `graphics_mb` is normal: a line is written when memory grows, so it catches the peak while the user reads, and WebKit frees most of that within seconds. This bug looks like `graphics_mb` climbing from line to line as `height_crossings` rises, from a scroll area without `ScrollContent` or after a WebKit change. If it climbs while the crossings stay flat, look for another cause. A fall is written only when the UI's total halves, so compare the last line with the UI's current memory in the copied log's header to see whether it settled.

`footprint` and `vmmap` can't read another process from inside a sandbox.

Test windows give false numbers when they cover each other, because WebKit handles a covered window differently. In a test window of your own, turn that off as `scripts/ui-memory/measure.swift` does.

## What the app does about it

`ScrollContent` prevents the drawings. For everything else, the app replaces its webview while the user is away (`src-tauri/src/webview_replacement.rs`, which holds the memory limits and waits). It never does so while the window has focus, so the memory of a user who stays in the window can still climb. Each replacement writes `webview.replaced` to the diagnostic log, with the UI's memory before and after.

- **A replacement that frees little** means the memory comes back with the restored view, such as a very long open thread.
- **High memory with no `webview.replaced` line** means the window kept focus, the last replacement was too recent, or the page declined (`src/store/replace-request.ts`), such as with Settings open.
- **A short peak during a replacement** is expected, because both pages exist until the new one is ready. In a test window, a new page peaked at about 235 MB from startup alone and about 350 MB with a long thread open, then settled within seconds. The old process ended within half a second.

To see one without waiting, lower the limits in `webview_replacement.rs` for a local run, and restore them before committing.

## Ways to free the memory

| Approach                                                                  | Result                                                                                                                             |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Replace the webview with a new one, and close the old (what the app does) | Frees everything: 493 to 167 MB in `pnpm dev:mock`. The new webview runs in a new process, and the old process ends within seconds |
| Reload the page                                                           | Frees part of the working memory. The drawings stay                                                                                |
| WebKit's own cleanup                                                      | Starts only above about 1 GB (WebKit source, read December 2026), or when the whole Mac runs low. No setting lowers that           |
| Force that cleanup: `notifyutil -p org.WebKit.lowMemory`                  | 494 to 352 MB, all of it working memory. It signals every app that uses WebKit, Safari included, so use it only to diagnose        |
| `_processWillSuspendForTesting:`, a private WebKit call                   | Freed nothing once the UI had grown                                                                                                |
| Empty the memory cache of the website data store                          | Frees nothing                                                                                                                      |
| A new scroll area for each thread                                         | Prevents only the drawings left by very fast switches                                                                              |
| A layer for the content (`ScrollContent`)                                 | Prevents the drawings. It frees no working memory                                                                                  |

## Ruled out as causes

- **The number of threads in the inbox.** The lists are virtualized.
- **Closed conversations held by the app's code.** After a forced garbage collection, only the open one was left.
- **Layers the page still has.** With nothing open, Web Inspector's Layers tab showed two layers while the process held 214 MB of drawings.
- **Animated images, the command palette, and Settings.** Repeated use added nothing.
- **Tauri and wry.** Neither has a matching report, and the plain page doesn't use them.

Large screenshots do cause high peaks, because a decoded image takes memory by its pixel count. WebKit frees most of that within about 20 seconds.
