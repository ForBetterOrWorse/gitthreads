//! Every event the log can hold. A field is an enum defined here, a number, a flag, a timestamp,
//! a literal from our code, or a checked type from `validated`, so no line can carry user data.

use std::fmt;

use log::Level;
use serde::Deserialize;
use ts_rs::TS;

use super::validated::{AssetName, CodeLocation, FieldPath};

const MAX_FRAMES: usize = 20;

/// An enum whose values print as the given snake_case words.
macro_rules! words {
    ($(#[$meta:meta])* $name:ident { $($variant:ident => $word:literal),+ $(,)? }) => {
        $(#[$meta])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq)]
        pub enum $name {
            $($variant),+
        }

        impl $name {
            pub fn as_str(self) -> &'static str {
                match self {
                    $(Self::$variant => $word),+
                }
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(self.as_str())
            }
        }
    };
}

words! {
    /// Why a request, check, or step did not work, without GitHub's wording.
    FailureKind {
        Offline => "offline",
        RateLimited => "rate_limited",
        Unauthorized => "unauthorized",
        NotFound => "not_found",
        Forbidden => "forbidden",
        ServerError => "server_error",
        ClientError => "client_error",
        GraphqlError => "graphql_error",
        BadBody => "bad_body",
        SignInUnreadable => "sign_in_unreadable",
        Io => "io",
        Database => "database",
        BadSignature => "bad_signature",
        NotPermitted => "not_permitted",
        Other => "other",
    }
}

words! { Api { Rest => "rest", Graphql => "graphql" } }
words! {
    /// What kept a sync from reaching GitHub.
    OfflineCause {
        Dns => "dns",
        ConnectTimeout => "connect_timeout",
        Connect => "connect",
        BodyTimeout => "body_timeout",
        Timeout => "timeout",
        TokenRefresh => "token_refresh",
    }
}
words! {
    /// The `type` of a GitHub GraphQL error. Types the app doesn't act on are `Other`, so GitHub's
    /// text never reaches the log.
    GqlErrorType {
        InsufficientScopes => "insufficient_scopes",
        Other => "other",
        Untyped => "untyped",
    }
}
words! {
    /// What kind of database or file error stopped an open, a read, or a write.
    DbFailureKind {
        Busy => "busy",
        Corrupt => "corrupt",
        ReadOnly => "read_only",
        DiskFull => "disk_full",
        CannotOpen => "cannot_open",
        Other => "other",
    }
}
words! { DbOp { Read => "read", Write => "write" } }
words! { SignInMethod { Token => "token", DeviceFlow => "device_flow" } }
words! { EraseStep {
    Marker => "marker",
    Credential => "credential",
    Pointer => "pointer",
    Store => "store",
    Folder => "folder",
} }
words! { CredentialOp { Read => "read", Write => "write", Delete => "delete" } }
words! {
    /// Why a sign-in attempt failed, for failures the user's own input didn't cause.
    SignInFailureKind {
        Offline => "offline",
        RateLimited => "rate_limited",
        ServerError => "server_error",
        DiskFull => "disk_full",
        CredentialStore => "credential_store",
        Storage => "storage",
        ScopeMismatch => "scope_mismatch",
        Disabled => "disabled",
        Other => "other",
    }
}
words! { ExpiryReason {
    RefreshRefused => "refresh_refused",
    RefreshExpired => "refresh_expired",
    TokenRefused => "token_refused",
    CredentialMissing => "credential_missing",
} }
words! { RateLimitResource {
    Core => "core",
    Graphql => "graphql",
    Search => "search",
    Other => "other",
} }
words! { CheckKind {
    Activity => "activity",
    Advisory => "advisory",
    Branch => "branch",
    CheckStatus => "check_status",
    CiRun => "ci_run",
    Deployment => "deployment",
    WorkflowWait => "workflow_wait",
} }
words! {
    /// Why an activity check run ended with threads still queued: GraphQL points left fell low,
    /// the run spent its share of points, or the next poll came due.
    CheckStop {
        BudgetLow => "budget_low",
        RunBudget => "run_budget",
        Deadline => "deadline",
    }
}
words! { QueuedAction {
    MarkRead => "mark_read",
    MarkDone => "mark_done",
    Unsubscribe => "unsubscribe",
    Subscribe => "subscribe",
} }
words! { NewsSource { Changelog => "changelog", Blog => "blog" } }
words! { UpdateStep {
    Check => "check",
    Download => "download",
    Install => "install",
    Cleanup => "cleanup",
} }
words! { BackupOp { Export => "export", Import => "import" } }
words! {
    /// Why an import refused a file. A fixed word only, never anything read from the file.
    ImportRefusal {
        NotABackup => "not_a_backup",
        TooNew => "too_new",
        TooOld => "too_old",
        Truncated => "truncated",
        Shape => "shape",
        SidebarRow => "sidebar_row",
        AlertRule => "alert_rule",
        AutoDoneRule => "auto_done_rule",
        OwnerType => "owner_type",
        ReminderTime => "reminder_time",
        ThreadId => "thread_id",
        RepoName => "repo_name",
        Url => "url",
        OtherAccount => "other_account",
        Constraint => "constraint",
    }
}
words! { WindowStep {
    Tray => "tray",
    BuildWebview => "build_webview",
    ClearBrowsingData => "clear_browsing_data",
    RemoveStore => "remove_store",
    ScreenLock => "screen_lock",
} }
words! {
    /// Why the UI's web content process ended, as far as the platform says.
    WebviewEndReason {
        Crashed => "crashed",
        OutOfMemory => "out_of_memory",
        Unresponsive => "unresponsive",
        Other => "other",
        Unknown => "unknown",
    }
}

/// A megabyte count the platform may refuse to give, printed as `unknown` then.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MaybeMb(pub Option<u32>);

impl fmt::Display for MaybeMb {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.0 {
            Some(mb) => write!(f, "{mb}"),
            None => f.write_str("unknown"),
        }
    }
}

