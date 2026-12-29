//! Memory readings for the diagnostic log. Every 30 seconds the app samples its own memory and the
//! UI's (the web content process that renders the window), and writes `memory.changed` only when
//! a number has grown by a quarter, or the UI's has fallen to half, since the last line. Each number
//! uses the measure the system's own monitor shows: the physical footprint on macOS (Activity
//! Monitor), private bytes on Windows (Task Manager), and the proportional set size on Linux.
//! WebKitGTK gives no way to find its UI process, so Linux logs the app's number only.
//! On macOS a line also says how much of the UI's memory is drawings, and how often content crossed
//! the height that makes WebKit keep an old one.

use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use tauri::{AppHandle, Manager};

use super::event::{Drawings, MaybeMb, WebviewEndReason};
use super::{DiagEvent, record};
use crate::state::{AppState, lock_db};
use crate::webview_replacement;
use crate::window;

const SAMPLE_INTERVAL: Duration = Duration::from_secs(30);
const BYTES_PER_MB: u64 = 1024 * 1024;

static GROWTH: Mutex<Growth> = Mutex::new(Growth::new());
static HEIGHT_CROSSINGS: Mutex<HeightCrossings> = Mutex::new(HeightCrossings::new());

/// The UI's memory, and the process it came from. A new process starts its own growth baseline.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UiSample {
    pub process: u32,
    pub mb: u32,
}

/// One reading. A number is `None` when the system refused it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Sample {
    pub app_mb: Option<u32>,
    pub ui: Option<UiSample>,
}

/// The numbers a `memory.changed` line carries.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Logged {
    pub app_mb: u32,
    pub ui_mb: Option<u32>,
}

/// Decides which samples are written: the first with an app number, then any where a number
/// reaches 1.25 times the value last written for it, or the UI's falls to half of its own. A line
/// for a fall lowers the UI's baseline, so the log shows whether memory comes back down after a
/// climb and how far it climbs again. The gap between the two limits keeps a number that wavers
/// from writing a line at every sample.
#[derive(Debug, Default)]
pub struct Growth {
    logged_app_mb: Option<u32>,
    logged_ui: Option<UiSample>,
    last_ui_mb: Option<u32>,
}

impl Growth {
    pub const fn new() -> Self {
        Self {
            logged_app_mb: None,
            logged_ui: None,
            last_ui_mb: None,
        }
    }

    pub fn observe(&mut self, sample: Sample) -> Option<Logged> {
        if let Some(ui) = sample.ui {
            self.last_ui_mb = Some(ui.mb);
            if self
                .logged_ui
                .is_some_and(|logged| logged.process != ui.process)
            {
                self.logged_ui = None;
            }
        }
        let app_mb = sample.app_mb?;
        let app_grew = self
            .logged_app_mb
            .is_none_or(|logged| has_grown(logged, app_mb));
        let ui_grew = sample.ui.is_some_and(|ui| {
            self.logged_ui
                .is_none_or(|logged| has_grown(logged.mb, ui.mb))
        });
        let ui_fell = sample.ui.is_some_and(|ui| {
            self.logged_ui
                .is_some_and(|logged| has_halved(logged.mb, ui.mb))
        });
        if !app_grew && !ui_grew && !ui_fell {
            return None;
        }
        self.logged_app_mb = Some(app_mb);
        if sample.ui.is_some() {
            self.logged_ui = sample.ui;
        }
        Some(Logged {
            app_mb,
            ui_mb: sample.ui.map(|ui| ui.mb),
        })
    }

    /// The UI's most recent reading, kept after its process ends.
    pub fn last_ui_mb(&self) -> Option<u32> {
        self.last_ui_mb
    }
}

fn has_grown(logged: u32, now: u32) -> bool {
    u64::from(now) * 4 >= u64::from(logged) * 5
}

fn has_halved(logged: u32, now: u32) -> bool {
    u64::from(now) * 2 <= u64::from(logged)
}

fn growth() -> MutexGuard<'static, Growth> {
    GROWTH.lock().unwrap_or_else(PoisonError::into_inner)
}

