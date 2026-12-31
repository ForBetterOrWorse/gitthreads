//! The main window and the webview inside it. The app has one native window, `main`, for its
//! whole life. Its content is a child webview that runs in one webview data store: the
//! signed-in account's, or the sign-in screen's. A new webview (`content-0`, `content-1`, ...) is
//! added behind the current one, and once its UI reports that the first screen rendered, the
//! current one closes, which reveals it. The window never moves, never leaves its Space, and never
//! shows two pages.
//!
//! Two things add a webview. A store change needs one, because a webview's store is fixed when it
//! is created. A replacement builds one in the same store, so the system can free the memory the
//! old one holds. It hands the new page a saved view of what the user had open, and is canceled
//! if the window gains focus before the new page shows. A store change wins over a replacement.

use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use tauri::webview::WebviewBuilder;
use tauri::window::WindowBuilder;
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalRect, PhysicalSize,
    RunEvent, Webview, WebviewUrl, Window, WindowEvent,
};
use tokio::sync::{oneshot, watch};

use crate::auth::session::{held_account, remove_dir_if_present};
use crate::diagnostics::event::{FailureKind, WindowStep};
use crate::diagnostics::{self, DiagEvent};
use crate::dto::{Session, WindowVisibility};
use crate::screen_lock;
use crate::state::AppState;
use crate::storage::{create_private_dir, webview_data_dir, webview_store_id};
use crate::sync::poller::SyncCommand;
use crate::webview_replacement;

const MAIN_WINDOW: &str = "main";
const CONTENT_LABEL_PREFIX: &str = "content-";
const WINDOW_VISIBILITY_EVENT: &str = "window-visibility";
const FOCUS_CHECK_INTERVAL: Duration = Duration::from_secs(60);
/// The smallest window at 100% zoom, in logical pixels. The three panes need this width.
const MIN_SIZE: LogicalSize<f64> = LogicalSize::new(1012.0, 480.0);
/// The webview offers only levels in this range.
const ZOOM_PERCENT: std::ops::RangeInclusive<u32> = 80..=150;

static LAST_FOCUS_CHECK: Mutex<Option<Instant>> = Mutex::new(None);

/// Restores size, position, and the other window flags. `VISIBLE` is left out so a quit while
/// hidden does not make the next launch start hidden; the window shows once its first screen has
/// rendered. `FULLSCREEN` is left out because the plugin reads full screen for a plain `Window`
/// only at `CloseRequested`, and a close in full screen then leaves full screen, so the saved value
/// would reopen the next launch in a full screen the user had left.
#[cfg(desktop)]
pub fn window_state_plugin<R: tauri::Runtime>(mock_mode: bool) -> tauri::plugin::TauriPlugin<R> {
    use tauri_plugin_window_state::StateFlags;
    let builder = tauri_plugin_window_state::Builder::default();
    // A mock-mode app can run next to the installed app, so it saves its window elsewhere.
    let builder = if mock_mode {
        builder.with_filename(".window-state-mock.json")
    } else {
        builder
    };
    builder
        .with_state_flags(StateFlags::all() & !StateFlags::VISIBLE & !StateFlags::FULLSCREEN)
        .build()
}

/// Cancels any navigation of a webview in the main window away from the app's own origin,
/// including a webview still loading behind the current one. External pages open in the browser
/// through `open_link` and `open_on_github`. A plugin hook runs for every webview, whatever
/// builds it.
pub fn navigation_guard_plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("navigation-guard")
        .on_navigation(|webview, url| {
            webview.window().label() != MAIN_WINDOW || is_app_url(url, cfg!(debug_assertions))
        })
        .build()
}

/// `tauri://localhost` (macOS and Linux), `http(s)://tauri.localhost` (Windows), and in debug
/// builds the Vite dev server.
fn is_app_url(url: &tauri::Url, allow_dev_server: bool) -> bool {
    match (url.scheme(), url.host_str(), url.port()) {
        ("tauri", Some("localhost"), None) => true,
        ("http" | "https", Some("tauri.localhost"), None) => true,
        ("http", Some("localhost"), Some(1420)) => allow_dev_server,
        _ => false,
    }
}

/// The webview data store for a session: the held account's (signed in or sign-in expired), or
/// the sign-in screen's.
pub fn store_for(session: &Session) -> [u8; 16] {
    webview_store_id(
        session.mock_mode,
        held_account(session).map(|account| account.id),
    )
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Content {
    label: String,
    store: [u8; 16],
}

/// What the user had open, as JSON text from the page being replaced. It can hold search text and
/// thread ids, so it stays in memory and its `Debug` output leaves it out.
struct SavedView(String);

impl std::fmt::Debug for SavedView {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("SavedView(..)")
    }
}

#[derive(Debug)]
struct Incoming {
    content: Content,
    /// Callers waiting until this webview is shown. Dropped unsent when this webview is discarded,
    /// canceled, or fails to build.
    shown: Vec<oneshot::Sender<()>>,
    /// `Some` when this webview replaces the current one in the same store.
    saved_view: Option<SavedView>,
}

/// Which content webview is shown and which one is loading to replace it.
#[derive(Debug, Default)]
struct ContentWebviews {
    current: Option<Content>,
    incoming: Option<Incoming>,
    next_index: u32,
}

#[derive(Debug)]
enum Request {
    /// The current webview already runs in the store.
    Stay,
    /// A webview for the store is loading. Resolves when it is shown.
    Wait(oneshot::Receiver<()>),
    /// Build `content`. `discard` is an incoming webview for another store, never shown, to close
    /// first. `shown` resolves when the new webview is shown and the one it replaced is closed.
    Build {
        content: Content,
        discard: Option<String>,
        shown: oneshot::Receiver<()>,
    },
}

/// What a first-screen report from `label` does.
#[derive(Debug)]
struct Promotion {
    /// The webview it replaces, or `None` for the first webview of the launch.
    previous: Option<String>,
    /// Released once `previous` is closed.
    shown: Vec<oneshot::Sender<()>>,
    /// The new webview replaces `previous` in the same store.
    replacement: bool,
}

impl ContentWebviews {
    fn request(&mut self, store: [u8; 16]) -> Request {
        if let Some(incoming) = self.incoming.as_mut() {
            if incoming.content.store == store {
                let (sender, receiver) = oneshot::channel();
                incoming.shown.push(sender);
                return Request::Wait(receiver);
            }
        } else if self
            .current
            .as_ref()
            .is_some_and(|current| current.store == store)
        {
            return Request::Stay;
        }
        let content = self.next_content(store);
        let (sender, shown) = oneshot::channel();
        let discard = self
            .incoming
            .replace(Incoming {
                content: content.clone(),
                shown: vec![sender],
                saved_view: None,
            })
            .map(|incoming| incoming.content.label);
        Request::Build {
            content,
            discard,
            shown,
        }
    }

