//! New versions of GitThreads. Rust checks for a version at launch and every four hours,
//! downloads it to a file in the cache folder, and installs it on `restart_to_update` or at quit.
//! `UpdateState` and `run` hold the logic without Tauri or the network, so tests drive them with a
//! fake `VersionSource`. `PluginSource` is the real source, backed by `tauri-plugin-updater`.

use std::future::Future;
use std::io;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use jiff::Timestamp;
use semver::Version;
use serde::{Deserialize, Serialize};
use tauri::utils::config::BundleType;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::watch;

use crate::actions::Clock;
use crate::auth::session::remove_dir_if_present;
use crate::commands::app_update::APP_UPDATE_CHANGED_EVENT;
use crate::config::UpdateEndpoint;
use crate::diagnostics::event::{FailureKind, UpdateStep};
use crate::diagnostics::{self, DiagEvent};
use crate::dto::{AppUpdate, AppUpdateError, ReadyUpdate};
use crate::storage::create_private_dir;
use crate::sync::poller::{Sleeper, TokioSleeper};
use crate::timestamp::rfc3339_secs;

const CHECK_INTERVAL: Duration = Duration::from_secs(4 * 60 * 60);
/// The longest single sleep. The wait rereads the wall clock after each step, so a computer that
/// slept through part of the interval does not delay the next check by that long.
const WAIT_STEP: Duration = Duration::from_secs(15 * 60);
// A debug build shares the cache and data folders of an installed release build, because both use
// the same bundle identifier. It keeps its own package folder and waiting record, so launching it
// never deletes the release build's downloaded package or resets its wait.
const PACKAGE_DIR_NAME: &str = if cfg!(debug_assertions) {
    "updates-debug"
} else {
    "updates"
};
const PACKAGE_EXTENSION: &str = "update";
const WAITING_FILE_NAME: &str = if cfg!(debug_assertions) {
    "update-waiting-debug.json"
} else {
    "update-waiting.json"
};

/// A downloaded version waiting to install. `handle` is what installs it (the plugin's `Update`),
/// and `package` is the file that holds its bytes.
#[derive(Debug, Clone)]
pub struct Ready<H> {
    pub version: Version,
    pub handle: H,
    pub package: PathBuf,
}

#[derive(Debug)]
pub struct UpdateState<H: Clone> {
    current: Version,
    ready: Option<Ready<H>>,
    /// When a new version first waited to be installed. It stays across newer versions.
    waiting_since: Option<Timestamp>,
    installing: bool,
}

impl<H: Clone> UpdateState<H> {
    pub fn new(current: Version, waiting_since: Option<Timestamp>) -> Self {
        Self {
            current,
            ready: None,
            waiting_since,
            installing: false,
        }
    }

    /// The version a new one has to beat: the ready version when there is one, else the running one.
    pub fn newest(&self) -> &Version {
        self.ready
            .as_ref()
            .map_or(&self.current, |ready| &ready.version)
    }

    pub fn wants(&self, found: &Version) -> bool {
        found > self.newest()
    }

    pub fn waiting_since(&self) -> Option<Timestamp> {
        self.waiting_since
    }

    /// Replaces the ready version and returns the replaced package's path, for deletion. The first
    /// ready version starts the waiting clock at `now`.
    pub fn set_ready(&mut self, ready: Ready<H>, now: Timestamp) -> Option<PathBuf> {
        assert!(
            self.wants(&ready.version),
            "a ready version must be newer than the one it replaces"
        );
        self.waiting_since.get_or_insert(now);
        self.ready.replace(ready).map(|replaced| replaced.package)
    }

    pub fn begin_install(&mut self) -> Result<Ready<H>, AppUpdateError> {
        match &self.ready {
            Some(ready) if !self.installing => {
                self.installing = true;
                Ok(ready.clone())
            }
            _ => Err(AppUpdateError::NotReady),
        }
    }

    pub fn install_failed(&mut self) {
        self.installing = false;
    }

    /// The ready version, marked as installing, unless an install already runs or installing at
    /// quit would ask for a password.
    pub fn take_for_quit(&mut self, installs_on_quit: bool) -> Option<Ready<H>> {
        if self.installing || !installs_on_quit {
            return None;
        }
        let ready = self.ready.clone()?;
        self.installing = true;
        Some(ready)
    }

    pub fn status(&self, installs_on_quit: bool) -> AppUpdate {
        AppUpdate {
            current_version: self.current.to_string(),
            ready: self.ready.as_ref().map(|ready| ReadyUpdate {
                version: ready.version.to_string(),
                installs_on_quit,
                waiting_since: rfc3339_secs(
                    self.waiting_since
                        .expect("a ready version has a waiting start"),
                ),
            }),
        }
    }
}

/// Whether the app installs a ready version when the user quits. A `.deb` install runs through
/// `pkexec`, and a macOS app the user cannot write falls back to an administrator prompt. Both
/// would ask for a password after the user quit.
pub fn installs_on_quit(bundle: Option<BundleType>, writable: impl Fn() -> bool) -> bool {
    if bundle == Some(BundleType::Deb) {
        return false;
    }
    if cfg!(target_os = "macos") {
        return writable();
    }
    true
}

/// On macOS, whether the user can replace the running `.app`: the update renames the bundle within
/// its folder, so both need write access. Elsewhere the answer is not used.
pub fn app_folder_writable() -> bool {
    #[cfg(target_os = "macos")]
    {
        let Ok(exe) = std::env::current_exe() else {
            return false;
        };
        // `<folder>/GitThreads.app/Contents/MacOS/GitThreads`
        let mut ancestors = exe.ancestors().skip(3);
        match (ancestors.next(), ancestors.next()) {
            (Some(bundle), Some(folder)) => is_writable(bundle) && is_writable(folder),
            _ => false,
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        true
    }
}

#[cfg(target_os = "macos")]
fn is_writable(path: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    let path =
        std::ffi::CString::new(path.as_os_str().as_bytes()).expect("a file path holds no NUL byte");
    // SAFETY: `path` is a valid NUL-terminated string that outlives the call.
    unsafe { libc::access(path.as_ptr(), libc::W_OK) == 0 }
}

/// The folder that holds downloaded packages, one file per version.
#[derive(Debug, Clone)]
pub struct PackageStore {
    dir: PathBuf,
}

impl PackageStore {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir }
    }

    /// Deletes every package. A folder that is not there counts as cleared.
    pub fn clear(&self) -> io::Result<()> {
        remove_dir_if_present(&self.dir)
    }

    pub fn write(&self, version: &Version, bytes: &[u8]) -> io::Result<PathBuf> {
        create_private_dir(&self.dir)?;
        let path = self.dir.join(format!("{version}.{PACKAGE_EXTENSION}"));
        std::fs::write(&path, bytes)?;
        Ok(path)
    }

    pub fn read(path: &Path) -> io::Result<Vec<u8>> {
        std::fs::read(path)
    }

    pub fn remove(path: &Path) -> io::Result<()> {
        std::fs::remove_file(path)
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WaitingRecord {
    from_version: String,
    since: Timestamp,
}

/// The file that keeps when a new version first waited to be installed, so the wait survives a
/// restart. It lives in the app data folder because the package folder is cleared at every launch.
#[derive(Debug, Clone)]
pub struct WaitingStore {
    path: PathBuf,
}

impl WaitingStore {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    /// The saved start of the wait when it began under `current`. A record from another running
    /// version is deleted, because the user updated.
    pub fn resume(&self, current: &Version) -> Option<Timestamp> {
        let record = self.load()?;
        if record.from_version == current.to_string() {
            return Some(record.since);
        }
        if std::fs::remove_file(&self.path).is_err() {
            record_failure(UpdateStep::Cleanup, FailureKind::Io);
        }
        None
    }

    /// A file that is missing or does not parse counts as no record.
    fn load(&self) -> Option<WaitingRecord> {
        let bytes = std::fs::read(&self.path).ok()?;
        serde_json::from_slice(&bytes).ok()
    }

    fn save(&self, current: &Version, since: Timestamp) -> io::Result<()> {
        let record = WaitingRecord {
            from_version: current.to_string(),
            since,
        };
        std::fs::write(&self.path, serde_json::to_vec(&record)?)
    }
}

#[derive(Debug, Clone)]
pub struct Found<H> {
    pub version: Version,
    pub handle: H,
}

/// Why a check or a download failed. The kind is `Offline` only when the computer could not reach
/// the server at all.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SourceError {
    pub kind: FailureKind,
}