/// How many times content crossed the height since the UI's process started. Each content webview has
/// its own process and label, so a call from another webview starts the count again.
#[derive(Debug, Default)]
struct HeightCrossings {
    webview: String,
    count: u32,
}

impl HeightCrossings {
    const fn new() -> Self {
        Self {
            webview: String::new(),
            count: 0,
        }
    }

    fn add(&mut self, webview: &str) {
        self.count = self.count_of(webview).saturating_add(1);
        webview.clone_into(&mut self.webview);
    }

    fn count_of(&self, webview: &str) -> u32 {
        if self.webview == webview {
            self.count
        } else {
            0
        }
    }
}

fn height_crossings() -> MutexGuard<'static, HeightCrossings> {
    HEIGHT_CROSSINGS
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

pub fn record_height_crossing(webview: &str) {
    height_crossings().add(webview);
}

/// `None` off macOS, where the WebKit bug these numbers point at does not exist.
async fn drawings(app: &AppHandle, ui: Option<UiSample>) -> Option<Drawings> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    let graphics_mb = match ui {
        Some(ui) => tauri::async_runtime::spawn_blocking(move || graphics_mb(ui.process))
            .await
            .ok()
            .flatten(),
        None => None,
    };
    let height_crossings = window::current_content(app)
        .map_or(0, |webview| height_crossings().count_of(webview.label()));
    Some(Drawings {
        graphics_mb: MaybeMb(graphics_mb),
        height_crossings,
    })
}

/// Asks the system's `footprint` tool, because no API gives one process another's graphics memory.
/// The tool is part of macOS. `None` when the process has ended since its id was read.
fn graphics_mb(process: u32) -> Option<u32> {
    let output = std::process::Command::new("/usr/bin/footprint")
        .args(["-f", "bytes", &process.to_string()])
        .output()
        .ok()?;
    parse_graphics_mb(&String::from_utf8_lossy(&output.stdout))
}

/// Adds up the dirty bytes, the first column, of the categories marked `(graphics)`. `None` when the
/// text has no table.
fn parse_graphics_mb(footprint: &str) -> Option<u32> {
    if !footprint.contains("Category") {
        return None;
    }
    let bytes = footprint
        .lines()
        .filter(|line| line.contains("(graphics)"))
        .filter_map(|line| line.split_whitespace().next()?.parse::<u64>().ok())
        .sum();
    Some(to_mb(bytes))
}

/// Records that the UI's web content process ended, with the UI's last reading. A reload keeps the
/// webview and gives it a new process, so the crossings start again too.
pub fn record_webview_ended(reason: WebviewEndReason) {
    *height_crossings() = HeightCrossings::new();
    let last_ui_mb = growth().last_ui_mb();
    record(DiagEvent::WebviewEnded {
        reason,
        last_ui_mb: MaybeMb(last_ui_mb),
    });
}

/// Samples memory every 30 seconds for the app's life. The first sample waits one interval, so
/// the first webview has its UI process by then.
pub fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let first = tokio::time::Instant::now() + SAMPLE_INTERVAL;
        let mut ticks = tokio::time::interval_at(first, SAMPLE_INTERVAL);
        // After the computer sleeps, take one sample on wake instead of a burst of missed ones.
        ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            ticks.tick().await;
            let sample = Sample {
                app_mb: app_mb(),
                ui: ui_sample(&app).await,
            };
            webview_replacement::on_reading(&app, sample.ui.map(|ui| ui.mb));
            let logged = growth().observe(sample);
            if let Some(logged) = logged {
                record(DiagEvent::MemoryChanged {
                    app_mb: logged.app_mb,
                    ui_mb: MaybeMb(logged.ui_mb),
                    threads: thread_count(&app),
                    webviews: window::content_webview_count(&app),
                    drawings: drawings(&app, sample.ui).await,
                });
            }
        }
    });
}