/// What tells the WebKit bug that keeps old drawings from another memory problem: the drawn part of
/// the UI's memory, and how often content on screen crossed the height that sets the bug off.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Drawings {
    pub graphics_mb: MaybeMb,
    pub height_crossings: u32,
}

/// Where in the webview an error surfaced. Arrives over IPC, so an unknown value is refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum WebviewSource {
    Render,
    Uncaught,
    Rejection,
}

impl WebviewSource {
    fn as_str(self) -> &'static str {
        match self {
            Self::Render => "render",
            Self::Uncaught => "uncaught",
            Self::Rejection => "rejection",
        }
    }
}

/// The class of a thrown value. Arrives over IPC, so an unknown value is refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, TS)]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum WebviewErrorType {
    Error,
    TypeError,
    RangeError,
    ReferenceError,
    SyntaxError,
    EvalError,
    URIError,
    AggregateError,
    DOMException,
    Other,
    NonError,
}

impl WebviewErrorType {
    fn as_str(self) -> &'static str {
        match self {
            Self::Error => "Error",
            Self::TypeError => "TypeError",
            Self::RangeError => "RangeError",
            Self::ReferenceError => "ReferenceError",
            Self::SyntaxError => "SyntaxError",
            Self::EvalError => "EvalError",
            Self::URIError => "URIError",
            Self::AggregateError => "AggregateError",
            Self::DOMException => "DOMException",
            Self::Other => "Other",
            Self::NonError => "NonError",
        }
    }
}

/// The operating system version as numbers. A rolling or custom release name is free text, so it
/// is never kept.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OsVersion {
    Known { major: u64, minor: u64, patch: u64 },
    Unknown,
}

impl From<&tauri_plugin_os::Version> for OsVersion {
    fn from(version: &tauri_plugin_os::Version) -> Self {
        match version {
            tauri_plugin_os::Version::Semantic(major, minor, patch) => Self::Known {
                major: *major,
                minor: *minor,
                patch: *patch,
            },
            _ => Self::Unknown,
        }
    }
}

impl fmt::Display for OsVersion {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match *self {
            Self::Known {
                major,
                minor,
                patch: 0,
            } => write!(f, "{major}.{minor}"),
            Self::Known {
                major,
                minor,
                patch,
            } => write!(f, "{major}.{minor}.{patch}"),
            Self::Unknown => f.write_str("unknown"),
        }
    }
}

/// One line of a webview stack: a bundled script, a line, and a column.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Frame {
    pub asset: AssetName,
    pub line: u32,
    pub column: u32,
}

/// At most 20 frames, the top of the stack first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Frames(Vec<Frame>);