    fn next_content(&mut self, store: [u8; 16]) -> Content {
        let content = Content {
            label: format!("{CONTENT_LABEL_PREFIX}{}", self.next_index),
            store,
        };
        self.next_index += 1;
        content
    }

    /// The webview to build so the current one, `caller`, can be replaced in its store. `None`
    /// while any webview is incoming, or when `caller` is not the current webview: a page being
    /// replaced can still have a call in flight.
    fn replace(&mut self, caller: &str, view: String) -> Option<Content> {
        if self.incoming.is_some() {
            return None;
        }
        let store = self
            .current
            .as_ref()
            .filter(|current| current.label == caller)?
            .store;
        let content = self.next_content(store);
        self.incoming = Some(Incoming {
            content: content.clone(),
            shown: Vec::new(),
            saved_view: Some(SavedView(view)),
        });
        Some(content)
    }

    /// The saved view, for the incoming replacement only. Another webview, such as another
    /// account's, must never read it.
    fn saved_view(&self, label: &str) -> Option<String> {
        let incoming = self.incoming.as_ref()?;
        if incoming.content.label != label {
            return None;
        }
        incoming.saved_view.as_ref().map(|view| view.0.clone())
    }

    /// Forgets an incoming replacement and returns its label, to close. An incoming store change
    /// stays.
    fn cancel_replacement(&mut self) -> Option<String> {
        self.incoming
            .take_if(|incoming| incoming.saved_view.is_some())
            .map(|incoming| incoming.content.label)
    }

    fn is_incoming(&self, label: &str) -> bool {
        self.incoming
            .as_ref()
            .is_some_and(|incoming| incoming.content.label == label)
    }

    /// `None` when `label` is not the incoming webview: a repeated report (React runs effects
    /// twice in development) or a reload of a webview already shown.
    fn first_screen_rendered(&mut self, label: &str) -> Option<Promotion> {
        if !self.is_incoming(label) {
            return None;
        }
        let incoming = self.incoming.take()?;
        let previous = self
            .current
            .replace(incoming.content)
            .map(|content| content.label);
        Some(Promotion {
            previous,
            shown: incoming.shown,
            replacement: incoming.saved_view.is_some(),
        })
    }

    /// Forgets an incoming webview that failed to build. Its waiters are released.
    fn abandon(&mut self, label: &str) {
        if self.is_incoming(label) {
            self.incoming = None;
        }
    }
}

/// One receiver per content webview, keyed by its store. A receiver completes, with an error,
/// when WebKit deallocates the webview's `WKWebView`: its page is closed and it no longer holds
/// the store. Nothing is ever sent.
#[derive(Debug, Default)]
struct Releases(Vec<([u8; 16], oneshot::Receiver<()>)>);

impl Releases {
    /// Drops the receivers of webviews already released, so the list holds only live webviews.
    #[cfg(any(target_os = "macos", test))]
    fn track(&mut self, store: [u8; 16], released: oneshot::Receiver<()>) {
        self.0.retain_mut(|(_, receiver)| {
            !matches!(
                receiver.try_recv(),
                Err(oneshot::error::TryRecvError::Closed)
            )
        });
        self.0.push((store, released));
    }

    /// Stops tracking the webviews in `store` and resolves once each of them is released.
    fn take(&mut self, store: [u8; 16]) -> impl Future<Output = ()> + use<> {
        let (taken, kept): (Vec<_>, Vec<_>) = std::mem::take(&mut self.0)
            .into_iter()
            .partition(|(tracked, _)| *tracked == store);
        self.0 = kept;
        async move {
            for (_, receiver) in taken {
                // Completes with an error once the sender is dropped with the webview.
                let _ = receiver.await;
            }
        }
    }
}

/// What a close of the main window does. On macOS, hiding a full-screen window leaves it in full
/// screen, holding a Space of its own that AppKit still counts as a visible window, and showing it
/// again drops it straight back into that Space. So a close in full screen leaves full screen first
/// and hides once the exit has finished, as a close in a normal window does at once.
#[derive(Debug, Default)]
struct Closing {
    hide_after_exit: bool,
}

#[derive(Debug, PartialEq, Eq)]
enum CloseAction {
    Hide,
    ExitFullScreen,
    /// A close already waits for the full-screen exit to finish.
    Wait,
}

impl Closing {
    fn close_requested(&mut self, full_screen: bool) -> CloseAction {
        if self.hide_after_exit {
            return CloseAction::Wait;
        }
        if full_screen {
            self.hide_after_exit = true;
            return CloseAction::ExitFullScreen;
        }
        CloseAction::Hide
    }

    /// Whether the window hides now. False for an exit the user started (the green button,
    /// Ctrl+Cmd+F), or one a show has since kept on screen.
    #[cfg(any(target_os = "macos", test))]
    fn full_screen_exited(&mut self) -> bool {
        std::mem::take(&mut self.hide_after_exit)
    }

    /// A show (the Dock icon, an alert, a second launch) keeps the window on screen once its exit
    /// finishes.
    fn shown(&mut self) {
        self.hide_after_exit = false;
    }
}

/// Managed by the app; holds the content webviews' labels and stores, their release signals, and
/// the state of a close in progress.
#[derive(Default)]
pub struct MainWindowState {
    webviews: Mutex<ContentWebviews>,
    releases: Mutex<Releases>,
    closing: Mutex<Closing>,
}

fn content_webviews(app: &AppHandle) -> MutexGuard<'_, ContentWebviews> {
    app.state::<MainWindowState>()
        .inner()
        .webviews
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

fn releases(app: &AppHandle) -> MutexGuard<'_, Releases> {
    app.state::<MainWindowState>()
        .inner()
        .releases
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

fn closing(app: &AppHandle) -> MutexGuard<'_, Closing> {
    app.state::<MainWindowState>()
        .inner()
        .closing
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

/// Resolves once WebKit has released every content webview built so far in `store`, including
/// one still shown. A webview is released only after the last reference to its `WKWebView` is
/// gone, which includes every IPC request it started that is still waiting for its response, so a
/// command invoked from that webview cannot await this before it returns. Await it from a task the
/// command spawns. Webviews built in `store` after this call are not covered.
pub fn store_released(app: &AppHandle, store: [u8; 16]) -> impl Future<Output = ()> + use<> {
    releases(app).take(store)
}

/// Removes a webview data store, waiting up to about five seconds for the system to free it (see
/// `remove_store_when_free`). On Apple systems that is the WebKit data store, which WebKit refuses
/// to remove while any webview still holds it. Elsewhere it is the store's data folder
/// (`webview_data_dir`), where a folder that is already gone counts as removed, so a crash
/// between this and the account folder's delete does not fail the next launch's cleanup too.
///
/// The retry matters on Windows: WebView2 runs one browser process per user data folder and keeps
/// its files locked until that process exits, a moment after its last webview closes, so a delete
/// in that window fails with a sharing violation.
pub async fn remove_store(app: &AppHandle, store: [u8; 16]) -> tauri::Result<()> {
    let removed = try_remove_store(app, store).await;
    if let Err(error) = &removed {
        record_failure(WindowStep::RemoveStore, error);
    }
    removed
}