/// Thread rows in the signed-in account's database, or 0 when no account is open. A query that
/// fails (a busy or damaged database) also counts as 0, since the line is still worth writing.
fn thread_count(app: &AppHandle) -> u32 {
    let Some(state) = app.try_state::<AppState>() else {
        return 0;
    };
    let db = lock_db(&state.db);
    db.as_ref()
        .and_then(|conn| {
            conn.query_row("SELECT COUNT(*) FROM thread", [], |row| {
                row.get::<_, u32>(0)
            })
            .ok()
        })
        .unwrap_or(0)
}

fn to_mb(bytes: u64) -> u32 {
    u32::try_from(bytes / BYTES_PER_MB).unwrap_or(u32::MAX)
}

/// Reads the UI's memory from the current content webview. The platform calls run on the main
/// thread inside `with_webview`. `None` when the webview closes before the read runs, as during a
/// switch of accounts.
#[cfg(any(target_os = "macos", windows))]
pub(crate) async fn ui_sample(app: &AppHandle) -> Option<UiSample> {
    let webview = window::current_content(app)?;
    let (sender, receiver) = tokio::sync::oneshot::channel();
    webview
        .with_webview(move |platform| {
            let _ = sender.send(read_ui(&platform));
        })
        .ok()?;
    receiver.await.ok().flatten()
}

#[cfg(target_os = "linux")]
pub(crate) async fn ui_sample(_app: &AppHandle) -> Option<UiSample> {
    None
}

#[cfg(target_os = "macos")]
pub(crate) fn app_mb() -> Option<u32> {
    // SAFETY: `getpid` has no preconditions.
    footprint_mb(unsafe { libc::getpid() })
}

/// `None` when the process has ended since its id was read.
#[cfg(target_os = "macos")]
fn footprint_mb(pid: libc::pid_t) -> Option<u32> {
    let mut info = std::mem::MaybeUninit::<libc::rusage_info_v4>::zeroed();
    // SAFETY: the buffer is a `rusage_info_v4`, the layout `RUSAGE_INFO_V4` asks for.
    let status =
        unsafe { libc::proc_pid_rusage(pid, libc::RUSAGE_INFO_V4, info.as_mut_ptr().cast()) };
    if status != 0 {
        return None;
    }
    // SAFETY: the call succeeded and filled the buffer, which started zeroed.
    let info = unsafe { info.assume_init() };
    Some(to_mb(info.ri_phys_footprint))
}

/// WebKit runs the UI in its own `com.apple.WebKit.WebContent` process, parented to launchd, and
/// exposes its id only through the private `-[WKWebView _webProcessIdentifier]`. The selector is
/// checked first, so a WebKit without it leaves the UI number out instead of crashing.
#[cfg(target_os = "macos")]
fn read_ui(platform: &tauri::webview::PlatformWebview) -> Option<UiSample> {
    use objc2::runtime::AnyObject;
    use objc2::{msg_send, sel};

    // SAFETY: on macOS `inner()` is the webview's WKWebView, and `with_webview` runs on the main
    // thread.
    let view: &AnyObject = unsafe { &*platform.inner().cast() };
    // SAFETY: `respondsToSelector:` is an NSObject method that takes a selector and returns BOOL.
    let responds: bool =
        unsafe { msg_send![view, respondsToSelector: sel!(_webProcessIdentifier)] };
    if !responds {
        return None;
    }
    // SAFETY: the view responds to the selector, declared in WebKit as returning `pid_t`.
    let pid: libc::pid_t = unsafe { msg_send![view, _webProcessIdentifier] };
    // 0 while the webview has no web content process, such as just after it ended.
    let process = u32::try_from(pid).ok().filter(|&pid| pid > 0)?;
    Some(UiSample {
        process,
        mb: footprint_mb(pid)?,
    })
}

#[cfg(windows)]
pub(crate) fn app_mb() -> Option<u32> {
    use windows::Win32::System::Threading::GetCurrentProcess;
    // SAFETY: the pseudo handle of the current process needs no closing.
    unsafe { private_bytes(GetCurrentProcess()) }.map(to_mb)
}