impl Frames {
    pub fn new(frames: impl IntoIterator<Item = Frame>) -> Self {
        Self(frames.into_iter().take(MAX_FRAMES).collect())
    }
}

/// One line of the log, without its time and level prefix.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DiagEvent {
    AppStarted {
        version: &'static str,
        os: &'static str,
        os_version: OsVersion,
        arch: &'static str,
        mock: bool,
    },
    AppPreviousSession,
    AppExit,
    DbOpened {
        schema_version: u32,
        migrated_from: Option<u32>,
        size_mb: Option<u32>,
    },
    DbOpenFailed {
        kind: DbFailureKind,
    },
    DbFailed {
        op: DbOp,
        kind: DbFailureKind,
    },
    SessionSignedIn {
        method: SignInMethod,
    },
    SessionSignedOut,
    SignInFailed {
        method: SignInMethod,
        kind: SignInFailureKind,
    },
    /// The session went from signed in to an expired sign-in. `status` is set when an HTTP answer
    /// caused it.
    SessionExpired {
        reason: ExpiryReason,
        status: Option<u16>,
    },
    CredentialFailed {
        op: CredentialOp,
    },
    SessionErase {
        step: EraseStep,
        ok: bool,
    },
    RequestFailed {
        api: Api,
        op: &'static str,
        kind: FailureKind,
        status: Option<u16>,
        gql_type: Option<GqlErrorType>,
        line: Option<u32>,
    },
    RateLimitHold {
        resource: RateLimitResource,
        resume_in_secs: u64,
    },
    RateLimitCleared,
    ParseFailed {
        op: &'static str,
        type_name: &'static str,
        path: Option<FieldPath>,
    },
    SyncFailed {
        stage: &'static str,
        kind: FailureKind,
        consecutive: u32,
        cause: Option<OfflineCause>,
    },
    SyncRecovered {
        after: u32,
    },
    /// The launch's full walk finished. `away_secs` is the time since the last successful sync,
    /// absent on an account's first launch.
    SyncLaunched {
        pages: u32,
        new_threads: u32,
        away_secs: Option<u64>,
    },
    /// The check version changed, so every live thread goes back in the activity-check queue.
    SyncRecheckAll {
        threads: u32,
    },
    /// The first sync after sign-in ended: every thread had its first activity check.
    SyncFirstDone,
    /// The first activity check run in a row that ended with threads still queued.
    ChecksBacklog {
        left: u32,
        /// How many of `left` are live threads still held out of the inbox for their first check.
        held: u32,
        stop: CheckStop,
    },
    /// An activity check run's outcomes that the inbox does not show: threads that stayed quiet on
    /// housekeeping, Done threads that came back or stayed Done, and checks counted as a real
    /// update because the check could not tell. Written only when one of the counts is not zero.
    ChecksRun {
        quiet: u32,
        revived: u32,
        stayed_done: u32,
        window_cut: u32,
        unreadable: u32,
    },
    /// A run emptied the queue after `after` runs in a row that left threads.
    ChecksCaughtUp {
        after: u32,
    },
    CheckFailed {
        check: CheckKind,
        kind: FailureKind,
    },
    ActionFailed {
        action: QueuedAction,
        kind: FailureKind,
        attempt: u32,
    },
    NewsCheckFailed {
        source: NewsSource,
        kind: FailureKind,
        status: Option<u16>,
    },
    StatusCheckFailed {
        kind: FailureKind,
        status: Option<u16>,
    },
    UpdateFailed {
        step: UpdateStep,
        kind: FailureKind,
    },
    BackupFailed {
        op: BackupOp,
        kind: FailureKind,
        reason: Option<ImportRefusal>,
    },
    WindowFailed {
        step: WindowStep,
        kind: FailureKind,
    },
    Crash {
        at: CodeLocation,
    },
    WebviewError {
        source: WebviewSource,
        error_type: WebviewErrorType,
        frames: Frames,
        external_frames: u32,
    },
    MemoryChanged {
        app_mb: u32,
        ui_mb: MaybeMb,
        threads: u32,
        webviews: u32,
        /// Only on macOS, where the bug is.
        drawings: Option<Drawings>,
    },
    WebviewEnded {
        reason: WebviewEndReason,
        last_ui_mb: MaybeMb,
    },
    WebviewReplaced {
        before_mb: u32,
        after_mb: u32,
    },
}