async fn try_remove_store(app: &AppHandle, store: [u8; 16]) -> tauri::Result<()> {
    if cfg!(target_vendor = "apple") {
        return remove_named_store(app, store).await;
    }
    let dir = webview_data_dir(&app.path().app_local_data_dir()?, store);
    remove_store_when_free(
        || {
            let result = remove_dir_if_present(&dir);
            async move { result }
        },
        STORE_REMOVAL_INTERVAL,
        STORE_REMOVAL_ATTEMPTS,
    )
    .await
    .map_err(tauri::Error::Io)
}

#[cfg(target_vendor = "apple")]
async fn remove_named_store(app: &AppHandle, store: [u8; 16]) -> tauri::Result<()> {
    remove_store_when_free(
        || app.remove_profile(store),
        STORE_REMOVAL_INTERVAL,
        STORE_REMOVAL_ATTEMPTS,
    )
    .await
}

#[cfg(not(target_vendor = "apple"))]
async fn remove_named_store(_app: &AppHandle, _store: [u8; 16]) -> tauri::Result<()> {
    unreachable!("only Apple systems keep named webview data stores")
}

/// How often, and how many times, `remove_store_when_free` tries: about five seconds in all.
const STORE_REMOVAL_INTERVAL: Duration = Duration::from_millis(50);
const STORE_REMOVAL_ATTEMPTS: u32 = 100;

/// Runs `remove` until it succeeds or `attempts` runs out, waiting `interval` between runs, and
/// returns the last result. The system frees a store a moment after the last webview using it is
/// released and refuses a removal until then, fails at once instead of waiting, and sends no event
/// when the store is free. Polling is the only way to wait for it. The first refusal arrives within
/// a millisecond of the release and the removal is accepted within about 300 ms. A store still
/// refused after the last attempt is left to the launch cleanup.
async fn remove_store_when_free<F, Fut, E>(
    mut remove: F,
    interval: Duration,
    attempts: u32,
) -> Result<(), E>
where
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<(), E>>,
{
    let mut result = remove().await;
    for _ in 1..attempts {
        if result.is_ok() {
            break;
        }
        tokio::time::sleep(interval).await;
        result = remove().await;
    }
    result
}

/// Clears the cookies, cache, and storage held in memory by the current content webview, off
/// Apple systems. On Linux, tauri-runtime-wry keeps each data directory's web context alive for the
/// app's life (tauri issue #14626), so deleting the folder alone could leave an erased account's
/// data in memory and bring it back if the same account signs in again before the app quits.
/// Apple systems remove the whole store instead. A failure is logged, not returned: the folder
/// delete still runs.
pub fn clear_content_data(app: &AppHandle) {
    if cfg!(target_vendor = "apple") {
        return;
    }
    let Some(webview) = current_content(app) else {
        return;
    };
    if let Err(error) = webview.clear_all_browsing_data() {
        record_failure(WindowStep::ClearBrowsingData, &error);
    }
}

/// The failure class of a Tauri error: a file system error, or anything else.
pub fn failure_kind(error: &tauri::Error) -> FailureKind {
    match error {
        tauri::Error::Io(_) => FailureKind::Io,
        _ => FailureKind::Other,
    }
}

fn record_failure(step: WindowStep, error: &tauri::Error) {
    diagnostics::record(DiagEvent::WindowFailed {
        step,
        kind: failure_kind(error),
    });
}

/// The window title. Debug builds name their kind so a `tauri dev` window and a bundled debug
/// app can be told apart; mock mode adds "mock". Release builds are plain "GitThreads".
fn window_title(debug_build: bool, dev_server: bool, mock_mode: bool) -> String {
    if !debug_build {
        return "GitThreads".to_owned();
    }
    let kind = if dev_server { "dev" } else { "debug" };
    if mock_mode {
        format!("GitThreads ({kind}, mock)")
    } else {
        format!("GitThreads ({kind})")
    }
}

/// The app's one native window. `None` only before `open_main_window` runs in `setup`.
pub fn main_window(app: &AppHandle) -> Option<Window> {
    app.get_window(MAIN_WINDOW)
}

/// Builds the main window and its first content webview, both hidden until the first screen has
/// rendered. Runs in `setup`, on the main thread.
pub fn open_main_window(app: &AppHandle, store: [u8; 16], mock_mode: bool) -> tauri::Result<()> {
    WindowBuilder::new(app, MAIN_WINDOW)
        .title(window_title(
            cfg!(debug_assertions),
            tauri::is_dev(),
            mock_mode,
        ))
        .inner_size(1200.0, 800.0)
        .min_inner_size(MIN_SIZE.width, MIN_SIZE.height)
        .visible(false)
        .build()?;
    #[cfg(target_os = "macos")]
    hide_after_full_screen_exit(app)?;
    let Request::Build { content, .. } = content_webviews(app).request(store) else {
        unreachable!("the launch webview is the first content webview");
    };
    build_content(app, &content)
}

/// Hides the main window when it finishes leaving full screen for a close. tao reports no
/// full-screen change, so this observes AppKit's `NSWindowDidExitFullScreenNotification` for the
/// window, which AppKit posts on the main thread once the exit animation has ended.
#[cfg(target_os = "macos")]
fn hide_after_full_screen_exit(app: &AppHandle) -> tauri::Result<()> {
    use objc2_app_kit::NSWindowDidExitFullScreenNotification;
    use objc2_foundation::{NSNotification, NSNotificationCenter};

    let window = main_window(app).expect("the main window is built before its observer");
    let ns_window = window.ns_window()?;
    let handle = app.clone();
    let block = block2::RcBlock::new(move |_: std::ptr::NonNull<NSNotification>| {
        if closing(&handle).full_screen_exited() {
            let window = main_window(&handle).expect("the main window lives as long as the app");
            hide(&window);
        }
    });
    // SAFETY: `ns_window` is the main window's NSWindow, which lives as long as the app, and the
    // block runs on the main thread because AppKit posts window notifications there and no queue
    // is given.
    unsafe {
        let object: &objc2::runtime::AnyObject = &*ns_window.cast();
        // The center keeps the registration for the app's life; the returned token is needed
        // only to remove it.
        let _registration = NSNotificationCenter::defaultCenter()
            .addObserverForName_object_queue_usingBlock(
                Some(NSWindowDidExitFullScreenNotification),
                Some(object),
                None,
                &block,
            );
    }
    Ok(())
}