/// # Safety
/// `handle` is an open process handle with query access.
#[cfg(windows)]
unsafe fn private_bytes(handle: windows::Win32::Foundation::HANDLE) -> Option<u64> {
    use windows::Win32::System::ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS_EX};
    let size = u32::try_from(std::mem::size_of::<PROCESS_MEMORY_COUNTERS_EX>()).ok()?;
    let mut counters = PROCESS_MEMORY_COUNTERS_EX {
        cb: size,
        ..Default::default()
    };
    // SAFETY: the buffer is a `PROCESS_MEMORY_COUNTERS_EX` and `cb` says so.
    unsafe { GetProcessMemoryInfo(handle, (&raw mut counters).cast(), size) }.ok()?;
    u64::try_from(counters.PrivateUsage).ok()
}

/// `None` when the process has ended since it was listed.
#[cfg(windows)]
fn process_private_bytes(pid: u32) -> Option<u64> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    // SAFETY: the handle is closed before returning, whatever the read gives.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let bytes = private_bytes(handle);
        let _ = CloseHandle(handle);
        bytes
    }
}

/// Sums private bytes over every process of the webview's WebView2 environment. The lowest
/// renderer process id stands for the UI process, so a renderer that replaces a dead one starts
/// a new baseline. `None` on a WebView2 runtime too old to list its processes.
#[cfg(windows)]
fn read_ui(platform: &tauri::webview::PlatformWebview) -> Option<UiSample> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_KIND, COREWEBVIEW2_PROCESS_KIND_RENDERER, ICoreWebView2Environment8,
    };
    use windows::core::Interface;

    let environment = platform
        .environment()
        .cast::<ICoreWebView2Environment8>()
        .ok()?;
    let own = std::process::id();
    let mut total: u64 = 0;
    let mut renderer: Option<u32> = None;
    // SAFETY: WebView2 objects are used on the UI thread `with_webview` runs on, and every out
    // pointer is a local of the type the call writes.
    unsafe {
        let infos = environment.GetProcessInfos().ok()?;
        let mut count = 0u32;
        infos.Count(&mut count).ok()?;
        for index in 0..count {
            let Ok(info) = infos.GetValueAtIndex(index) else {
                continue;
            };
            let mut raw_pid = 0i32;
            if info.ProcessId(&mut raw_pid).is_err() {
                continue;
            }
            let Ok(pid) = u32::try_from(raw_pid) else {
                continue;
            };
            if pid == own {
                continue;
            }
            let mut kind = COREWEBVIEW2_PROCESS_KIND::default();
            if info.Kind(&mut kind).is_ok() && kind == COREWEBVIEW2_PROCESS_KIND_RENDERER {
                renderer = Some(renderer.map_or(pid, |lowest| lowest.min(pid)));
            }
            if let Some(bytes) = process_private_bytes(pid) {
                total = total.saturating_add(bytes);
            }
        }
    }
    Some(UiSample {
        process: renderer?,
        mb: to_mb(total),
    })
}

/// Records each failure of the webview's main renderer that takes down the page, and reloads the
/// page after the renderer exits. WebView2 replaces a dead renderer with its own error page and
/// leaves the reload to the app. An unresponsive renderer raises the event every few seconds until
/// it answers or exits, so it is recorded once per renderer, and the page is left alone in case it
/// recovers. A failure to register leaves the webview working without the hook.
#[cfg(windows)]
pub fn watch_web_process(platform: tauri::webview::PlatformWebview) {
    use std::cell::Cell;

    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
    };
    use webview2_com::ProcessFailedEventHandler;

    // SAFETY: `with_webview` runs on the UI thread that owns the controller.
    let Ok(core) = (unsafe { platform.controller().CoreWebView2() }) else {
        return;
    };
    let unresponsive_recorded = Cell::new(false);
    let handler = ProcessFailedEventHandler::create(Box::new(move |sender, args| {
        let Some(args) = args else {
            return Ok(());
        };
        let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
        // SAFETY: WebView2 calls the handler on the UI thread with live arguments.
        unsafe { args.ProcessFailedKind(&mut kind) }?;
        if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
            unresponsive_recorded.set(false);
            record_webview_ended(exit_reason(&args));
            if let Some(sender) = sender {
                // SAFETY: as above; `sender` is the webview that raised the event.
                unsafe { sender.Reload() }?;
            }
        } else if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE
            && !unresponsive_recorded.replace(true)
        {
            record_webview_ended(WebviewEndReason::Unresponsive);
        }
        Ok(())
    }));
    let mut token = 0i64;
    // SAFETY: as above; the handler is reference counted and WebView2 keeps it for the webview's
    // life.
    let _ = unsafe { core.add_ProcessFailed(&handler, &mut token) };
}