impl DiagEvent {
    pub fn level(&self) -> Level {
        match self {
            Self::AppStarted { .. }
            | Self::AppExit
            | Self::DbOpened { .. }
            | Self::SessionSignedIn { .. }
            | Self::SessionSignedOut
            | Self::RateLimitCleared
            | Self::SyncRecovered { .. }
            | Self::SyncLaunched { .. }
            | Self::SyncRecheckAll { .. }
            | Self::SyncFirstDone
            | Self::ChecksBacklog { .. }
            | Self::ChecksRun { .. }
            | Self::ChecksCaughtUp { .. }
            | Self::NewsCheckFailed { .. }
            | Self::StatusCheckFailed { .. }
            | Self::MemoryChanged { .. }
            | Self::WebviewReplaced { .. } => Level::Info,
            Self::SessionErase { ok: true, .. } => Level::Info,
            Self::AppPreviousSession
            | Self::DbFailed { .. }
            | Self::SignInFailed { .. }
            | Self::SessionExpired { .. }
            | Self::CredentialFailed { .. }
            | Self::RequestFailed { .. }
            | Self::RateLimitHold { .. }
            | Self::SyncFailed { .. }
            | Self::CheckFailed { .. }
            | Self::ActionFailed { .. }
            | Self::UpdateFailed { .. }
            | Self::BackupFailed { .. }
            | Self::WindowFailed { .. }
            | Self::WebviewEnded { .. } => Level::Warn,
            Self::DbOpenFailed { .. }
            | Self::SessionErase { ok: false, .. }
            | Self::ParseFailed { .. }
            | Self::Crash { .. }
            | Self::WebviewError { .. } => Level::Error,
        }
    }
}