/// Moves the main window to a content webview in `store`, and returns once that webview is shown
/// and the previous one is closed. Returns at once when the current webview already uses `store`
/// and nothing is incoming; while a replacement is incoming, once it is shown or given up. The
/// caller must hold no lock the new webview's first screen needs (the session, the
/// database).
pub async fn switch_main_window(app: &AppHandle, store: [u8; 16]) {
    let request = content_webviews(app).request(store);
    let (content, shown) = match request {
        Request::Stay => return,
        Request::Wait(shown) => {
            // An error means that webview was given up: a later switch discarded it, it failed to
            // build, or it was a replacement canceled by focus. A later switch takes over from
            // this one, and a replacement leaves the current webview, already in `store`. Either
            // way this one is done.
            let _ = shown.await;
            return;
        }
        Request::Build {
            content,
            discard,
            shown,
        } => {
            if let Some(discarded) = discard.and_then(|label| app.get_webview(&label)) {
                let _ = discarded.close();
            }
            (content, shown)
        }
    };
    // Building on the main thread runs `add_child` and the reorder in one turn of the run loop,
    // so AppKit never draws the new, empty webview above the current one.
    let (built_sender, built) = oneshot::channel();
    let built_content = content.clone();
    let handle = app.clone();
    let dispatched = app.run_on_main_thread(move || {
        let _ = built_sender.send(build_content(&handle, &built_content));
    });
    let result = match dispatched {
        Ok(()) => built
            .await
            .expect("the main thread runs every task it accepts"),
        Err(error) => Err(error),
    };
    if let Err(error) = result {
        // The current webview stays and keeps working in its store; the session change still
        // reaches it through `session-changed`.
        record_failure(WindowStep::BuildWebview, &error);
        content_webviews(app).abandon(&content.label);
        return;
    }
    // An error means a later switch replaced this webview before it rendered.
    let _ = shown.await;
}

/// Adds the content webview behind every other webview in the main window, filling it. Must run
/// on the main thread: there `add_child` and `with_webview` run at once, in the same turn.
fn build_content(app: &AppHandle, content: &Content) -> tauri::Result<()> {
    let window = main_window(app).expect("the main window exists before any content webview");
    let size = window.inner_size()?;
    // Not focused: wry activates the app for a visible, focused webview, which would bring the app
    // in front of the browser when a device sign-in finishes there.
    let builder = WebviewBuilder::new(&content.label, WebviewUrl::default()).focused(false);
    // On Apple systems each store is a named WKWebsiteDataStore. Elsewhere each store gets a folder
    // of its own. A profile there would be a WebView2 profile on Windows, inside a new folder, so
    // the store's existing data would be left behind.
    let builder = if cfg!(target_vendor = "apple") {
        builder.profile_identifier(content.store)
    } else {
        let dir = webview_data_dir(&app.path().app_local_data_dir()?, content.store);
        create_private_dir(&dir).map_err(tauri::Error::Io)?;
        builder.data_directory(dir)
    };
    // Off macOS nothing else resizes a child webview, so Tauri follows the window's resize events.
    // On macOS the autoresizing mask below does it, and the two would fight.
    let builder = if cfg!(target_os = "macos") {
        builder
    } else {
        builder.auto_resize()
    };
    let webview = window.add_child(builder, PhysicalPosition::new(0, 0), size)?;
    #[cfg(target_os = "macos")]
    let (release_sender, released) = oneshot::channel::<()>();
    #[cfg(target_os = "macos")]
    webview.with_webview(move |platform| {
        use objc2_app_kit::{NSAutoresizingMaskOptions, NSWindowOrderingMode};
        // SAFETY: on macOS `inner()` is the webview's WKWebView, and `with_webview` runs on the
        // main thread.
        unsafe {
            let view: &objc2_web_kit::WKWebView = &*platform.inner().cast();
            // AppKit keeps the view filling the window through live resize and full screen. wry
            // pins a child webview to a fixed frame, and Tauri's `auto_resize` follows window
            // events after the fact.
            view.setAutoresizingMask(
                NSAutoresizingMaskOptions::ViewWidthSizable
                    | NSAutoresizingMaskOptions::ViewHeightSizable,
            );
            // wry adds a child webview on top. Behind the current one it renders unseen, and
            // closing the current one reveals it already drawn.
            let superview = view
                .superview()
                .expect("a child webview sits in the window's content view");
            superview.addSubview_positioned_relativeTo(view, NSWindowOrderingMode::Below, None);
            signal_release(view.as_ref(), release_sender);
        }
    })?;
    #[cfg(target_os = "macos")]
    releases(app).track(content.store, released);
    // On macOS the app-wide `on_web_content_process_terminate` hook covers this. Elsewhere a hook
    // that fails to register leaves the webview working without it.
    #[cfg(not(target_os = "macos"))]
    let _ = webview.with_webview(diagnostics::memory::watch_web_process);
    // A store change runs off the main thread, so it can discard this webview before `add_child`
    // has added it, and then finds nothing to close.
    let wanted = content_webviews(app).is_incoming(&content.label);
    if !wanted {
        let _ = webview.close();
    }
    Ok(())
}

/// Starts replacing `caller`, the current content webview, with a new one in the same store, which
/// reads `view` with `saved_view`. Does nothing while the main window has focus, while any webview
/// is incoming, or when `caller` is not the current webview. Must run on the main thread.
pub fn replace_webview(caller: &Webview, view: String) -> tauri::Result<()> {
    let app = caller.app_handle();
    let window = main_window(app).expect("the main window exists before any content webview");
    if window.is_focused()? {
        return Ok(());
    }
    let content = content_webviews(app).replace(caller.label(), view);
    let Some(content) = content else {
        return Ok(());
    };
    if let Err(error) = build_content(app, &content) {
        record_failure(WindowStep::BuildWebview, &error);
        content_webviews(app).abandon(&content.label);
    }
    Ok(())
}

/// Zooms the calling webview, and scales the window's smallest size with it so the page keeps the
/// room its layout needs. A window that is now too small grows and stays on its screen. Must run on
/// the main thread.
pub fn set_zoom(webview: &Webview, percent: u32) -> tauri::Result<()> {
    let zoom = f64::from(percent.clamp(*ZOOM_PERCENT.start(), *ZOOM_PERCENT.end())) / 100.0;
    webview.set_zoom(zoom)?;
    let window =
        main_window(webview.app_handle()).expect("the main window exists before any webview");
    // A window still hidden at launch is on no screen yet.
    let monitor = match window.current_monitor()? {
        Some(monitor) => Some(monitor),
        None => window.primary_monitor()?,
    };
    let Some(monitor) = monitor else {
        return window.set_min_size(Some(scaled(MIN_SIZE, zoom)));
    };
    let inner = window.inner_size()?;
    let outer = window.outer_size()?;
    let frame = PhysicalSize::new(
        outer.width.saturating_sub(inner.width),
        outer.height.saturating_sub(inner.height),
    );
    let min = min_inner_size(zoom, monitor.scale_factor(), *monitor.work_area(), frame);
    window.set_min_size(Some(min))?;
    let grown = PhysicalSize::new(inner.width.max(min.width), inner.height.max(min.height));
    if grown != inner {
        let outer = PhysicalSize::new(grown.width + frame.width, grown.height + frame.height);
        window.set_position(kept_on_screen(
            window.outer_position()?,
            outer,
            *monitor.work_area(),
        ))?;
    }
    Ok(())
}