impl SourceError {
    fn other() -> Self {
        Self {
            kind: FailureKind::Other,
        }
    }
}

impl From<tauri_plugin_updater::Error> for SourceError {
    fn from(error: tauri_plugin_updater::Error) -> Self {
        Self {
            kind: failure_kind(&error),
        }
    }
}

/// The log's word for a plugin error from a check, a download, or an install.
fn failure_kind(error: &tauri_plugin_updater::Error) -> FailureKind {
    use tauri_plugin_updater::Error;

    match error {
        // The same rule as `github::classify`: a refused connection or a timeout.
        Error::Reqwest(source) if source.is_connect() || source.is_timeout() => {
            FailureKind::Offline
        }
        Error::Minisign(_)
        | Error::Base64(_)
        | Error::SignatureUtf8(_)
        | Error::SignedVersionMismatch { .. }
        | Error::MissingSignedVersion => FailureKind::BadSignature,
        // Linux reports a failed or cancelled password prompt as its own error. macOS reports it
        // as a permission error, the same as any other refused move.
        Error::AuthenticationFailed => FailureKind::NotPermitted,
        Error::Io(source) if source.kind() == io::ErrorKind::PermissionDenied => {
            FailureKind::NotPermitted
        }
        Error::Io(_) => FailureKind::Io,
        _ => FailureKind::Other,
    }
}

pub type SourceFuture<'a, T> = Pin<Box<dyn Future<Output = Result<T, SourceError>> + Send + 'a>>;

/// Where new versions come from.
pub trait VersionSource: Send + Sync {
    type Handle: Clone + Send + Sync;

    /// A version newer than `newer_than`, or `None`.
    fn check(&self, newer_than: Version) -> SourceFuture<'_, Option<Found<Self::Handle>>>;

    /// The verified package bytes.
    fn download<'a>(&'a self, found: &'a Found<Self::Handle>) -> SourceFuture<'a, Vec<u8>>;
}

/// What one check found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CheckOutcome {
    /// A version is ready, newly downloaded or from an earlier check.
    Ready,
    /// GitHub has nothing newer than the running version.
    NoNewer,
}

/// Why a check ended without a version.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CheckFailure {
    step: UpdateStep,
    kind: FailureKind,
}

impl CheckFailure {
    fn log(self) {
        record_failure(self.step, self.kind);
    }

    /// The computer could not reach the server.
    fn is_offline(self) -> bool {
        self.kind == FailureKind::Offline
    }

    fn check(error: SourceError) -> Self {
        Self {
            step: UpdateStep::Check,
            kind: error.kind,
        }
    }

    fn download(error: SourceError) -> Self {
        Self {
            step: UpdateStep::Download,
            kind: error.kind,
        }
    }
}

fn record_failure(step: UpdateStep, kind: FailureKind) {
    diagnostics::record(DiagEvent::UpdateFailed { step, kind });
}

/// Checks at once, then four hours after the start of each check by the wall clock. Every failure
/// is logged and the next check tries again. A due check waits while the window is hidden or the
/// screen is locked.
/// `check_lock` makes a check and `download_now` take turns.
#[expect(
    clippy::too_many_arguments,
    reason = "each argument is one shared piece the tests replace with a fake"
)]
pub async fn run<S: VersionSource>(
    state: Arc<Mutex<UpdateState<S::Handle>>>,
    check_lock: Arc<tokio::sync::Mutex<()>>,
    source: S,
    store: PackageStore,
    waiting: WaitingStore,
    mut visible: watch::Receiver<bool>,
    mut screen_locked: watch::Receiver<bool>,
    clock: impl Clock,
    sleeper: impl Sleeper,
    installs_on_quit: bool,
    emit: impl Fn(AppUpdate),
) {
    loop {
        wait_until_seen(&mut visible, &mut screen_locked).await;
        let started = clock.now();
        {
            let _turn = check_lock.lock().await;
            if let Err(failure) = check_once(
                &state,
                &source,
                &store,
                &waiting,
                &clock,
                installs_on_quit,
                &emit,
            )
            .await
            {
                failure.log();
            }
        }
        wait_until_next_check(started, CHECK_INTERVAL, &clock, &sleeper).await;
    }
}

/// Downloads the newest version now, for a user who asked. Waits for a check that runs, so one
/// package is never downloaded twice, and returns at once when a version is already ready.
#[expect(
    clippy::too_many_arguments,
    reason = "each argument is one shared piece the tests replace with a fake"
)]
pub async fn download_now<S: VersionSource>(
    state: &Mutex<UpdateState<S::Handle>>,
    check_lock: &tokio::sync::Mutex<()>,
    source: &S,
    store: &PackageStore,
    waiting: &WaitingStore,
    clock: &impl Clock,
    installs_on_quit: bool,
    emit: &impl Fn(AppUpdate),
) -> Result<AppUpdate, AppUpdateError> {
    let _turn = check_lock.lock().await;
    let status = lock(state).status(installs_on_quit);
    if status.ready.is_some() {
        return Ok(status);
    }
    match check_once(state, source, store, waiting, clock, installs_on_quit, emit).await {
        Ok(CheckOutcome::Ready) => Ok(lock(state).status(installs_on_quit)),
        Ok(CheckOutcome::NoNewer) => Err(AppUpdateError::NoNewerVersion),
        Err(failure) => {
            failure.log();
            Err(if failure.is_offline() {
                AppUpdateError::Offline
            } else {
                AppUpdateError::DownloadFailed
            })
        }
    }
}