/// `Other` on a WebView2 runtime too old to report a reason.
#[cfg(windows)]
fn exit_reason(
    args: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2ProcessFailedEventArgs,
) -> WebviewEndReason {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_REASON, COREWEBVIEW2_PROCESS_FAILED_REASON_CRASHED,
        COREWEBVIEW2_PROCESS_FAILED_REASON_OUT_OF_MEMORY,
        COREWEBVIEW2_PROCESS_FAILED_REASON_UNRESPONSIVE, ICoreWebView2ProcessFailedEventArgs2,
    };
    use windows::core::Interface;

    let Ok(args) = args.cast::<ICoreWebView2ProcessFailedEventArgs2>() else {
        return WebviewEndReason::Other;
    };
    let mut reason = COREWEBVIEW2_PROCESS_FAILED_REASON::default();
    // SAFETY: called on the UI thread inside the event handler, with a local out pointer.
    if unsafe { args.Reason(&mut reason) }.is_err() {
        return WebviewEndReason::Other;
    }
    match reason {
        COREWEBVIEW2_PROCESS_FAILED_REASON_OUT_OF_MEMORY => WebviewEndReason::OutOfMemory,
        COREWEBVIEW2_PROCESS_FAILED_REASON_CRASHED => WebviewEndReason::Crashed,
        COREWEBVIEW2_PROCESS_FAILED_REASON_UNRESPONSIVE => WebviewEndReason::Unresponsive,
        _ => WebviewEndReason::Other,
    }
}

#[cfg(target_os = "linux")]
pub(crate) fn app_mb() -> Option<u32> {
    // Unreadable only on a kernel older than 4.14, which has no `smaps_rollup`.
    let rollup = std::fs::read_to_string("/proc/self/smaps_rollup").ok()?;
    pss_mb(&rollup)
}

/// The `Pss:` line of `/proc/<pid>/smaps_rollup`, which the kernel gives in kB.
#[cfg(any(target_os = "linux", test))]
fn pss_mb(rollup: &str) -> Option<u32> {
    let kb: u64 = rollup
        .lines()
        .find_map(|line| line.strip_prefix("Pss:"))?
        .trim()
        .strip_suffix("kB")?
        .trim()
        .parse()
        .ok()?;
    Some(to_mb(kb.saturating_mul(1024)))
}