fn scaled(size: LogicalSize<f64>, zoom: f64) -> LogicalSize<f64> {
    LogicalSize::new(size.width * zoom, size.height * zoom)
}

/// The window's smallest content size at `zoom`, but never larger than the screen has room for.
/// `frame` is what the title bar and borders add.
fn min_inner_size(
    zoom: f64,
    scale_factor: f64,
    work_area: PhysicalRect<i32, u32>,
    frame: PhysicalSize<u32>,
) -> PhysicalSize<u32> {
    let wanted: PhysicalSize<u32> = scaled(MIN_SIZE, zoom).to_physical(scale_factor);
    PhysicalSize::new(
        wanted
            .width
            .min(work_area.size.width.saturating_sub(frame.width)),
        wanted
            .height
            .min(work_area.size.height.saturating_sub(frame.height)),
    )
}

/// The position nearest to `position` where a window of `size` ends inside `work_area`. A window
/// larger than the area starts at its top left.
fn kept_on_screen(
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
    work_area: PhysicalRect<i32, u32>,
) -> PhysicalPosition<i32> {
    let nearest = |start: i32, length: u32, area_start: i32, area_length: u32| {
        let last = area_start.saturating_add_unsigned(area_length.saturating_sub(length));
        start.clamp(area_start, last)
    };
    PhysicalPosition::new(
        nearest(
            position.x,
            size.width,
            work_area.position.x,
            work_area.size.width,
        ),
        nearest(
            position.y,
            size.height,
            work_area.position.y,
            work_area.size.height,
        ),
    )
}

/// The view saved for `webview`, when it is the incoming replacement. `webview` is the calling
/// webview, so a page cannot name another one. Reading it keeps it, because React runs effects
/// twice in development.
pub fn saved_view(webview: &Webview) -> Option<String> {
    content_webviews(webview.app_handle()).saved_view(webview.label())
}

/// Keeps the current page: the user is back before its replacement showed.
fn cancel_replacement(app: &AppHandle) {
    let label = content_webviews(app).cancel_replacement();
    if let Some(webview) = label.and_then(|label| app.get_webview(&label)) {
        let _ = webview.close();
    }
}

/// The content webview shown in the main window, if any.
pub fn current_content(app: &AppHandle) -> Option<Webview> {
    let label = content_webviews(app)
        .current
        .as_ref()
        .map(|content| content.label.clone())?;
    app.get_webview(&label)
}

/// Whether a content webview is loading, to replace the current one.
pub fn is_loading_content(app: &AppHandle) -> bool {
    content_webviews(app).incoming.is_some()
}

/// Open content webviews. More than one outside a switch or a replacement points at a webview that
/// was never closed.
pub fn content_webview_count(app: &AppHandle) -> u32 {
    let count = app
        .webviews()
        .keys()
        .filter(|label| label.starts_with(CONTENT_LABEL_PREFIX))
        .count();
    u32::try_from(count).unwrap_or(u32::MAX)
}

/// Drops `sender` when `object` is deallocated. The sender lives in a block attached to the object
/// as an associated object, which the Objective-C runtime releases once the object's own
/// `dealloc` has run. For a `WKWebView`, that is where WebKit closes the page.
#[cfg(target_os = "macos")]
fn signal_release(object: &objc2::runtime::AnyObject, sender: oneshot::Sender<()>) {
    static RELEASE_KEY: u8 = 0;
    let block = block2::RcBlock::new(move || {
        let _ = &sender;
    });
    // SAFETY: a heap block is an Objective-C object, and the runtime retains it for as long as the
    // object lives. The key is a unique static address.
    unsafe {
        objc2::ffi::objc_setAssociatedObject(
            std::ptr::from_ref(object).cast_mut(),
            std::ptr::from_ref(&RELEASE_KEY).cast(),
            block2::RcBlock::as_ptr(&block).cast(),
            objc2::ffi::OBJC_ASSOCIATION_RETAIN,
        );
    }
}

/// Called on the main thread when a content webview's UI reports its first screen rendered.
/// `webview` is the calling webview, so a page cannot name another one.
pub fn first_screen_rendered(webview: &Webview) -> tauri::Result<()> {
    let app = webview.app_handle();
    let Some(Promotion {
        previous,
        shown,
        replacement,
    }) = content_webviews(app).first_screen_rendered(webview.label())
    else {
        return Ok(());
    };
    match previous {
        Some(previous) => {
            // On the main thread `close()` removes the webview from the window and from the
            // app at once, so no later event reaches its page.
            app.get_webview(&previous)
                .expect("the current content webview exists until it is replaced")
                .close()?;
        }
        None => {
            let window = main_window(app).expect("the main window exists before any content");
            show(&window);
        }
    }
    // Makes the new page the window's first responder, so the keyboard reaches it. It does not
    // activate the app.
    webview.set_focus()?;
    if replacement {
        webview_replacement::replacement_shown(app, webview.label());
    }
    for sender in shown {
        // An error means the caller stopped waiting.
        let _ = sender.send(());
    }
    Ok(())
}

/// Hides the window and tells the page, which gets no native event for a hide by the app.
fn hide(window: &Window) {
    let _ = window.hide();
    webview_replacement::closed_changed(window.app_handle(), true);
    let _ = window
        .app_handle()
        .emit(WINDOW_VISIBILITY_EVENT, WindowVisibility { visible: false });
}

fn show(window: &Window) {
    closing(window.app_handle()).shown();
    let _ = window.unminimize();
    let _ = window.show();
    webview_replacement::closed_changed(window.app_handle(), false);
    let _ = window
        .app_handle()
        .emit(WINDOW_VISIBILITY_EVENT, WindowVisibility { visible: true });
    let _ = window.set_focus();
}

pub fn show_main(app: &AppHandle) {
    if let Some(window) = main_window(app) {
        show(&window);
    }
}