/// The bytes of the ready package, for an install the user started. A package file that is gone
/// or unreadable, such as one in a cache folder the system or a cleanup app emptied, is downloaded
/// again, and the plugin verifies it again.
pub async fn package_bytes<S: VersionSource>(
    source: &S,
    ready: &Ready<S::Handle>,
) -> Result<Vec<u8>, AppUpdateError> {
    if let Ok(bytes) = PackageStore::read(&ready.package) {
        return Ok(bytes);
    }
    let found = Found {
        version: ready.version.clone(),
        handle: ready.handle.clone(),
    };
    source.download(&found).await.map_err(|error| {
        record_failure(UpdateStep::Download, error.kind);
        if error.kind == FailureKind::Offline {
            AppUpdateError::Offline
        } else {
            AppUpdateError::DownloadFailed
        }
    })
}

async fn check_once<S: VersionSource>(
    state: &Mutex<UpdateState<S::Handle>>,
    source: &S,
    store: &PackageStore,
    waiting: &WaitingStore,
    clock: &impl Clock,
    installs_on_quit: bool,
    emit: &impl Fn(AppUpdate),
) -> Result<CheckOutcome, CheckFailure> {
    let settled = || {
        if lock(state).status(installs_on_quit).ready.is_some() {
            CheckOutcome::Ready
        } else {
            CheckOutcome::NoNewer
        }
    };
    let newer_than = lock(state).newest().clone();
    let found = match source
        .check(newer_than)
        .await
        .map_err(CheckFailure::check)?
    {
        Some(found) => found,
        None => return Ok(settled()),
    };
    if !lock(state).wants(&found.version) {
        return Ok(settled());
    }
    let version = &found.version;
    let bytes = source
        .download(&found)
        .await
        .map_err(CheckFailure::download)?;
    let package = store.write(version, &bytes).map_err(|_| CheckFailure {
        step: UpdateStep::Download,
        kind: FailureKind::Io,
    })?;
    let (replaced, status, new_record) = {
        let mut state = lock(state);
        let first = state.waiting_since().is_none();
        let replaced = state.set_ready(
            Ready {
                version: found.version.clone(),
                handle: found.handle.clone(),
                package,
            },
            clock.now(),
        );
        let new_record = state
            .waiting_since()
            .filter(|_| first)
            .map(|since| (state.current.clone(), since));
        (replaced, state.status(installs_on_quit), new_record)
    };
    if let Some((current, since)) = new_record
        && waiting.save(&current, since).is_err()
    {
        record_failure(UpdateStep::Cleanup, FailureKind::Io);
    }
    if let Some(replaced) = replaced
        && PackageStore::remove(&replaced).is_err()
    {
        record_failure(UpdateStep::Cleanup, FailureKind::Io);
    }
    emit(status);
    Ok(CheckOutcome::Ready)
}

/// Waits until someone could see the window: it is visible and the screen is unlocked.
pub(crate) async fn wait_until_seen(
    visible: &mut watch::Receiver<bool>,
    screen_locked: &mut watch::Receiver<bool>,
) {
    loop {
        visible
            .wait_for(|visible| *visible)
            .await
            .expect("the app state holds the sender while the app runs");
        screen_locked
            .wait_for(|locked| !*locked)
            .await
            .expect("the app state holds the sender while the app runs");
        // The window may have hidden during the wait for the unlock.
        if *visible.borrow() {
            return;
        }
    }
}

/// Waits until `interval` has passed since `started` by the wall clock.
pub(crate) async fn wait_until_next_check(
    started: Timestamp,
    interval: Duration,
    clock: &impl Clock,
    sleeper: &impl Sleeper,
) {
    loop {
        // A clock set back counts as no time passed.
        let elapsed = Duration::try_from(clock.now() - started).unwrap_or(Duration::ZERO);
        if elapsed >= interval {
            return;
        }
        sleeper.sleep((interval - elapsed).min(WAIT_STEP)).await;
    }
}

fn lock<H: Clone>(state: &Mutex<UpdateState<H>>) -> MutexGuard<'_, UpdateState<H>> {
    state.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The state the app and its commands share.
pub struct AppUpdates {
    state: Arc<Mutex<UpdateState<Update>>>,
    installs_on_quit: bool,
    /// `None` when the endpoint is off, so nothing looks for a version.
    checks: Option<Checks>,
    /// Set once `restart_to_update` has installed the new version, so the exit that follows
    /// reopens the app.
    restarting: AtomicBool,
}

/// What `download_app_update` needs to look for a version, shared with the background loop.
struct Checks {
    lock: Arc<tokio::sync::Mutex<()>>,
    source: PluginSource,
    store: PackageStore,
    waiting: WaitingStore,
    emitter: AppHandle,
}

impl AppUpdates {
    pub fn status(&self) -> AppUpdate {
        lock(&self.state).status(self.installs_on_quit)
    }

    pub fn begin_install(&self) -> Result<Ready<Update>, AppUpdateError> {
        lock(&self.state).begin_install()
    }

    pub fn install_failed(&self) {
        lock(&self.state).install_failed();
    }

    /// Exits the app and opens the version just installed.
    pub fn restart(&self, app: &AppHandle) {
        self.restarting.store(true, Ordering::Relaxed);
        app.request_restart();
    }

    /// The bytes of `ready`, downloaded again when its package file is gone.
    pub async fn package_bytes(&self, ready: &Ready<Update>) -> Result<Vec<u8>, AppUpdateError> {
        let checks = self
            .checks
            .as_ref()
            .expect("a ready version comes from a check");
        package_bytes(&checks.source, ready).await
    }

    /// Downloads the newest version now. With checks off, there is none to find.
    pub async fn download(&self) -> Result<AppUpdate, AppUpdateError> {
        let Some(checks) = &self.checks else {
            return Err(AppUpdateError::NoNewerVersion);
        };
        download_now(
            &self.state,
            &checks.lock,
            &checks.source,
            &checks.store,
            &checks.waiting,
            &crate::actions::SystemClock,
            self.installs_on_quit,
            &|status| {
                let _ = checks.emitter.emit(APP_UPDATE_CHANGED_EVENT, status);
            },
        )
        .await
    }

    fn take_for_quit(&self) -> Option<Ready<Update>> {
        lock(&self.state).take_for_quit(self.installs_on_quit)
    }
}

/// The real source: the updater plugin, built fresh on every check.
#[derive(Clone)]
struct PluginSource {
    app: AppHandle,
    endpoint: UpdateEndpoint,
}

impl VersionSource for PluginSource {
    type Handle = Update;

