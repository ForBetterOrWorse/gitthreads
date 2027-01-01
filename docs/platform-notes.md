# Platform notes

How the webview, desktop alerts, the badge, and the window behave on each system, and the rule each fact sets for the code. These are facts about systems outside the repo, so each can go stale when they update. Recheck a fact after upgrading the component it names.

Every section but "Date field", "Connection report", and the last describes macOS, observed in November 2026 on macOS 26.6 with Tauri 2.12.5 (tauri-runtime-wry 2.12.3, wry 0.57.2, tao 0.37.2) and tauri-plugin-window-state 2.5.0. "Windows and Linux" comes from reading sources, not from running the app on those systems.

## Keyboard

| Question                                                                          | Behavior                                                                                                                                                                                                                                                        | Rule                                                                                                                                                                                                                                 |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Does Tab reach buttons and links?                                                 | WebKit on macOS skips buttons and links on Tab unless System Settings › Keyboard › Keyboard navigation is on, as Safari does. With `WKPreferences.tabFocusesLinks` set to `true`, Tab reaches every control. Checked with one value of the system setting only. | wry sets `tabFocusesLinks` to `true` on every webview it builds, so the app sets nothing itself. Do not add `tabIndex={0}` to buttons as a workaround.                                                                               |
| Where does focus go when a Primer `Dialog` opens?                                 | To the dialog's Close button.                                                                                                                                                                                                                                   | Rely on Primer's dialog focus handling.                                                                                                                                                                                              |
| Does `:focus-visible` match after programmatic `focus()`?                         | Only when the last input was a key. After a mouse click, a key handler that calls `focus()` leaves no focus ring, because WebKit still treats the last input as a pointer. `focus({ focusVisible: true })` draws the ring.                                      | `showFocusRingAfterKeys` (`src/hooks/focus-pane.ts`) asks for the ring on every `focus()` call after a key press, which covers Primer's menus and dialogs. When the ring must show whatever the last input was, use `focusWithRing`. |
| Can `focus()` reach an element whose `visibility` is transitioning from `hidden`? | No. The element still computes `visibility: hidden` at the start of the transition, as the CSS spec defines, so `focus()` does nothing and focus falls to `body`. Primer's focus trap also skips hidden elements.                                               | An element that must take focus as it appears gets no `visibility` transition on the way in (`transition-delay: 0s` on the open state). Delay `visibility: hidden` only on the way out.                                              |
| Does `inert` on everything behind an overlay keep Tab inside it?                  | No. Tab past the overlay's last control moves focus to `body` before wrapping back in.                                                                                                                                                                          | An overlay that holds focus uses Primer's `useFocusTrap`. `inert` still keeps pointers and assistive technology off the content behind it.                                                                                           |
| Does clicking a button focus it?                                                  | Not established.                                                                                                                                                                                                                                                | Never rely on a click having focused the clicked button. Code that must restore focus after an action stores the target and calls `focus()` on it.                                                                                   |

## Date field

The reminder dialog's custom date and time is a React Aria `DateField` (`src/components/dialogs/date-time-field.tsx`), not the webview's own `datetime-local` input.

- **macOS.** Checked in the app on macOS 26.6.2 in December 2026. Each part can be typed and changed with the arrow keys, and a cleared part shows its placeholder. Return moves to the next part, and Escape closes the dialog. VoiceOver reads each part's name and value, and the message after a failed submit.
- **Windows and Linux.** Not checked in the app.
- **Why not `datetime-local`.** In WebKit on macOS, a cleared part shows a stand-in number, such as the current month, that CSS can't remove. Its calendar can't be styled and never takes focus, so when a click opened it, Escape closes the whole dialog (observed December 2026).
- **Order of the parts.** React Aria takes it from `navigator.language`. WebKit fills that from the user's preferred languages, not from the region or the date format setting (WebKit source, read 2026-12-26). So a user with US English and a day-first region sees the month first.
- **Rule:** show the month as a name, so that order can't be misread.

## Screen readers

- **WebKit drops a tree that holds an unexpected element.** Between a `tree` and its rows, it accepts only the roles `group` and `presentation`, not `none`, although the two mean the same. Otherwise the tree loses its role and VoiceOver reads every row as a group (WebKit source, read 2026-12-28). `SidebarGroup` in `src/components/sidebar-tree/sidebar-group.tsx` follows this.