impl fmt::Display for DiagEvent {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::AppStarted {
                version,
                os,
                os_version,
                arch,
                mock,
            } => write!(
                f,
                "app.started version={version} os={os} os_version={os_version} arch={arch} \
                 mock={mock}"
            ),
            Self::AppPreviousSession => f.write_str("app.previous_session ended=unexpectedly"),
            Self::AppExit => f.write_str("app.exit"),
            Self::DbOpened {
                schema_version,
                migrated_from,
                size_mb,
            } => {
                write!(f, "db.opened schema_version={schema_version}")?;
                if let Some(from) = migrated_from {
                    write!(f, " migrated_from={from}")?;
                }
                if let Some(size) = size_mb {
                    write!(f, " size_mb={size}")?;
                }
                Ok(())
            }
            Self::DbOpenFailed { kind } => write!(f, "db.open_failed kind={kind}"),
            Self::DbFailed { op, kind } => write!(f, "db.failed op={op} kind={kind}"),
            Self::SessionSignedIn { method } => write!(f, "session.signed_in method={method}"),
            Self::SessionSignedOut => f.write_str("session.signed_out"),
            Self::SignInFailed { method, kind } => {
                write!(f, "session.sign_in_failed method={method} kind={kind}")
            }
            Self::SessionExpired { reason, status } => {
                write!(f, "session.expired reason={reason}")?;
                if let Some(status) = status {
                    write!(f, " status={status}")?;
                }
                Ok(())
            }
            Self::CredentialFailed { op } => write!(f, "credential.failed op={op}"),
            Self::SessionErase { step, ok } => write!(f, "session.erase step={step} ok={ok}"),
            Self::RequestFailed {
                api,
                op,
                kind,
                status,
                gql_type,
                line,
            } => {
                write!(f, "request.failed api={api} op={op} kind={kind}")?;
                if let Some(status) = status {
                    write!(f, " status={status}")?;
                }
                if let Some(gql_type) = gql_type {
                    write!(f, " gql_type={gql_type}")?;
                }
                if let Some(line) = line {
                    write!(f, " line={line}")?;
                }
                Ok(())
            }
            Self::RateLimitHold {
                resource,
                resume_in_secs,
            } => write!(
                f,
                "rate_limit.hold resource={resource} resume_in_secs={resume_in_secs}"
            ),
            Self::RateLimitCleared => f.write_str("rate_limit.cleared"),
            Self::ParseFailed {
                op,
                type_name,
                path,
            } => {
                write!(f, "parse.failed op={op} type={type_name}")?;
                if let Some(path) = path {
                    write!(f, " path={path}")?;
                }
                Ok(())
            }
            Self::SyncFailed {
                stage,
                kind,
                consecutive,
                cause,
            } => {
                write!(
                    f,
                    "sync.failed stage={stage} kind={kind} consecutive={consecutive}"
                )?;
                if let Some(cause) = cause {
                    write!(f, " cause={cause}")?;
                }
                Ok(())
            }
            Self::SyncRecovered { after } => write!(f, "sync.recovered after={after}"),
            Self::SyncLaunched {
                pages,
                new_threads,
                away_secs,
            } => {
                write!(f, "sync.launched pages={pages} new_threads={new_threads}")?;
                if let Some(away) = away_secs {
                    write!(f, " away_secs={away}")?;
                }
                Ok(())
            }
            Self::SyncRecheckAll { threads } => write!(f, "sync.recheck_all threads={threads}"),
            Self::SyncFirstDone => f.write_str("sync.first_done"),
            Self::ChecksBacklog { left, held, stop } => {
                write!(f, "checks.backlog left={left} held={held} stop={stop}")
            }
            Self::ChecksRun {
                quiet,
                revived,
                stayed_done,
                window_cut,
                unreadable,
            } => write!(
                f,
                "checks.run quiet={quiet} revived={revived} stayed_done={stayed_done} window_cut={window_cut} unreadable={unreadable}"
            ),
            Self::ChecksCaughtUp { after } => write!(f, "checks.caught_up after={after}"),
            Self::CheckFailed { check, kind } => {
                write!(f, "check.failed check={check} kind={kind}")
            }
            Self::ActionFailed {
                action,
                kind,
                attempt,
            } => write!(
                f,
                "action.failed action={action} kind={kind} attempt={attempt}"
            ),
            Self::NewsCheckFailed {
                source,
                kind,
                status,
            } => {
                write!(f, "news.check_failed source={source} kind={kind}")?;
                if let Some(status) = status {
                    write!(f, " status={status}")?;
                }
                Ok(())
            }
            Self::StatusCheckFailed { kind, status } => {
                write!(f, "status.check_failed kind={kind}")?;
                if let Some(status) = status {
                    write!(f, " status={status}")?;
                }
                Ok(())
            }
            Self::UpdateFailed { step, kind } => {
                write!(f, "update.failed step={step} kind={kind}")
            }
            Self::BackupFailed { op, kind, reason } => {
                write!(f, "backup.failed op={op} kind={kind}")?;
                if let Some(reason) = reason {
                    write!(f, " reason={reason}")?;
                }
                Ok(())
            }
            Self::WindowFailed { step, kind } => {
                write!(f, "window.failed step={step} kind={kind}")
            }
            Self::Crash { at } => write!(f, "crash at={at}"),
            Self::WebviewError {
                source,
                error_type,
                frames,
                external_frames,
            } => {
                write!(
                    f,
                    "webview.error source={} type={}",
                    source.as_str(),
                    error_type.as_str()
                )?;
                if !frames.0.is_empty() {
                    f.write_str(" frames=")?;
                    for (position, frame) in frames.0.iter().enumerate() {
                        if position > 0 {
                            f.write_str(",")?;
                        }
                        write!(f, "{}:{}:{}", frame.asset, frame.line, frame.column)?;
                    }
                }
                if *external_frames > 0 {
                    write!(f, " external_frames={external_frames}")?;
                }
                Ok(())
            }
            Self::MemoryChanged {
                app_mb,
                ui_mb,
                threads,
                webviews,
                drawings,
            } => {
                write!(
                    f,
                    "memory.changed app_mb={app_mb} ui_mb={ui_mb} threads={threads} webviews={webviews}"
                )?;
                if let Some(Drawings {
                    graphics_mb,
                    height_crossings,
                }) = drawings
                {
                    write!(
                        f,
                        " graphics_mb={graphics_mb} height_crossings={height_crossings}"
                    )?;
                }
                Ok(())
            }
            Self::WebviewEnded { reason, last_ui_mb } => {
                write!(f, "webview.ended reason={reason} last_ui_mb={last_ui_mb}")
            }
            Self::WebviewReplaced {
                before_mb,
                after_mb,
            } => write!(
                f,
                "webview.replaced before_mb={before_mb} after_mb={after_mb}"
            ),
        }
    }
}