    fn check(&self, newer_than: Version) -> SourceFuture<'_, Option<Found<Update>>> {
        Box::pin(async move {
            let mut builder = self.app.updater_builder();
            if let UpdateEndpoint::Loopback(url) = &self.endpoint {
                let url = url.parse().map_err(|_| SourceError::other())?;
                builder = builder.endpoints(vec![url])?;
            }
            // The plugin skips every version that is not newer than the newest one the app has.
            let updater = builder
                .version_comparator(move |_, release| release.version > newer_than)
                .build()?;
            let update = updater.check().await?;
            update
                .map(|update| {
                    let version =
                        Version::parse(&update.version).map_err(|_| SourceError::other())?;
                    Ok(Found {
                        version,
                        handle: update,
                    })
                })
                .transpose()
        })
    }

    fn download<'a>(&'a self, found: &'a Found<Update>) -> SourceFuture<'a, Vec<u8>> {
        Box::pin(async move { Ok(found.handle.download(|_, _| {}, || {}).await?) })
    }
}

/// Registers the shared state, clears packages a previous run left, and starts the checks unless
/// the endpoint is off.
pub fn start(
    app: &AppHandle,
    endpoint: UpdateEndpoint,
    visible: watch::Receiver<bool>,
    screen_locked: watch::Receiver<bool>,
) -> tauri::Result<()> {
    let installs_on_quit =
        installs_on_quit(tauri::utils::platform::bundle_type(), app_folder_writable);
    // The updater compares against this version, which a `--config` override can change and
    // `CARGO_PKG_VERSION` would not follow.
    let current = app.package_info().version.clone();
    let store = PackageStore::new(app.path().app_cache_dir()?.join(PACKAGE_DIR_NAME));
    if store.clear().is_err() {
        record_failure(UpdateStep::Cleanup, FailureKind::Io);
    }
    let waiting = WaitingStore::new(app.path().app_data_dir()?.join(WAITING_FILE_NAME));
    let waiting_since = waiting.resume(&current);
    let state = Arc::new(Mutex::new(UpdateState::new(current, waiting_since)));
    let checks = (endpoint != UpdateEndpoint::Off).then(|| Checks {
        lock: Arc::new(tokio::sync::Mutex::new(())),
        source: PluginSource {
            app: app.clone(),
            endpoint,
        },
        store,
        waiting,
        emitter: app.clone(),
    });
    if let Some(checks) = &checks {
        let emitter = app.clone();
        tauri::async_runtime::spawn(run(
            Arc::clone(&state),
            Arc::clone(&checks.lock),
            checks.source.clone(),
            checks.store.clone(),
            checks.waiting.clone(),
            visible,
            screen_locked,
            crate::actions::SystemClock,
            TokioSleeper,
            installs_on_quit,
            move |status| {
                let _ = emitter.emit(APP_UPDATE_CHANGED_EVENT, status);
            },
        ));
    }
    app.manage(AppUpdates {
        state,
        installs_on_quit,
        checks,
        restarting: AtomicBool::new(false),
    });
    Ok(())
}

/// Installs the package `bytes` with the plugin. The plugin verifies them again first. On Windows
/// a successful install exits the process after launching the installer, which reopens the app
/// only when `reopen` is true.
pub fn install_package(update: Update, bytes: Vec<u8>, reopen: bool) -> Result<(), FailureKind> {
    update
        .restart_after_install(reopen)
        .install(bytes)
        .map_err(|error| failure_kind(&error))
}

/// Installs the ready version when the app exits, unless that would ask for a password or a
/// restart already installs it. A package file that is gone is not downloaded again while the app
/// quits; the next launch checks and downloads the version anew.
pub fn install_on_exit(app: &AppHandle) {
    // Setup may have failed before the state was registered.
    let Some(updates) = app.try_state::<AppUpdates>() else {
        return;
    };
    let Some(ready) = updates.take_for_quit() else {
        return;
    };
    let installed = PackageStore::read(&ready.package)
        .map_err(|_| FailureKind::Io)
        .and_then(|bytes| install_package(ready.handle, bytes, false));
    if let Err(kind) = installed {
        record_failure(UpdateStep::Install, kind);
    }
}