pub fn on_window_event(window: &Window, event: &WindowEvent) {
    if window.label() != MAIN_WINDOW {
        return;
    }
    match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            // Only macOS gives a window its own Space in full screen and signals the exit.
            let full_screen = cfg!(target_os = "macos")
                && window
                    .is_fullscreen()
                    .expect("the main window answers while it handles its own event");
            let action = closing(window.app_handle()).close_requested(full_screen);
            match action {
                CloseAction::Hide => hide(window),
                CloseAction::ExitFullScreen => {
                    let _ = window.set_fullscreen(false);
                }
                CloseAction::Wait => {}
            }
        }
        &WindowEvent::Focused(focused) => {
            webview_replacement::focus_changed(window.app_handle(), focused);
            if focused {
                cancel_replacement(window.app_handle());
                check_on_focus(window.app_handle());
            }
        }
        _ => {}
    }
}

pub fn on_run_event(app: &AppHandle, event: &RunEvent) {
    #[cfg(target_os = "macos")]
    if let RunEvent::Reopen { .. } = event {
        show_main(app);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, event);
}

fn check_on_focus(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let check = focused(
        &state.screen_locked,
        &mut LAST_FOCUS_CHECK
            .lock()
            .unwrap_or_else(PoisonError::into_inner),
        Instant::now(),
    );
    if check {
        state.send_sync(SyncCommand::CheckNow);
    }
}

/// Takes a focus of the main window, and returns whether it sends a check. A window takes focus
/// only on an unlocked screen, so every focus clears the lock, also inside the interval between
/// checks. A missed unlock message then can't stop scheduled fetches for good.
fn focused(
    screen_locked: &watch::Sender<bool>,
    last_check: &mut Option<Instant>,
    now: Instant,
) -> bool {
    screen_lock::set(screen_locked, false);
    if !should_check_on_focus(*last_check, now, FOCUS_CHECK_INTERVAL) {
        return false;
    }
    *last_check = Some(now);
    true
}