/// Records a web process that ended on its own, and reloads the page. WebKitGTK shows a blank
/// view after a crash and leaves the reload to the app. An end the app asked for is skipped.
#[cfg(target_os = "linux")]
pub fn watch_web_process(platform: tauri::webview::PlatformWebview) {
    use webkit2gtk::{WebProcessTerminationReason, WebViewExt};

    platform
        .inner()
        .connect_web_process_terminated(|view, reason| {
            let reason = match reason {
                WebProcessTerminationReason::Crashed => WebviewEndReason::Crashed,
                WebProcessTerminationReason::ExceededMemoryLimit => WebviewEndReason::OutOfMemory,
                WebProcessTerminationReason::TerminatedByApi => return,
                _ => WebviewEndReason::Other,
            };
            record_webview_ended(reason);
            view.reload();
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(app_mb: u32, ui: Option<(u32, u32)>) -> Sample {
        Sample {
            app_mb: Some(app_mb),
            ui: ui.map(|(process, mb)| UiSample { process, mb }),
        }
    }

    #[test]
    fn should_log_the_first_sample_and_then_only_growth_of_a_quarter() {
        // Each case runs after the ones before it, against the values last logged.
        let cases: [(&str, Sample, Option<Logged>); 7] = [
            (
                "the first sample logs",
                sample(100, Some((7, 200))),
                Some(Logged {
                    app_mb: 100,
                    ui_mb: Some(200),
                }),
            ),
            (
                "app at 1.24 times does not log",
                sample(124, Some((7, 200))),
                None,
            ),
            (
                "UI at 1.24 times does not log",
                sample(100, Some((7, 248))),
                None,
            ),
            (
                "app at 1.25 times logs",
                sample(125, Some((7, 200))),
                Some(Logged {
                    app_mb: 125,
                    ui_mb: Some(200),
                }),
            ),
            (
                "UI at 1.25 times logs",
                sample(125, Some((7, 250))),
                Some(Logged {
                    app_mb: 125,
                    ui_mb: Some(250),
                }),
            ),
            (
                "a new UI process starts its own baseline, even below the old one",
                sample(125, Some((9, 90))),
                Some(Logged {
                    app_mb: 125,
                    ui_mb: Some(90),
                }),
            ),
            (
                "growth is measured from the new process's baseline",
                sample(125, Some((9, 112))),
                None,
            ),
        ];
        let mut growth = Growth::new();
        for (name, sample, expected) in cases {
            assert_eq!(growth.observe(sample), expected, "{name}");
        }
    }

    #[test]
    fn should_log_a_ui_fall_to_half_and_measure_growth_from_there() {
        // Each case runs after the ones before it. The app's number stays at 100.
        let cases: [(&str, u32, Option<u32>); 6] = [
            ("the first sample logs", 400, Some(400)),
            ("a fall that stays above half does not log", 201, None),
            ("a fall to half logs", 200, Some(200)),
            ("staying at the lower value does not log", 200, None),
            (
                "growth below a quarter of the lower value does not log",
                249,
                None,
            ),
            (
                "growth of a quarter from the lower value logs",
                250,
                Some(250),
            ),
        ];
        let mut growth = Growth::new();
        for (name, ui_mb, expected) in cases {
            let logged = growth.observe(sample(100, Some((7, ui_mb))));
            assert_eq!(logged.and_then(|logged| logged.ui_mb), expected, "{name}");
        }
    }

    #[test]
    fn should_keep_the_last_ui_reading_after_the_ui_process_ends() {
        let mut growth = Growth::new();
        growth.observe(sample(100, Some((7, 1890))));
        growth.observe(sample(100, None));
        assert_eq!(growth.last_ui_mb(), Some(1890));
    }

    #[test]
    fn should_count_height_crossings_for_one_webview_at_a_time() {
        let mut crossings = HeightCrossings::new();
        crossings.add("content-1");
        crossings.add("content-1");
        assert_eq!(crossings.count_of("content-1"), 2);
        assert_eq!(crossings.count_of("content-2"), 0);
        crossings.add("content-2");
        assert_eq!(crossings.count_of("content-2"), 1);
    }

    #[test]
    fn should_add_up_the_graphics_rows_of_a_footprint_table() {
        let table = "\
com.apple.WebKit.WebContent [10947]: 64-bit    Footprint: 169083744 B (16384 bytes per page)

      Dirty         Clean   Reclaimable    Regions    Category
        ---           ---           ---        ---    ---
122519552 B           0 B           0 B         13    WebKit malloc
 31457280 B           0 B           0 B         63    Owned physical footprint (unmapped) (graphics)
  5242880 B     1048576 B           0 B          2    IOSurface (graphics)
169083744 B     3047424 B           0 B       6731    TOTAL
";
        assert_eq!(parse_graphics_mb(table), Some(35));
        assert_eq!(parse_graphics_mb(""), None);
    }

    #[test]
    fn should_read_the_proportional_set_size_in_mb() {
        let rollup = "55d1c4a2b000-7ffd5b3f2000 ---p 00000000 00:00 0 [rollup]\n\
                      Rss:              153600 kB\n\
                      Pss:              102400 kB\n\
                      Pss_Dirty:         81920 kB\n";
        assert_eq!(pss_mb(rollup), Some(100));
    }
}