/// Opens the new version in front and ends this process, when the app exits to restart after an
/// update. Tauri's own restart passes `-g` to `open`, which leaves the new window behind other
/// apps, and macOS can ignore a background app's request to come forward. When `open` fails, this
/// returns and Tauri's restart runs, which has a fallback that starts the binary directly.
#[cfg(target_os = "macos")]
pub fn reopen_in_front(app: &AppHandle) {
    // Setup may have failed before the state was registered.
    let Some(updates) = app.try_state::<AppUpdates>() else {
        return;
    };
    if !updates.restarting.load(Ordering::Relaxed) {
        return;
    }
    let Ok(binary) = tauri::process::current_binary(&app.env()) else {
        return;
    };
    let bundle = binary
        .ancestors()
        .nth(3)
        .expect("an installed update replaced the .app bundle that holds the binary");
    // Releases the single-instance lock, which would make the new process quit at once.
    app.cleanup_before_exit();
    // `-n` because this process still runs, and `open` would otherwise only activate it.
    let opened = std::process::Command::new("/usr/bin/open")
        .arg("-n")
        .arg(bundle)
        .stdin(std::process::Stdio::null())
        .output();
    if opened.is_ok_and(|output| output.status.success()) {
        std::process::exit(0);
    }
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::future::{pending, ready};

    use super::*;
    use crate::sync::poller::SleepFuture;

    fn v(version: &str) -> Version {
        Version::parse(version).unwrap()
    }

    fn ready_at(version: &str) -> Ready<&'static str> {
        Ready {
            version: v(version),
            handle: "handle",
            package: PathBuf::from(format!("{version}.update")),
        }
    }

    fn start() -> Timestamp {
        "2026-12-02T08:00:00Z".parse::<Timestamp>().unwrap()
    }

    fn state(current: &str) -> UpdateState<&'static str> {
        UpdateState::new(v(current), None)
    }

    #[test]
    fn should_log_each_plugin_error_under_its_own_word() {
        use tauri_plugin_updater::Error;

        let io_error = |kind| Error::Io(io::Error::from(kind));
        let cases = [
            (Error::MissingSignedVersion, FailureKind::BadSignature),
            (Error::AuthenticationFailed, FailureKind::NotPermitted),
            (
                io_error(io::ErrorKind::PermissionDenied),
                FailureKind::NotPermitted,
            ),
            (io_error(io::ErrorKind::StorageFull), FailureKind::Io),
            (Error::ReleaseNotFound, FailureKind::Other),
        ];
        for (error, expected) in cases {
            let name = format!("{error:?}");
            assert_eq!(SourceError::from(error).kind, expected, "{name}");
        }
    }

    #[test]
    fn should_want_only_versions_newer_than_the_running_one() {
        let state = state("1.2.0");
        assert!(state.wants(&v("1.2.1")));
        assert!(state.wants(&v("2.0.0")));
        assert!(!state.wants(&v("1.2.0")));
        assert!(!state.wants(&v("1.1.9")));
    }

    #[test]
    fn should_not_want_the_version_already_ready() {
        let mut state = state("1.0.0");
        state.set_ready(ready_at("1.1.0"), start());
        assert!(!state.wants(&v("1.1.0")));
        assert!(!state.wants(&v("1.0.5")));
    }

    #[test]
    fn should_want_a_version_newer_than_the_ready_one() {
        let mut state = state("1.0.0");
        state.set_ready(ready_at("1.1.0"), start());
        assert!(state.wants(&v("1.2.0")));
    }

    #[test]
    fn should_return_the_replaced_package_when_a_newer_version_is_ready() {
        let mut state = state("1.0.0");
        assert_eq!(state.set_ready(ready_at("1.1.0"), start()), None);
        assert_eq!(
            state.set_ready(ready_at("1.2.0"), start()),
            Some(PathBuf::from("1.1.0.update"))
        );
        assert_eq!(state.status(true).ready.unwrap().version, "1.2.0");
    }

    #[test]
    fn should_report_the_running_version_and_the_ready_one() {
        let mut state = state("1.0.0");
        assert_eq!(
            state.status(true),
            AppUpdate {
                current_version: "1.0.0".to_owned(),
                ready: None
            }
        );
        state.set_ready(ready_at("1.1.0"), start());
        assert_eq!(
            state.status(false).ready,
            Some(ReadyUpdate {
                version: "1.1.0".to_owned(),
                installs_on_quit: false,
                waiting_since: "2026-12-02T08:00:00Z".to_owned()
            })
        );
    }

    #[test]
    fn should_refuse_an_install_when_nothing_is_ready() {
        assert_eq!(
            state("1.0.0").begin_install().unwrap_err(),
            AppUpdateError::NotReady
        );
    }

    #[test]
    fn should_refuse_a_second_install_while_one_runs() {
        let mut state = state("1.0.0");
        state.set_ready(ready_at("1.1.0"), start());
        assert_eq!(state.begin_install().unwrap().version, v("1.1.0"));
        assert_eq!(state.begin_install().unwrap_err(), AppUpdateError::NotReady);
    }

    #[test]
    fn should_allow_another_install_after_a_failed_one() {
        let mut state = state("1.0.0");
        state.set_ready(ready_at("1.1.0"), start());
        state.begin_install().unwrap();
        state.install_failed();
        assert!(state.begin_install().is_ok());
    }

    #[test]
    fn should_not_install_at_quit_while_a_restart_install_runs() {
        let mut state = state("1.0.0");
        state.set_ready(ready_at("1.1.0"), start());
        state.begin_install().unwrap();
        assert!(state.take_for_quit(true).is_none());
    }

    #[test]
    fn should_not_install_at_quit_when_installs_on_quit_is_false() {
        let mut state = state("1.0.0");
        state.set_ready(ready_at("1.1.0"), start());
        assert!(state.take_for_quit(false).is_none());
        assert!(state.begin_install().is_ok());
    }

    #[test]
    fn should_install_the_ready_version_at_quit_once() {
        let mut state = state("1.0.0");
        assert!(state.take_for_quit(true).is_none());
        state.set_ready(ready_at("1.1.0"), start());
        assert_eq!(state.take_for_quit(true).unwrap().version, v("1.1.0"));
        assert!(state.take_for_quit(true).is_none());
    }

    #[test]
    fn should_not_install_a_deb_at_quit() {
        assert!(!installs_on_quit(Some(BundleType::Deb), || true));
    }

    #[test]
    fn should_install_an_appimage_and_nsis_at_quit() {
        assert!(installs_on_quit(Some(BundleType::AppImage), || true));
        assert!(installs_on_quit(Some(BundleType::Nsis), || true));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn should_not_install_at_quit_when_the_app_folder_is_not_writable() {
        assert!(!installs_on_quit(Some(BundleType::App), || false));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn should_install_at_quit_when_the_app_folder_is_writable() {
        assert!(installs_on_quit(Some(BundleType::App), || true));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn should_tell_a_read_only_folder_from_a_writable_one() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        assert!(is_writable(dir.path()));
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o555)).unwrap();
        let writable = is_writable(dir.path());
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(!writable);
    }

    #[test]
    fn should_clear_packages_left_from_the_last_run() {
        let root = tempfile::tempdir().unwrap();
        let store = PackageStore::new(root.path().join("updates"));
        let package = store.write(&v("1.1.0"), b"old").unwrap();
        store.clear().unwrap();
        assert!(!package.exists());
        store.clear().unwrap();
    }

    #[test]
    fn should_write_and_read_a_package() {
        let root = tempfile::tempdir().unwrap();
        let store = PackageStore::new(root.path().join("updates"));
        let package = store.write(&v("1.1.0"), b"bytes").unwrap();
        assert_eq!(package.file_name().unwrap(), "1.1.0.update");
        assert_eq!(PackageStore::read(&package).unwrap(), b"bytes");
    }

    struct FakeTime {
        now: Mutex<Timestamp>,
        sleeps: Mutex<Vec<Duration>>,
        /// Extra wall-clock time that passes during the nth sleep, as when the computer sleeps.
        suspend_during: Option<(usize, Duration)>,
    }

    impl FakeTime {
        fn new() -> Arc<Self> {
            Arc::new(Self {
                now: Mutex::new("2026-12-02T08:00:00Z".parse::<Timestamp>().unwrap()),
                sleeps: Mutex::new(Vec::new()),
                suspend_during: None,
            })
        }

        fn suspending(nth_sleep: usize, extra: Duration) -> Arc<Self> {
            Arc::new(Self {
                suspend_during: Some((nth_sleep, extra)),
                ..Arc::into_inner(Self::new()).unwrap()
            })
        }

        fn elapsed(&self) -> Duration {
            let start = "2026-12-02T08:00:00Z".parse::<Timestamp>().unwrap();
            Duration::try_from(*self.now.lock().unwrap() - start).unwrap()
        }
    }

    impl Clock for Arc<FakeTime> {
        fn now(&self) -> Timestamp {
            *self.now.lock().unwrap()
        }
    }

    impl Sleeper for Arc<FakeTime> {
        fn sleep(&self, duration: Duration) -> SleepFuture {
            let mut sleeps = self.sleeps.lock().unwrap();
            sleeps.push(duration);
            let mut advance = duration;
            if let Some((nth, extra)) = self.suspend_during
                && sleeps.len() == nth
            {
                advance += extra;
            }
            *self.now.lock().unwrap() += advance;
            Box::pin(ready(()))
        }
    }

    type Outcome = Result<Option<&'static str>, &'static str>;

    /// Answers each check from `checks` in order, then never answers.
    struct FakeSource {
        time: Arc<FakeTime>,
        checks: Mutex<VecDeque<Outcome>>,
        downloads: Mutex<VecDeque<Result<Vec<u8>, &'static str>>>,
        check_times: Mutex<Vec<Duration>>,
        newer_than: Mutex<Vec<Version>>,
        downloaded: Mutex<Vec<Version>>,
        /// A download waits for a permit, so a test decides when it finishes.
        download_gate: Option<Arc<tokio::sync::Semaphore>>,
    }

    /// The reason "offline" stands for a computer that cannot reach the server.
    fn source_error(reason: &str) -> SourceError {
        SourceError {
            kind: if reason == "offline" {
                FailureKind::Offline
            } else {
                FailureKind::Other
            },
        }
    }

    impl FakeSource {
        fn new(
            time: &Arc<FakeTime>,
            checks: Vec<Outcome>,
            downloads: Vec<Result<Vec<u8>, &'static str>>,
        ) -> Arc<Self> {
            Arc::new(Self {
                time: Arc::clone(time),
                checks: Mutex::new(checks.into()),
                downloads: Mutex::new(downloads.into()),
                check_times: Mutex::default(),
                newer_than: Mutex::default(),
                downloaded: Mutex::default(),
                download_gate: None,
            })
        }

        fn gated(
            time: &Arc<FakeTime>,
            checks: Vec<Outcome>,
            downloads: Vec<Result<Vec<u8>, &'static str>>,
            gate: &Arc<tokio::sync::Semaphore>,
        ) -> Arc<Self> {
            Arc::new(Self {
                download_gate: Some(Arc::clone(gate)),
                ..Arc::into_inner(Self::new(time, checks, downloads)).unwrap()
            })
        }
    }

    impl VersionSource for Arc<FakeSource> {
        type Handle = &'static str;

        fn check(&self, newer_than: Version) -> SourceFuture<'_, Option<Found<&'static str>>> {
            self.check_times.lock().unwrap().push(self.time.elapsed());
            self.newer_than.lock().unwrap().push(newer_than);
            let next = self.checks.lock().unwrap().pop_front();
            Box::pin(async move {
                match next {
                    None => pending().await,
                    Some(Err(error)) => Err(source_error(error)),
                    Some(Ok(found)) => Ok(found.map(|version| Found {
                        version: v(version),
                        handle: "handle",
                    })),
                }
            })
        }

        fn download<'a>(&'a self, found: &'a Found<&'static str>) -> SourceFuture<'a, Vec<u8>> {
            self.downloaded.lock().unwrap().push(found.version.clone());
            let next = self.downloads.lock().unwrap().pop_front().unwrap();
            Box::pin(async move {
                if let Some(gate) = &self.download_gate {
                    gate.acquire().await.unwrap().forget();
                }
                next.map_err(source_error)
            })
        }
    }

    struct Run {
        state: Arc<Mutex<UpdateState<&'static str>>>,
        source: Arc<FakeSource>,
        time: Arc<FakeTime>,
        emitted: Arc<Mutex<Vec<AppUpdate>>>,
        dir: tempfile::TempDir,
    }

    fn waiting_store(dir: &tempfile::TempDir) -> WaitingStore {
        WaitingStore::new(dir.path().join(WAITING_FILE_NAME))
    }

    /// Runs the loop until it waits on a check the source never answers.
    async fn run_loop(
        time: Arc<FakeTime>,
        checks: Vec<Outcome>,
        downloads: Vec<Result<Vec<u8>, &'static str>>,
    ) -> Run {
        run_loop_in(tempfile::tempdir().unwrap(), time, checks, downloads).await
    }

    /// Like `run_loop`, after launching the running version 1.0.0 with the record already in `dir`.
    async fn run_loop_in(
        dir: tempfile::TempDir,
        time: Arc<FakeTime>,
        checks: Vec<Outcome>,
        downloads: Vec<Result<Vec<u8>, &'static str>>,
    ) -> Run {
        let current = v("1.0.0");
        let waiting = waiting_store(&dir);
        let state = Arc::new(Mutex::new(UpdateState::new(
            current.clone(),
            waiting.resume(&current),
        )));
        let source = FakeSource::new(&time, checks, downloads);
        let emitted = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&emitted);
        let finished = tokio::time::timeout(
            Duration::from_millis(50),
            run(
                Arc::clone(&state),
                Arc::new(tokio::sync::Mutex::new(())),
                Arc::clone(&source),
                PackageStore::new(dir.path().join("updates")),
                waiting,
                watch::Sender::new(true).subscribe(),
                watch::Sender::new(false).subscribe(),
                Arc::clone(&time),
                Arc::clone(&time),
                true,
                move |status| sink.lock().unwrap().push(status),
            ),
        )
        .await;
        assert!(finished.is_err(), "the loop never ends");
        Run {
            state,
            source,
            time,
            emitted,
            dir,
        }
    }

    const HOUR: Duration = Duration::from_secs(3600);

    #[tokio::test]
    async fn should_check_at_launch_without_waiting() {
        let run = run_loop(FakeTime::new(), vec![], vec![]).await;
        assert_eq!(
            *run.source.check_times.lock().unwrap(),
            vec![Duration::ZERO]
        );
        assert!(run.time.sleeps.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn should_check_again_four_hours_after_the_last_check_by_the_wall_clock() {
        // The computer sleeps for two hours during the third wait. Waits of 15 minutes add up to
        // 45 minutes, so only a loop that rereads the wall clock checks again at 4 hours.
        let time = FakeTime::suspending(3, 2 * HOUR + Duration::from_secs(15 * 60));
        let run = run_loop(time, vec![Ok(None), Ok(None)], vec![]).await;
        let slept = run.time.sleeps.lock().unwrap().len();
        assert_eq!(
            *run.source.check_times.lock().unwrap(),
            vec![Duration::ZERO, 4 * HOUR, 8 * HOUR]
        );
        assert!(slept < 32, "{slept} waits");
        assert!(
            run.time
                .sleeps
                .lock()
                .unwrap()
                .iter()
                .all(|s| *s <= Duration::from_secs(15 * 60))
        );
    }

    #[tokio::test]
    async fn should_mark_a_downloaded_version_ready_and_emit_once() {
        let run = run_loop(
            FakeTime::new(),
            vec![Ok(Some("1.1.0")), Ok(None)],
            vec![Ok(b"package".to_vec())],
        )
        .await;
        let emitted = run.emitted.lock().unwrap();
        assert_eq!(emitted.len(), 1);
        assert_eq!(
            emitted[0].ready,
            Some(ReadyUpdate {
                version: "1.1.0".to_owned(),
                installs_on_quit: true,
                waiting_since: "2026-12-02T08:00:00Z".to_owned()
            })
        );
        let ready = run.state.lock().unwrap().begin_install().unwrap();
        assert_eq!(PackageStore::read(&ready.package).unwrap(), b"package");
        assert_eq!(
            *run.source.newer_than.lock().unwrap(),
            vec![v("1.0.0"), v("1.1.0"), v("1.1.0")]
        );
        drop(run.dir);
    }

    #[tokio::test]
    async fn should_keep_nothing_ready_after_a_failed_download() {
        let run = run_loop(FakeTime::new(), vec![Ok(Some("1.1.0"))], vec![Err("disk")]).await;
        assert!(run.emitted.lock().unwrap().is_empty());
        assert_eq!(run.state.lock().unwrap().status(true).ready, None);
    }

    #[tokio::test]
    async fn should_keep_the_ready_version_when_a_newer_download_fails() {
        let run = run_loop(
            FakeTime::new(),
            vec![Ok(Some("1.1.0")), Ok(Some("1.2.0"))],
            vec![Ok(b"one".to_vec()), Err("bad signature")],
        )
        .await;
        assert_eq!(run.emitted.lock().unwrap().len(), 1);
        let ready = run.state.lock().unwrap().begin_install().unwrap();
        assert_eq!(ready.version, v("1.1.0"));
        assert!(ready.package.exists());
    }

    #[tokio::test]
    async fn should_replace_the_ready_version_and_delete_its_package_when_a_newer_one_downloads() {
        let run = run_loop(
            FakeTime::new(),
            vec![Ok(Some("1.1.0")), Ok(Some("1.2.0"))],
            vec![Ok(b"one".to_vec()), Ok(b"two".to_vec())],
        )
        .await;
        assert_eq!(run.emitted.lock().unwrap().len(), 2);
        assert!(!run.dir.path().join("updates/1.1.0.update").exists());
        assert!(run.dir.path().join("updates/1.2.0.update").exists());
    }

    #[tokio::test]
    async fn should_try_again_at_the_next_interval_after_a_failed_check() {
        let run = run_loop(
            FakeTime::new(),
            vec![Err("offline"), Ok(Some("1.1.0"))],
            vec![Ok(b"package".to_vec())],
        )
        .await;
        assert_eq!(
            *run.source.check_times.lock().unwrap(),
            vec![Duration::ZERO, 4 * HOUR, 8 * HOUR]
        );
        assert_eq!(run.emitted.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn should_not_download_a_version_the_state_does_not_want() {
        let run = run_loop(FakeTime::new(), vec![Ok(Some("1.0.0"))], vec![]).await;
        assert!(run.source.downloaded.lock().unwrap().is_empty());
        assert!(run.emitted.lock().unwrap().is_empty());
    }

    struct Download {
        state: Arc<Mutex<UpdateState<&'static str>>>,
        source: Arc<FakeSource>,
        emitted: Mutex<Vec<AppUpdate>>,
        time: Arc<FakeTime>,
        dir: tempfile::TempDir,
    }

    impl Download {
        fn new(source: Arc<FakeSource>) -> Self {
            Self {
                state: Arc::new(Mutex::new(UpdateState::new(v("1.0.0"), None))),
                time: Arc::clone(&source.time),
                source,
                emitted: Mutex::default(),
                dir: tempfile::tempdir().unwrap(),
            }
        }

        fn store(&self) -> PackageStore {
            PackageStore::new(self.dir.path().join("updates"))
        }

        async fn ask(
            &self,
            check_lock: &tokio::sync::Mutex<()>,
        ) -> Result<AppUpdate, AppUpdateError> {
            download_now(
                &self.state,
                check_lock,
                &self.source,
                &self.store(),
                &waiting_store(&self.dir),
                &self.time,
                true,
                &|status| self.emitted.lock().unwrap().push(status),
            )
            .await
        }
    }

    #[tokio::test]
    async fn should_return_ready_without_checking_when_a_version_is_ready() {
        let download = Download::new(FakeSource::new(&FakeTime::new(), vec![], vec![]));
        download.state.lock().unwrap().set_ready(
            Ready {
                version: v("1.1.0"),
                handle: "handle",
                package: PathBuf::from("1.1.0.update"),
            },
            start(),
        );

        let status = download.ask(&tokio::sync::Mutex::new(())).await.unwrap();

        assert_eq!(status.ready.unwrap().version, "1.1.0");
        assert!(download.source.check_times.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn should_not_download_twice_when_asked_during_a_background_check() {
        let time = FakeTime::new();
        let gate = Arc::new(tokio::sync::Semaphore::new(0));
        // Two packages are queued, so a second download would succeed and emit again.
        let source = FakeSource::gated(
            &time,
            vec![Ok(Some("1.1.0")), Ok(Some("1.1.0"))],
            vec![Ok(b"one".to_vec()), Ok(b"two".to_vec())],
            &gate,
        );
        let download = Download::new(source);
        let check_lock = Arc::new(tokio::sync::Mutex::new(()));
        let background = run(
            Arc::clone(&download.state),
            Arc::clone(&check_lock),
            Arc::clone(&download.source),
            download.store(),
            waiting_store(&download.dir),
            watch::Sender::new(true).subscribe(),
            watch::Sender::new(false).subscribe(),
            Arc::clone(&time),
            Arc::clone(&time),
            true,
            |status| download.emitted.lock().unwrap().push(status),
        );
        let asked = async {
            let (status, ()) = tokio::join!(download.ask(&check_lock), async {
                for _ in 0..10 {
                    tokio::task::yield_now().await;
                }
                gate.add_permits(2);
            });
            status
        };
        let status = tokio::time::timeout(Duration::from_millis(500), async {
            tokio::select! {
                biased;
                () = background => unreachable!("the loop never ends"),
                status = asked => status,
            }
        })
        .await
        .expect("the click waits for the check, then finishes");

        assert_eq!(download.source.downloaded.lock().unwrap().len(), 1);
        assert_eq!(download.emitted.lock().unwrap().len(), 1);
        assert_eq!(status.unwrap().ready.unwrap().version, "1.1.0");
    }

    #[tokio::test]
    async fn should_hold_a_due_check_until_the_screen_is_unlocked_and_the_window_visible() {
        let visible = watch::Sender::new(true);
        let screen = watch::Sender::new(true);
        let time = FakeTime::new();
        let source = FakeSource::new(&time, vec![], vec![]);
        let download = Download::new(Arc::clone(&source));
        let background = run(
            Arc::clone(&download.state),
            Arc::new(tokio::sync::Mutex::new(())),
            Arc::clone(&download.source),
            download.store(),
            waiting_store(&download.dir),
            visible.subscribe(),
            screen.subscribe(),
            Arc::clone(&time),
            Arc::clone(&time),
            true,
            |_| {},
        );
        let seen = async {
            for _ in 0..10 {
                tokio::task::yield_now().await;
            }
            assert!(source.check_times.lock().unwrap().is_empty());

            // The window hides while the check waits for the unlock.
            visible.send_replace(false);
            screen.send_replace(false);
            for _ in 0..10 {
                tokio::task::yield_now().await;
            }
            assert!(source.check_times.lock().unwrap().is_empty());

            visible.send_replace(true);
            for _ in 0..10 {
                tokio::task::yield_now().await;
            }
        };
        tokio::select! {
            biased;
            () = background => unreachable!("the loop never ends"),
            () = seen => {}
        }

        assert_eq!(source.check_times.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn should_report_no_newer_version_when_the_source_finds_none() {
        let download = Download::new(FakeSource::new(&FakeTime::new(), vec![Ok(None)], vec![]));
        assert_eq!(
            download.ask(&tokio::sync::Mutex::new(())).await,
            Err(AppUpdateError::NoNewerVersion)
        );
    }

    #[tokio::test]
    async fn should_report_offline_when_the_source_cannot_connect() {
        let download = Download::new(FakeSource::new(
            &FakeTime::new(),
            vec![Err("offline")],
            vec![],
        ));
        assert_eq!(
            download.ask(&tokio::sync::Mutex::new(())).await,
            Err(AppUpdateError::Offline)
        );
    }

    #[tokio::test]
    async fn should_report_download_failed_when_the_download_fails() {
        let download = Download::new(FakeSource::new(
            &FakeTime::new(),
            vec![Ok(Some("1.1.0"))],
            vec![Err("bad signature")],
        ));
        assert_eq!(
            download.ask(&tokio::sync::Mutex::new(())).await,
            Err(AppUpdateError::DownloadFailed)
        );
    }

    fn write_record(dir: &tempfile::TempDir, contents: &str) {
        std::fs::write(dir.path().join(WAITING_FILE_NAME), contents).unwrap();
    }

    fn saved_record(dir: &tempfile::TempDir) -> (String, Timestamp) {
        let record = waiting_store(dir).load().expect("a readable record");
        (record.from_version, record.since)
    }

    #[tokio::test]
    async fn should_save_the_record_when_the_first_version_is_ready() {
        let run = run_loop(
            FakeTime::new(),
            vec![Ok(Some("1.1.0"))],
            vec![Ok(b"package".to_vec())],
        )
        .await;
        assert_eq!(saved_record(&run.dir), ("1.0.0".to_owned(), start()));
    }

    #[tokio::test]
    async fn should_keep_the_first_waiting_start_when_a_newer_version_is_ready() {
        let run = run_loop(
            FakeTime::new(),
            vec![Ok(Some("1.1.0")), Ok(Some("1.2.0"))],
            vec![Ok(b"one".to_vec()), Ok(b"two".to_vec())],
        )
        .await;
        let emitted = run.emitted.lock().unwrap();
        assert_eq!(emitted.len(), 2);
        assert_eq!(emitted[1].ready.as_ref().unwrap().version, "1.2.0");
        assert_eq!(
            emitted[1].ready.as_ref().unwrap().waiting_since,
            "2026-12-02T08:00:00Z"
        );
        assert_eq!(saved_record(&run.dir), ("1.0.0".to_owned(), start()));
    }

    #[test]
    fn should_delete_a_record_from_another_running_version_at_launch() {
        let dir = tempfile::tempdir().unwrap();
        write_record(
            &dir,
            r#"{"fromVersion":"0.9.0","since":"2026-12-01T09:00:00Z"}"#,
        );
        assert_eq!(waiting_store(&dir).resume(&v("1.0.0")), None);
        assert!(!dir.path().join(WAITING_FILE_NAME).exists());
    }

    #[tokio::test]
    async fn should_rewrite_an_unreadable_record_when_a_version_is_ready() {
        let dir = tempfile::tempdir().unwrap();
        write_record(&dir, "{\"fromVersion\":\"1.0.0\",\"si");
        let run = run_loop_in(
            dir,
            FakeTime::new(),
            vec![Ok(Some("1.1.0"))],
            vec![Ok(b"package".to_vec())],
        )
        .await;
        assert_eq!(saved_record(&run.dir), ("1.0.0".to_owned(), start()));
        assert_eq!(
            run.emitted.lock().unwrap()[0]
                .ready
                .as_ref()
                .unwrap()
                .waiting_since,
            "2026-12-02T08:00:00Z"
        );
    }

    #[tokio::test]
    async fn should_report_the_saved_waiting_start_after_a_relaunch() {
        let dir = tempfile::tempdir().unwrap();
        write_record(
            &dir,
            r#"{"fromVersion":"1.0.0","since":"2026-12-01T09:00:00Z"}"#,
        );
        let run = run_loop_in(
            dir,
            FakeTime::new(),
            vec![Ok(Some("1.1.0"))],
            vec![Ok(b"package".to_vec())],
        )
        .await;
        assert_eq!(
            run.state
                .lock()
                .unwrap()
                .status(true)
                .ready
                .unwrap()
                .waiting_since,
            "2026-12-01T09:00:00Z"
        );
        assert_eq!(
            saved_record(&run.dir).1,
            "2026-12-01T09:00:00Z".parse::<Timestamp>().unwrap()
        );
    }

    #[tokio::test]
    async fn should_install_from_the_saved_package_without_downloading_again() {
        let run = run_loop(
            FakeTime::new(),
            vec![Ok(Some("1.1.0"))],
            vec![Ok(b"package".to_vec())],
        )
        .await;
        let ready = run.state.lock().unwrap().begin_install().unwrap();
        let bytes = package_bytes(&run.source, &ready).await.unwrap();
        assert_eq!(bytes, b"package");
        assert_eq!(*run.source.downloaded.lock().unwrap(), vec![v("1.1.0")]);
    }

    #[tokio::test]
    async fn should_download_the_ready_version_again_when_its_package_is_gone() {
        let run = run_loop(
            FakeTime::new(),
            vec![Ok(Some("1.1.0"))],
            vec![Ok(b"package".to_vec()), Ok(b"fresh".to_vec())],
        )
        .await;
        let ready = run.state.lock().unwrap().begin_install().unwrap();
        // Another program emptied the cache folder after the download.
        PackageStore::new(run.dir.path().join("updates"))
            .clear()
            .unwrap();
        let bytes = package_bytes(&run.source, &ready).await.unwrap();
        assert_eq!(bytes, b"fresh");
        assert_eq!(
            *run.source.downloaded.lock().unwrap(),
            vec![v("1.1.0"), v("1.1.0")]
        );
    }

    #[tokio::test]
    async fn should_fail_an_install_by_why_the_new_download_failed() {
        for (reason, expected) in [
            ("offline", AppUpdateError::Offline),
            ("server error", AppUpdateError::DownloadFailed),
        ] {
            let run = run_loop(
                FakeTime::new(),
                vec![Ok(Some("1.1.0"))],
                vec![Ok(b"package".to_vec()), Err(reason)],
            )
            .await;
            let ready = run.state.lock().unwrap().begin_install().unwrap();
            PackageStore::remove(&ready.package).unwrap();
            assert_eq!(
                package_bytes(&run.source, &ready).await,
                Err(expected),
                "{reason}"
            );
        }
    }
}