fn should_check_on_focus(last: Option<Instant>, now: Instant, min_gap: Duration) -> bool {
    last.is_none_or(|last| now.saturating_duration_since(last) >= min_gap)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dto::{Account, SessionStatus};
    use std::io;

    #[test]
    fn should_name_the_build_kind_in_debug_titles_only() {
        for (debug, dev, mock, title) in [
            (true, true, false, "GitThreads (dev)"),
            (true, true, true, "GitThreads (dev, mock)"),
            (true, false, false, "GitThreads (debug)"),
            (true, false, true, "GitThreads (debug, mock)"),
            (false, false, false, "GitThreads"),
        ] {
            assert_eq!(window_title(debug, dev, mock), title);
        }
    }

    const LAPTOP: PhysicalRect<i32, u32> = PhysicalRect {
        position: PhysicalPosition::new(0, 50),
        size: PhysicalSize::new(2880, 1700),
    };

    #[test]
    fn should_scale_the_smallest_window_with_zoom_up_to_the_screen_size() {
        let frame = PhysicalSize::new(0, 56);
        for (zoom, expected) in [
            (0.8, PhysicalSize::new(1619, 768)),
            (1.0, PhysicalSize::new(2024, 960)),
            (1.25, PhysicalSize::new(2530, 1200)),
            // 150% needs 3036 pixels, and the screen has 2880.
            (1.5, PhysicalSize::new(2880, 1440)),
        ] {
            assert_eq!(min_inner_size(zoom, 2.0, LAPTOP, frame), expected);
        }
    }

    #[test]
    fn should_move_a_grown_window_only_as_far_as_its_screen_needs() {
        let size = PhysicalSize::new(2400, 1200);
        for (from, to) in [
            ((100, 100), (100, 100)),
            ((900, 100), (480, 100)),
            ((100, 900), (100, 550)),
            ((-300, 0), (0, 50)),
        ] {
            let position = PhysicalPosition::new(from.0, from.1);
            assert_eq!(
                kept_on_screen(position, size, LAPTOP),
                PhysicalPosition::new(to.0, to.1)
            );
        }
        // A screen to the left of the main one has negative coordinates.
        let left = PhysicalRect {
            position: PhysicalPosition::new(-2880, 0),
            ..LAPTOP
        };
        assert_eq!(
            kept_on_screen(PhysicalPosition::new(-1000, 100), size, left),
            PhysicalPosition::new(-2400, 100)
        );
    }

    const A: [u8; 16] = [1; 16];
    const B: [u8; 16] = [2; 16];
    const C: [u8; 16] = [3; 16];

    fn build(request: Request) -> (String, Option<String>, oneshot::Receiver<()>) {
        match request {
            Request::Build {
                content,
                discard,
                shown,
            } => (content.label, discard, shown),
            other => panic!("expected a build, got {other:?}"),
        }
    }

    fn release(promotion: Promotion) {
        for sender in promotion.shown {
            sender.send(()).unwrap();
        }
    }

    /// A state whose current webview `content-0` runs in `store`.
    fn launched(store: [u8; 16]) -> ContentWebviews {
        let mut webviews = ContentWebviews::default();
        let (_, _, _shown) = build(webviews.request(store));
        webviews.first_screen_rendered("content-0").unwrap();
        webviews
    }

    #[test]
    fn should_build_the_launch_webview_as_content_0() {
        let mut webviews = ContentWebviews::default();
        let (label, discard, mut shown) = build(webviews.request(A));
        assert_eq!(label, "content-0");
        assert_eq!(discard, None);
        let promotion = webviews.first_screen_rendered("content-0").unwrap();
        assert_eq!(promotion.previous, None);
        release(promotion);
        assert!(shown.try_recv().is_ok());
        assert_eq!(webviews.current.unwrap().label, "content-0");
    }

    #[test]
    fn should_stay_when_the_current_webview_uses_the_store() {
        let mut webviews = launched(A);
        assert!(matches!(webviews.request(A), Request::Stay));
        assert!(webviews.incoming.is_none());
    }

    #[test]
    fn should_build_the_next_label_for_another_store_and_replace_the_current_webview() {
        let mut webviews = launched(A);
        let (label, discard, mut shown) = build(webviews.request(B));
        assert_eq!(label, "content-1");
        assert_eq!(discard, None);
        assert_eq!(webviews.current.as_ref().unwrap().label, "content-0");

        let promotion = webviews.first_screen_rendered("content-1").unwrap();
        assert_eq!(promotion.previous.as_deref(), Some("content-0"));
        assert!(!promotion.replacement);
        assert_eq!(
            webviews.current,
            Some(Content {
                label: "content-1".into(),
                store: B
            })
        );
        release(promotion);
        assert!(shown.try_recv().is_ok());
    }

    #[test]
    fn should_ignore_a_repeated_or_foreign_first_screen_report() {
        let mut webviews = launched(A);
        assert!(webviews.first_screen_rendered("content-0").is_none());
        let (_, _, _shown) = build(webviews.request(B));
        assert!(webviews.first_screen_rendered("content-0").is_none());
        assert!(webviews.first_screen_rendered("content-7").is_none());
        assert!(webviews.first_screen_rendered("content-1").is_some());
        assert!(webviews.first_screen_rendered("content-1").is_none());
    }

    #[test]
    fn should_wait_on_the_incoming_webview_when_it_already_uses_the_store() {
        let mut webviews = launched(A);
        let (_, _, mut building) = build(webviews.request(B));
        let Request::Wait(mut waiting) = webviews.request(B) else {
            panic!("expected to wait on the incoming webview");
        };
        release(webviews.first_screen_rendered("content-1").unwrap());
        assert!(building.try_recv().is_ok());
        assert!(waiting.try_recv().is_ok());
    }

    #[test]
    fn should_discard_an_incoming_webview_for_another_store() {
        let mut webviews = launched(A);
        let (_, _, mut first) = build(webviews.request(B));
        let (label, discard, _shown) = build(webviews.request(C));
        assert_eq!(label, "content-2");
        assert_eq!(discard.as_deref(), Some("content-1"));
        assert!(first.try_recv().is_err(), "the replaced switch is released");
        let promotion = webviews.first_screen_rendered("content-2").unwrap();
        assert_eq!(promotion.previous.as_deref(), Some("content-0"));
    }

    #[test]
    fn should_switch_back_while_the_incoming_webview_loads() {
        let mut webviews = launched(A);
        let (_, _, _first) = build(webviews.request(B));
        let (label, discard, _shown) = build(webviews.request(A));
        assert_eq!(label, "content-2");
        assert_eq!(discard.as_deref(), Some("content-1"));
    }

    #[test]
    fn should_release_waiters_when_the_incoming_webview_is_abandoned() {
        let mut webviews = launched(A);
        let (label, _, mut shown) = build(webviews.request(B));
        webviews.abandon(&label);
        assert!(webviews.incoming.is_none());
        assert!(shown.try_recv().is_err());
        assert!(matches!(webviews.request(A), Request::Stay));
    }

    const VIEW: &str = r#"{"search":"secret words"}"#;

    /// Starts replacing the current webview `content-0`, and returns the new label.
    fn replacing(webviews: &mut ContentWebviews) -> String {
        webviews.replace("content-0", VIEW.into()).unwrap().label
    }

    #[test]
    fn should_replace_the_current_webview_with_the_next_label_in_the_same_store() {
        let mut webviews = launched(A);
        let next = Content {
            label: "content-1".into(),
            store: A,
        };
        assert_eq!(
            webviews.replace("content-0", VIEW.into()),
            Some(next.clone())
        );
        assert_eq!(webviews.current.as_ref().unwrap().label, "content-0");

        let promotion = webviews.first_screen_rendered("content-1").unwrap();
        assert_eq!(promotion.previous.as_deref(), Some("content-0"));
        assert!(promotion.replacement);
        assert_eq!(webviews.current, Some(next));
    }

    #[test]
    fn should_discard_a_replacement_and_its_view_for_an_account_change() {
        let mut webviews = launched(A);
        let replacement = replacing(&mut webviews);
        let (label, discard, _shown) = build(webviews.request(B));
        assert_eq!(discard.as_deref(), Some(replacement.as_str()));
        assert_eq!(webviews.saved_view(&replacement), None);
        assert_eq!(webviews.saved_view(&label), None);
        assert!(webviews.first_screen_rendered(&replacement).is_none());
        let promotion = webviews.first_screen_rendered(&label).unwrap();
        assert_eq!(promotion.previous.as_deref(), Some("content-0"));
        assert_eq!(webviews.current.unwrap().store, B);
    }

    #[test]
    fn should_refuse_a_replacement() {
        let loading = |store| {
            let mut webviews = launched(A);
            let _ = webviews.request(store);
            webviews
        };
        let mut replaced = launched(A);
        let label = replacing(&mut replaced);
        replaced.first_screen_rendered(&label).unwrap();
        let mut already = launched(A);
        replacing(&mut already);

        for (case, mut webviews) in [
            ("during an account change", loading(B)),
            ("during another replacement", already),
            ("from a page already replaced", replaced),
        ] {
            assert_eq!(webviews.replace("content-0", VIEW.into()), None, "{case}");
        }
    }

    #[test]
    fn should_show_the_saved_view_only_to_the_incoming_replacement() {
        let mut webviews = launched(A);
        let label = replacing(&mut webviews);
        assert_eq!(webviews.saved_view("content-0"), None);
        assert_eq!(webviews.saved_view("content-7"), None);
        assert_eq!(webviews.saved_view(&label).as_deref(), Some(VIEW));
        assert_eq!(webviews.saved_view(&label).as_deref(), Some(VIEW));
        assert!(!format!("{webviews:?}").contains("secret words"));

        webviews.first_screen_rendered(&label).unwrap();
        assert_eq!(webviews.saved_view(&label), None);
    }

    #[test]
    fn should_cancel_a_replacement_on_focus_and_release_its_waiters() {
        let mut webviews = launched(A);
        let label = replacing(&mut webviews);
        let Request::Wait(mut waiting) = webviews.request(A) else {
            panic!("expected to wait on the replacement");
        };
        assert_eq!(webviews.cancel_replacement(), Some(label.clone()));
        assert_eq!(
            waiting.try_recv(),
            Err(oneshot::error::TryRecvError::Closed)
        );
        assert_eq!(webviews.saved_view(&label), None);
        assert!(webviews.first_screen_rendered(&label).is_none());
        assert_eq!(webviews.current.unwrap().label, "content-0");
    }

    #[test]
    fn should_not_cancel_an_account_change_on_focus() {
        let mut webviews = launched(A);
        let (label, _, _shown) = build(webviews.request(B));
        assert_eq!(webviews.cancel_replacement(), None);
        assert!(webviews.first_screen_rendered(&label).is_some());
    }

    fn is_ready(future: impl Future<Output = ()>) -> bool {
        let mut future = std::pin::pin!(future);
        let mut context = std::task::Context::from_waker(std::task::Waker::noop());
        future.as_mut().poll(&mut context).is_ready()
    }

    #[test]
    fn should_resolve_a_store_release_once_every_webview_in_the_store_is_released() {
        let mut releases = Releases::default();
        let (first_sender, first) = oneshot::channel::<()>();
        let (second_sender, second) = oneshot::channel::<()>();
        let (_other_sender, other) = oneshot::channel::<()>();
        releases.track(A, first);
        releases.track(B, other);
        releases.track(A, second);
        let mut released = Box::pin(releases.take(A));
        drop(first_sender);
        assert!(!is_ready(released.as_mut()));
        drop(second_sender);
        assert!(is_ready(released));
        assert!(is_ready(releases.take(A)), "store A is no longer tracked");
        assert!(
            !is_ready(releases.take(B)),
            "store B's webview is still live"
        );
    }

    async fn removal_refused_times(
        refusals: u32,
        attempts: u32,
    ) -> (Result<(), &'static str>, u32) {
        let calls = std::cell::Cell::new(0);
        let result = remove_store_when_free(
            || {
                calls.set(calls.get() + 1);
                let refused = calls.get() <= refusals;
                async move { if refused { Err("in use") } else { Ok(()) } }
            },
            Duration::from_millis(1),
            attempts,
        )
        .await;
        (result, calls.get())
    }

    async fn remove_dir_when_free(dir: &std::path::Path) -> io::Result<()> {
        remove_store_when_free(
            || {
                let result = remove_dir_if_present(dir);
                async move { result }
            },
            Duration::from_millis(1),
            3,
        )
        .await
    }

    #[tokio::test]
    async fn should_remove_a_store_folder_that_is_present() {
        let temp = tempfile::TempDir::new().unwrap();
        let dir = temp.path().join("webview").join("store");
        std::fs::create_dir_all(dir.join("EBWebView")).unwrap();
        std::fs::write(dir.join("EBWebView").join("Cookies"), "x").unwrap();
        assert!(remove_dir_when_free(&dir).await.is_ok());
        assert!(!dir.exists());
    }

    #[tokio::test]
    async fn should_treat_a_missing_store_folder_as_removed() {
        let temp = tempfile::TempDir::new().unwrap();
        assert!(
            remove_dir_when_free(&temp.path().join("missing"))
                .await
                .is_ok()
        );
    }

    #[tokio::test]
    async fn should_remove_a_store_at_once_when_it_is_free() {
        assert_eq!(removal_refused_times(0, 5).await, (Ok(()), 1));
    }

    #[tokio::test]
    async fn should_retry_a_refused_store_removal_until_it_succeeds() {
        assert_eq!(removal_refused_times(2, 5).await, (Ok(()), 3));
    }

    #[tokio::test]
    async fn should_report_the_refusal_once_the_attempts_run_out() {
        assert_eq!(removal_refused_times(10, 3).await, (Err("in use"), 3));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn should_drop_the_release_sender_only_when_the_object_is_deallocated() {
        let object = objc2::runtime::NSObject::new();
        let (sender, mut released) = oneshot::channel::<()>();
        signal_release(object.as_ref(), sender);
        assert_eq!(
            released.try_recv(),
            Err(oneshot::error::TryRecvError::Empty)
        );
        drop(object);
        assert_eq!(
            released.try_recv(),
            Err(oneshot::error::TryRecvError::Closed)
        );
    }

    #[test]
    fn should_not_keep_growing_while_released_webviews_are_replaced() {
        let mut releases = Releases::default();
        for _ in 0..50 {
            let (released_sender, released) = oneshot::channel::<()>();
            releases.track(A, released);
            drop(released_sender);
        }
        assert_eq!(releases.0.len(), 1);
    }

    #[test]
    fn should_pick_the_held_account_store_for_a_session() {
        let account = Account {
            id: 7,
            login: "mockuser".into(),
            avatar_url: String::new(),
        };
        let session = |status, account: Option<Account>| Session {
            status,
            account,
            auth_method: None,
            token_expires_at: None,
            mock_mode: true,
        };
        let account_store = webview_store_id(true, Some(7));
        assert_eq!(
            store_for(&session(SessionStatus::SignedIn, Some(account.clone()))),
            account_store
        );
        assert_eq!(
            store_for(&session(SessionStatus::TokenInvalid, Some(account))),
            account_store
        );
        assert_eq!(
            store_for(&Session::signed_out(true)),
            webview_store_id(true, None)
        );
    }

    #[test]
    fn should_allow_only_the_app_origin_for_navigation() {
        let allowed = ["tauri://localhost/", "http://tauri.localhost/index.html"];
        for url in allowed {
            assert!(is_app_url(&url.parse().unwrap(), false), "{url}");
        }
        let blocked = [
            "https://github.com/",
            "https://tauri.localhost.evil.example/",
            "tauri://evil/",
            "http://localhost:8080/",
            "file:///etc/passwd",
            "data:text/html,x",
        ];
        for url in blocked {
            assert!(!is_app_url(&url.parse().unwrap(), true), "{url}");
        }
    }

    #[test]
    fn should_allow_the_dev_server_only_in_debug() {
        let dev: tauri::Url = "http://localhost:1420/".parse().unwrap();
        assert!(is_app_url(&dev, true));
        assert!(!is_app_url(&dev, false));
    }

    #[test]
    fn should_hide_at_once_on_a_close_in_a_normal_window() {
        let mut closing = Closing::default();
        assert_eq!(closing.close_requested(false), CloseAction::Hide);
        assert!(!closing.full_screen_exited());
    }

    #[test]
    fn should_leave_full_screen_first_and_hide_once_the_exit_finishes() {
        let mut closing = Closing::default();
        assert_eq!(closing.close_requested(true), CloseAction::ExitFullScreen);
        assert!(closing.full_screen_exited());
        assert!(!closing.full_screen_exited(), "the hide happens once");
    }

    #[test]
    fn should_stay_on_screen_after_a_full_screen_exit_the_user_started() {
        let mut closing = Closing::default();
        assert!(!closing.full_screen_exited());
    }

    #[test]
    fn should_keep_the_window_on_screen_when_shown_during_the_exit() {
        let mut closing = Closing::default();
        closing.close_requested(true);
        closing.shown();
        assert!(!closing.full_screen_exited());
    }

    #[test]
    fn should_wait_on_a_second_close_during_the_exit() {
        let mut closing = Closing::default();
        closing.close_requested(true);
        assert_eq!(closing.close_requested(false), CloseAction::Wait);
        assert!(closing.full_screen_exited());
        assert_eq!(closing.close_requested(false), CloseAction::Hide);
    }

    #[test]
    fn should_clear_a_missed_unlock_on_focus_even_inside_the_interval() {
        let screen_locked = watch::Sender::new(false);
        let mut last_check = None;
        let now = Instant::now();
        assert!(focused(&screen_locked, &mut last_check, now));

        screen_locked.send_replace(true);
        let soon = now + Duration::from_secs(1);
        assert!(!focused(&screen_locked, &mut last_check, soon));

        assert!(!*screen_locked.borrow());
    }

    #[test]
    fn should_check_on_first_focus() {
        assert!(should_check_on_focus(
            None,
            Instant::now(),
            FOCUS_CHECK_INTERVAL
        ));
    }

    #[test]
    fn should_skip_focus_inside_interval() {
        let start = Instant::now();
        let now = start + Duration::from_secs(59);
        assert!(!should_check_on_focus(
            Some(start),
            now,
            FOCUS_CHECK_INTERVAL
        ));
    }

    #[test]
    fn should_check_focus_after_interval() {
        let start = Instant::now();
        let now = start + Duration::from_secs(60);
        assert!(should_check_on_focus(
            Some(start),
            now,
            FOCUS_CHECK_INTERVAL
        ));
    }
}