## Connection report

The app reads `navigator.onLine` to choose the wording of an offline sync, never to decide what works ([Offline or out of reach](error-handling.md#offline-or-out-of-reach)). The report has not been checked in the app's webview on macOS, Windows, or Linux. Where it is wrong, it is assumed to read online, whose wording is still true.

## Desktop alerts

- **Where they work.** In `pnpm dev`, `tauri-plugin-notification` posts as `com.apple.Terminal`, and alerts are unreliable (tauri-apps/plugins-workspace issue 2143). A `pnpm build:debug` app shows the macOS permission prompt on its first alert and delivers alerts once allowed.
- **Frontmost app.** On macOS the plugin uses `NSUserNotificationCenter` (through `mac-notification-sys`) with no "present while frontmost" delegate. While GitThreads is the active app, an alert goes straight to Notification Center without a pop-up. Alerts matter most while the window is hidden or behind another app, so the project accepts this.
- **Clicks.** A click on an alert, from the pop-up or from Notification Center, reaches the app's handler while the app runs. After the app has quit, macOS reopens it, but the click carries no data, so no thread opens. macOS starts the app without the terminal's environment, so a debug build started this way opens the real database, not the mock one.
- **One waiting thread per alert.** The plugin reports clicks through `notify-rust`'s `wait_for_response`, which parks one idle thread in the app's process for each shown alert until it is clicked or leaves Notification Center. A sync with more than 3 alerts sends one summary, which keeps the count growing slowly.
- **Icon.** macOS's notification system keeps its own copy of the app icon, keyed by the bundle identifier (`com.forbetterorworse.gitthreads`), so an alert can show an older icon than the Dock after the icon changes.
- **Rule:** verify desktop alerts only in a `pnpm build:debug` app, with another app frontmost ([Debug build against the mock server](development/mock-mode.md#debug-build-against-the-mock-server)).

## Dock badge

- `WebviewWindow::set_badge_count` shows the count on the dock icon. It does not need notification permission: with alerts turned off for GitThreads in System Settings, the badge still updates.
- `lsappinfo info -only StatusLabel GitThreads` reads the dock label from a script (`"label"="12"`), and `kCFNULL` once the badge is cleared.

## Build and signing

- `pnpm build:debug` runs `tauri build --debug --bundles app`. The DMG bundler drives Finder through AppleScript, which fails from a shell without Automation permission, and only a release needs a DMG.
- **Local builds: ad-hoc signature.** `bundle.macOS.signingIdentity` is `"-"` in `src-tauri/tauri.conf.json`, so a local build gets an ad-hoc signature: `codesign -dvv` shows `Signature=adhoc` and no team identifier. Its designated requirement pins the build's own hash (`cdhash`), so the first launch of every new local build asks again for access to the saved sign-in in the Keychain.
- **Releases: self-signed certificate.** `release.yml` signs every macOS release with the same self-signed certificate, "GitThreads Release". The designated requirement then names the bundle identifier and the certificate, not the build. `codesign -d -r- GitThreads.app` shows it, and the release fails if it pins a `cdhash` instead. `codesign` refuses a certificate the Mac doesn't trust, and Tauri's `APPLE_CERTIFICATE` import neither trusts it nor finds a certificate without an Apple-issued name, so the workflow imports and trusts it itself and passes its hash as the signing identity.
- **Known limitation: every update asks for Keychain access.** The first time a new version reads the saved sign-in, macOS asks for the login password, even after **Always Allow** on the version before. The Keychain checks an app twice. The item's list of trusted apps matches the designated requirement, which stays the same between releases. The item's partition list matches a developer team only for a certificate Apple issued, and falls back to the build's `cdhash` for any other, so **Always Allow** covers one version (`partitionIdForProcess` in https://github.com/apple-oss-distributions/Security/blob/main/securityd/src/clientid.cpp, read 2027-01-01). Only signing with an Apple Developer ID, which needs a paid membership, would keep the permission across updates.
- **Gatekeeper.** `spctl --assess --type execute` rejects the bundle, as it does for any app that is not notarized. The build prints "skipping app notarization" because no Apple credentials are set.
- **Synchronous commands.** A synchronous `#[tauri::command]` runs on the main thread and freezes the window while it works. Commands that wait on the network, disk, or a timer are `async`.

## Window lifecycle

- **Wake from sleep.** Tauri 2 on macOS exposes no wake event. `RunEvent::Resumed` fires for event-loop iterations, not for waking. So the app checks for updates when the main window gains focus and when the UI's DOM `online` event fires. Wake with the window hidden is not covered until one of those happens, except that the inbox sync runs at the unlock when the screen was locked.
- **Screen lock.** macOS has no supported way to read the lock state. It posts the distributed notifications `com.apple.screenIsLocked` and `com.apple.screenIsUnlocked`, which Apple calls an implementation detail (https://developer.apple.com/forums/thread/850327) and Chromium uses. AppKit suspends distributed notification delivery while an app is not active and by default holds notifications back, so an observer must ask for immediate delivery (https://developer.apple.com/documentation/foundation/distributednotificationcenter/suspended). Read in Apple's documentation and forum on 2026-12-24. Any process can post these names, so the app reads nothing from them. **Rule:** follow both notifications with immediate delivery, and treat a focused window as unlocked.
- **Hidden window signals.** Page visibility alone does not say whether the window can be seen: WebView2 on Windows is reported not to learn of a minimize, and Tauri does not report occlusion everywhere (tauri-apps/tauri#10592, reports read 2026-12-06). tao 0.37 raises no minimize event on macOS; a minimize there resigns key, so it shows as a focus change. On Windows (`WM_SIZE`) and Linux (the iconified window state) a minimize raises `Resized`. The app's own `hide()` and `show()` raise no native event. So `window-visibility-store` re-reads `isMinimized` and `isVisible` on focus changes, resizes, and the app's `window-visibility` event, and also counts page visibility `hidden`. A window fully covered but not minimized counts as hidden only where the page reports it, which WKWebView on macOS is reported to do; on Windows and Linux it keeps refreshing.
- **Cmd+Q.** The default menu's Quit item calls `NSApp terminate:`, which exits without sending `CloseRequested` to windows, so `prevent_close` does not block it.
- **Restart after an update.** Tauri's restart reopens the app with `open -n -g`, and `-g` keeps it in the background (tauri 2.13.0 source, tauri-apps/tauri#16462). tao asks to activate the app at launch, but macOS can ignore that request from an app opened in the background. **Rule:** after **Restart to update**, the app runs `open -n` on its own bundle, without `-g`, and uses Tauri's restart only when that fails.
- **Window state.** `tauri-plugin-window-state` restores size and position when the window is created. The app excludes the plugin's `VISIBLE` flag, because a state saved while hidden would keep the next launch hidden. It excludes the `FULLSCREEN` flag too, because the plugin reads full screen for the app's plain `Window` only at `CloseRequested`, and a close in full screen leaves full screen first, so the saved value would reopen the app in a full screen the user had left. The window starts hidden and is shown after the restore.
- **Hiding a full-screen window.** `orderOut:` (tao's `set_visible(false)`, which Tauri's `hide()` calls) does not take a window out of full screen. Its Space stays on screen, empty, for several seconds before macOS switches away, and a later reopen shows the window straight back in that Space. tao emits no event for a full-screen change; the only trace of an exit is a `Resized` and a `Moved` from `windowDidExitFullScreen:`.
- **Rule:** on a close in full screen, leave full screen first (`set_fullscreen(false)`) and hide when `NSWindowDidExitFullScreenNotification` arrives, which takes up to about half a second. The Space then closes with the exit, and a reopen shows a normal window. Seen in a standalone tao window, and assumed to hold for a Dock click, which reaches the app through the same reopen path as `open`.
- **App Nap.** With the window hidden for half an hour, polls kept their 60-second interval (longest gap about 60 s), so the app ships without an `NSProcessInfo` activity guard.

## Webview data stores

- **API.** `WebviewBuilder::profile_identifier(id: [u8; 16])` opens the webview in `WKWebsiteDataStore(forIdentifier:)`, with the 16 bytes read as a UUID. On macOS older than 14, wry silently uses the default store instead. `AppHandle::remove_profile(uuid)` and `AppHandle::fetch_profile_identifiers()` are async: they dispatch to the main thread and wait for WebKit's completion handler, so call them from an async task and never block on them from the main thread.
- **Isolation.** `localStorage` and the HTTP cache are per store. A webview in one store sees no `localStorage` value and no cached response from another. Two webviews in the same store share both. `WebviewWindow::clear_all_browsing_data` clears only its own store.
- **On disk.** A store lives in `~/Library/WebKit/<name>/WebsiteDataStore/<uuid>/` (lowercase UUID) and holds every kind of website data: `LocalStorage`, `NetworkCache`, `IndexedDB`, `Cookies`. The default store lives in `~/Library/WebKit/<name>/WebsiteData/`. `<name>` is the executable name for an unbundled binary (`GitThreads` for `pnpm dev`) and the bundle identifier for a bundled app (`com.forbetterorworse.gitthreads`). The `WebsiteDataStore` path of the bundled app is inferred from the unbundled one.
- **Crash before the first webview.** `remove_profile` or `fetch_profile_identifiers` called before the process has created any webview ends the process with a segmentation fault. Once any webview exists, even a hidden one still loading, both work.
- **Removal while in use.** `remove_profile` fails while any webview uses the store, and wry maps every WebKit error to `DataStoreInUse`, so the error says nothing more. After removal, the identifier is gone from `fetch_profile_identifiers`, its folder is gone, and a new webview with the same identifier starts empty.
- **When a closed webview lets go of its store.** WebKit closes a page only when its `WKWebView` is deallocated, and `Webview::close()` only drops wry's references to it. Other references can keep it alive. One always does: for each IPC request a page sends, wry's responder holds the `WKWebView` until Tauri answers, which for a command is after the command returns. So a command cannot remove the store of the webview that invoked it. Neither Tauri, wry, nor WebKit reports a webview's release. Even after the dealloc, WebKit refuses the removal for a few hundred milliseconds while it finishes tearing down the page, fails at once instead of waiting, and sends no event when the store is free.
- **Rule:** remove a store only after every webview that used it is gone (for a child webview, after its `WKWebView` is deallocated, which the app detects with an associated object) and only after the process has created its first webview. Do it outside any command the closed webview invoked, and retry for a few seconds. If the removal still fails, log it and leave the account's `erase-pending` marker for the next launch.

## One window, child webviews

Why the app keeps one native window and swaps only its webview:

- **Full screen across windows.** Each full-screen window has its own Space, so a second window cannot take over the first one's. Replacing a full-screen window with a new one looks like the window minimizing and reopening, or a small window growing into full screen. Swapping windows outside full screen shows nothing.
- **Child webviews** (Tauri's `unstable` feature). `Window::add_child(WebviewBuilder, position, size)` adds a `WKWebView` as a subview of the window's content view, on top of the others, with a fixed frame. Tauri's `auto_resize` rescales it from window resize events. A child skips the wrapper view a `WebviewWindow` gets, which forwards unhandled key-downs to the main menu. `Webview::set_focus` makes the child first responder without activating the app, while wry activates the app for any visible webview built with `focused(true)`. Plugin `on_navigation` hooks run for every webview.
- **Closing a child.** `Webview::close()` on the main thread removes the webview from the app and its view from the window before it returns. No `WindowEvent::Destroyed` fires for a webview, and wry drops a reply to a webview that no longer exists.
- **Window state with a plain `Window`.** `tauri-plugin-window-state` refreshes a window's saved state at quit only for windows `webview_windows()` lists, which leaves out a plain `Window` with child webviews. Its position and size still follow its `Moved` and `Resized` events, and zoom and full screen are recorded when it closes.
- **Zoom.** `Webview::set_zoom` applies to one webview and starts at 100% in each new one, so every page sets it before its first screen renders. Tauri has no way to read it back. Its own zoom keys (`zoom_hotkeys_enabled`) stay off, because they keep a level the app can't save (tauri 2.13.0 source).
- **Switch timing.** Building a webview takes about 50 to 100 ms, and a small page in it finishes loading about 50 ms later, so a webview built hidden can load first and be shown once drawn.

## Tooltips

- **Disabled `ActionBar` buttons.** A Primer `ActionBar.IconButton` with a `description` shows the not-allowed cursor and no visible tooltip on hover while it is unavailable. The reason appears only as the accessible description.

## Windows and Linux

Read in the sources of Tauri 2.12.5, tauri-runtime-wry 2.12.3, wry 0.57.2, tauri-cli 2.12.4, and tauri-plugin-notification 2.8.1, and in Tauri's documentation, in December 2026.

### Screen lock

Read in Microsoft's and freedesktop.org's documentation and in the sources of windows 0.62.2 and zbus 5.19.0 on 2026-12-24.

- **Windows.** A window registered with `WTSRegisterSessionNotification` gets `WM_WTSSESSION_CHANGE` with `WTS_SESSION_LOCK` and `WTS_SESSION_UNLOCK` (https://learn.microsoft.com/en-us/windows/win32/termserv/wm-wtssession-change). Registering can fail with `RPC_S_INVALID_BINDING` before the session services have started, such as at login.
- **Linux.** The desktop sets `LockedHint` on the user's logind session, which GNOME and KDE both do. logind sends no signals on the `session/auto` object, and `GetSessionByPID` can fail for an app the systemd user manager started, so the app reads the session's `Id` from `session/auto` and follows the object `GetSession` returns. A system without logind reports nothing.
- **Rule:** when registering or connecting fails, record it once and fetch as usual.

### Closing and the tray icon

- **No way back by default.** Tauri builds its default menu, which holds Quit, only on macOS, and `RunEvent::Reopen` (a Dock click) exists only on macOS. With close hiding the window, nothing else reopens or quits the app.
- **Tray clicks.** Windows reports clicks on a tray icon. Linux reports none, so only the tray's menu works there.
- **GNOME.** Stock GNOME (Debian, Fedora) shows no tray icons without the AppIndicator extension. Ubuntu ships that extension turned on. KDE users of other apps report tray icons that never appear.
- **Library.** The tray needs `libayatana-appindicator3-1` at run time. tauri-cli adds it to the `.deb` dependencies when the build machine has its development package.
- **Rule:** every tray action also works without a tray. Launching the app again shows the window (`tauri-plugin-single-instance`), and the account menu has **Quit GitThreads**. A tray that fails to build is logged (`gitthreads: could not add the tray icon: …`) and does not stop the launch.

### Taskbar badge

- `set_badge_count` is unsupported on Windows, and on Linux it depends on the desktop environment. The app ignores its error, so Windows shows no unread count. Tauri's alternative, `set_overlay_icon`, needs a drawn number icon.

### Desktop alerts

- **Name and icon.** Windows shows an alert under the app's name and icon only for an installed app. A build run from `target/` shows PowerShell's.
- **Clicks.** The notification plugin reports a click as the `tap` action on Windows (through `notify-rust`'s `wait_for_response`) and on Linux (the D-Bus `default` action), so one handler serves every system.

### Webview data folders

- **No named stores.** `profile_identifier` is unsupported on Linux. On Windows it makes a WebView2 profile, whose data lives in a new folder inside the webview's data folder, so the app sets it only on Apple systems (Tauri 2.13.0 source). Every webview built without a data folder shares one default store.
- **Data folders instead.** `WebviewBuilder::data_directory(path)` gives a webview its own data. wry makes `path` the WebView2 user data folder on Windows, and a WebKitGTK `WebContext` with its own data and cache folders on Linux. `localStorage`, cookies, and the HTTP cache are per folder.
- **Windows locks the folder.** WebView2 runs one browser process per user data folder and keeps the folder's files open until that process exits, a moment after the last webview using it closes. Windows refuses to delete a file another handle holds, so a delete in that window fails with a sharing violation.
- **Linux keeps the context.** tauri-runtime-wry drops a data folder's `WebContext` when its last webview closes on Windows, but keeps it until the app quits on Linux, because WebKitGTK does not end its network process (tauri-apps/tauri#14626). Deleting the folder does not clear what that context holds in memory. A webview built later with the same folder reuses the context.
- **Clearing data.** `Webview::clear_all_browsing_data` clears the webview's profile on Windows (`ClearBrowsingDataAll`) and its context's website data manager on Linux. Both return before the clear finishes and report no completion.
- **Rule:** open each store's webview with `data_directory` set to its own folder, created by the app. On erase, clear the account's webview's data while it is still the current page, then delete the folder only after the window has left the store, retrying for a few seconds and treating a missing folder as removed. A delete still failing keeps the account's `erase-pending` marker for the next launch.
