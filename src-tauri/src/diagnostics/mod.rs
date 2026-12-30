//! A local log of what went wrong, written through `tauri-plugin-log`. It never holds user data:
//! every line is built from an `event::DiagEvent`, whose fields are enums, numbers, flags, literals
//! from our code, and the checked types in `validated`. No function takes free text, with one
//! exception: `debug_line` prints a formatted line to stderr in debug builds only. It never goes
//! through the `log` crate, so it never reaches the file, and it does not exist in release builds.

pub mod event;
pub mod memory;
pub mod session;
pub mod validated;

use jiff::Timestamp;
use log::LevelFilter;
use tauri::Runtime;
use tauri::plugin::TauriPlugin;
use tauri_plugin_log::{RotationStrategy, Target, TargetKind};

use crate::timestamp::rfc3339_secs;

pub use event::DiagEvent;
use event::FailureKind;

/// The log target of every diagnostics line. The plugin's filter matches it against each record,
/// so `record` and the plugin builder must use this one constant.
pub const TARGET: &str = "diagnostics";

const MAX_FILE_BYTES: u128 = 512 * 1024;

pub fn record(event: DiagEvent) {
    log::log!(target: TARGET, event.level(), "{event}");
}

/// The kind of a repeating check's last failure, so one that keeps failing the same way writes one
/// line.
#[derive(Debug, Default)]
pub struct LastFailure(Option<FailureKind>);

impl LastFailure {
    /// Records `event` unless the failure before it had the same kind.
    pub fn failed(&mut self, kind: FailureKind, event: DiagEvent) {
        if self.0.replace(kind) != Some(kind) {
            record(event);
        }
    }

    pub fn succeeded(&mut self) {
        self.0 = None;
    }
}

/// Prints one line to stderr in debug builds, for a developer watching the terminal. The line may
/// carry request paths, so it bypasses the `log` crate and is never written to the log file.
#[cfg(debug_assertions)]
pub fn debug_line(line: std::fmt::Arguments) {
    eprintln!("{line}");
}

/// Records where the app panicked, then lets the previous hook run. It never reads the panic
/// message, which can quote user data. Release builds abort right after the hook, so the line is
/// flushed to the file first.
pub fn install_panic_hook() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if let Some(location) = info.location() {
            record(DiagEvent::Crash {
                at: location.into(),
            });
        }
        log::logger().flush();
        previous(info);
    }));
}

/// The file name, without `.log`, of the log in the app's log folder. The plugin writes it and
/// the log viewer reads it, so both take it from here. Mock and real runs never share a file.
pub fn log_file_stem(mock_mode: bool) -> &'static str {
    if mock_mode {
        "gitthreads-mock"
    } else {
        "gitthreads"
    }
}

/// The plugin that writes diagnostics lines to `gitthreads.log` (`gitthreads-mock.log` in mock
/// mode) in the app's log folder. It has no stdout target, because MCP mode speaks over stdio, and
/// it drops every record that is not ours.
pub fn plugin<R: Runtime>(mock_mode: bool) -> TauriPlugin<R> {
    let file_name = log_file_stem(mock_mode);
    tauri_plugin_log::Builder::new()
        .clear_targets()
        .target(Target::new(TargetKind::LogDir {
            file_name: Some(file_name.into()),
        }))
        .level(LevelFilter::Off)
        .level_for(TARGET, LevelFilter::Info)
        .max_file_size(MAX_FILE_BYTES)
        // The count is of older files and leaves out the active one: 1 keeps the active file and
        // one older file.
        .rotation_strategy(RotationStrategy::KeepSome(1))
        .format(|out, message, record| {
            out.finish(format_args!(
                "{} {:<5} {}",
                rfc3339_secs(Timestamp::now()),
                record.level(),
                message
            ));
        })
        .build()
}

#[cfg(test)]
pub(crate) mod test_log {
    use std::sync::{Mutex, OnceLock};
    use std::thread::{self, ThreadId};

    use log::{LevelFilter, Log, Metadata, Record};

    use super::TARGET;

    struct Capture(Mutex<Vec<(ThreadId, String)>>);

    impl Log for Capture {
        fn enabled(&self, metadata: &Metadata) -> bool {
            metadata.target() == TARGET
        }

        fn log(&self, record: &Record) {
            if self.enabled(record.metadata()) {
                self.0
                    .lock()
                    .expect("the capture lock is not poisoned")
                    .push((
                        thread::current().id(),
                        format!("{} {}", record.level(), record.args()),
                    ));
            }
        }

        fn flush(&self) {}
    }

    fn capture() -> &'static Capture {
        static CAPTURE: OnceLock<Capture> = OnceLock::new();
        let capture = CAPTURE.get_or_init(|| Capture(Mutex::new(Vec::new())));
        // Installing succeeds once per test binary and every later call is the same logger.
        if log::set_logger(capture).is_ok() {
            log::set_max_level(LevelFilter::Info);
        }
        capture
    }

    /// Runs `work` and returns the diagnostics lines (level, then text) logged while it ran. Tests
    /// run in parallel, so a caller picks its own line out of the result by its event name.
    pub(crate) fn lines_during(work: impl FnOnce()) -> Vec<String> {
        let capture = capture();
        let before = capture.0.lock().expect("lock").len();
        work();
        capture.0.lock().expect("lock")[before..]
            .iter()
            .map(|(_, line)| line.clone())
            .collect()
    }

    /// Like `lines_during`, but only the lines logged on the calling thread, for a test whose line
    /// has nothing that tells it from another test's.
    pub(crate) fn lines_on_this_thread(work: impl FnOnce()) -> Vec<String> {
        let capture = capture();
        let before = capture.0.lock().expect("lock").len();
        work();
        capture.0.lock().expect("lock")[before..]
            .iter()
            .filter(|(thread, _)| *thread == thread::current().id())
            .map(|(_, line)| line.clone())
            .collect()
    }
}

#[cfg(test)]
mod planted_names;

#[cfg(test)]
mod tests {
    use super::event::*;
    use super::validated::*;
    use super::*;

    /// Event fields may hold only values defined in our code, so no event can carry a name, title,
    /// or error text from GitHub. The checked types in `validated` are the only owners of text and
    /// live apart from the events. This test fails when an owned or borrowed text type, a path, or
    /// an open-ended value enters `event.rs`. A `str` is allowed only as `&'static str`, a literal
    /// compiled into the app.
    #[test]
    fn should_hold_no_free_text_in_diagnostic_events() {
        let source = include_str!("event.rs");
        let open_ended =
            regex::Regex::new(r"\b(String|Cow|OsString|PathBuf|Path|Value)\b|Box<dyn").unwrap();
        let text = regex::Regex::new(r"\bstr\b").unwrap();
        for (number, line) in source.lines().enumerate() {
            let code = line.split("//").next().unwrap_or_default();
            if let Some(found) = open_ended.find(code) {
                panic!(
                    "event.rs:{} holds `{}`; events take enums, numbers, literals, and validated types",
                    number + 1,
                    found.as_str()
                );
            }
            for found in text.find_iter(code) {
                assert!(
                    code[..found.start()].ends_with("&'static "),
                    "event.rs:{} holds a `str` that is not `&'static str`",
                    number + 1
                );
            }
        }
    }

    /// Output goes through the diagnostic log, so a line written anywhere else would skip its
    /// privacy rules. The MCP server has no log file and keeps its own stderr lines.
    #[test]
    fn should_write_to_the_log_only_from_diagnostics() {
        // Assembled from parts so this file does not contain the names it forbids elsewhere.
        let forbidden =
            regex::Regex::new(&format!(r"\b{}::|\b(e?print(ln)?|{})!", "log", "dbg")).unwrap();
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut seen = 0;
        let mut stack = vec![root.clone()];
        while let Some(dir) = stack.pop() {
            for entry in std::fs::read_dir(&dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    stack.push(path);
                    continue;
                }
                if path.extension().is_none_or(|extension| extension != "rs") {
                    continue;
                }
                seen += 1;
                let relative = path.strip_prefix(&root).unwrap();
                if relative.starts_with("diagnostics") || relative.starts_with("mcp") {
                    continue;
                }
                let source = std::fs::read_to_string(&path).unwrap();
                for (number, line) in source.lines().enumerate() {
                    let code = line.split("//").next().unwrap_or_default();
                    if let Some(found) = forbidden.find(code) {
                        panic!(
                            "{}:{} uses `{}`; write through `diagnostics` instead",
                            relative.display(),
                            number + 1,
                            found.as_str()
                        );
                    }
                }
            }
        }
        assert!(root.join("main.rs").exists(), "main.rs is not under src");
        assert!(seen > 50, "only {seen} source files found");
    }

    #[test]
    fn should_list_every_event_and_field_in_the_diagnostic_log_doc() {
        let source = include_str!("event.rs");
        let display = &source[source
            .find("impl fmt::Display for DiagEvent")
            .expect("event.rs has no Display for DiagEvent")..];
        let name = regex::Regex::new(r#""([a-z][a-z_]*(?:\.[a-z_]+)?)[ "]"#).unwrap();
        let doc = include_str!("../../../docs/diagnostic-log.md");
        let names: Vec<&str> = name
            .captures_iter(display)
            .map(|found| found.get(1).unwrap().as_str())
            .collect();
        for name in &names {
            assert!(
                doc.contains(&format!("| `{name}`")),
                "docs/diagnostic-log.md has no row for `{name}`"
            );
        }
        assert!(names.len() > 20, "only {} events found", names.len());
        let field = regex::Regex::new(r"\b([a-z_]+)=").unwrap();
        let fields: Vec<&str> = field
            .captures_iter(display)
            .map(|found| found.get(1).unwrap().as_str())
            .collect();
        for field in &fields {
            assert!(
                doc.contains(&format!("`{field}`")) || doc.contains(&format!("`{field}=")),
                "docs/diagnostic-log.md does not describe the field `{field}`"
            );
        }
        assert!(fields.len() > 30, "only {} fields found", fields.len());
    }

    #[test]
    fn should_print_each_field_and_leave_out_a_missing_optional_one() {
        let started = |os_version| DiagEvent::AppStarted {
            version: "0.9.0",
            os: "macos",
            os_version,
            arch: "aarch64",
            mock: false,
        };
        let failed = |status| DiagEvent::RequestFailed {
            api: Api::Graphql,
            op: "ActivityBatch",
            kind: FailureKind::ServerError,
            status,
            gql_type: None,
            line: None,
        };
        let ended = |last_ui_mb| DiagEvent::WebviewEnded {
            reason: WebviewEndReason::Unknown,
            last_ui_mb: MaybeMb(last_ui_mb),
        };
        let memory_changed = |drawings| DiagEvent::MemoryChanged {
            app_mb: 48,
            ui_mb: MaybeMb(Some(531)),
            threads: 261,
            webviews: 1,
            drawings,
        };
        let opened = |migrated_from, size_mb| DiagEvent::DbOpened {
            schema_version: 13,
            migrated_from,
            size_mb,
        };
        let backup_failed = |reason| DiagEvent::BackupFailed {
            op: BackupOp::Import,
            kind: FailureKind::BadBody,
            reason,
        };
        let sync_failed = |kind, cause| DiagEvent::SyncFailed {
            stage: "poll",
            kind,
            consecutive: 2,
            cause,
        };
        let expired = |status| DiagEvent::SessionExpired {
            reason: ExpiryReason::RefreshRefused,
            status,
        };
        let news = |kind, status| DiagEvent::NewsCheckFailed {
            source: NewsSource::Blog,
            kind,
            status,
        };
        let github_status = |kind, status| DiagEvent::StatusCheckFailed { kind, status };
        let known = |major, minor, patch| OsVersion::Known {
            major,
            minor,
            patch,
        };
        let cases = [
            (
                sync_failed(FailureKind::Offline, Some(OfflineCause::Dns)),
                "sync.failed stage=poll kind=offline consecutive=2 cause=dns",
            ),
            (
                sync_failed(FailureKind::ServerError, None),
                "sync.failed stage=poll kind=server_error consecutive=2",
            ),
            (
                started(known(15, 2, 0)),
                "app.started version=0.9.0 os=macos os_version=15.2 arch=aarch64 mock=false",
            ),
            (
                started(known(15, 2, 1)),
                "app.started version=0.9.0 os=macos os_version=15.2.1 arch=aarch64 mock=false",
            ),
            (
                started(OsVersion::Unknown),
                "app.started version=0.9.0 os=macos os_version=unknown arch=aarch64 mock=false",
            ),
            (
                failed(Some(502)),
                "request.failed api=graphql op=ActivityBatch kind=server_error status=502",
            ),
            (
                failed(None),
                "request.failed api=graphql op=ActivityBatch kind=server_error",
            ),
            (
                DiagEvent::RequestFailed {
                    api: Api::Graphql,
                    op: "IssueConversation",
                    kind: FailureKind::GraphqlError,
                    status: Some(200),
                    gql_type: Some(crate::diagnostics::event::GqlErrorType::InsufficientScopes),
                    line: Some(724),
                },
                "request.failed api=graphql op=IssueConversation kind=graphql_error status=200 gql_type=insufficient_scopes line=724",
            ),
            (
                ended(Some(1890)),
                "webview.ended reason=unknown last_ui_mb=1890",
            ),
            (
                ended(None),
                "webview.ended reason=unknown last_ui_mb=unknown",
            ),
            (
                memory_changed(Some(Drawings {
                    graphics_mb: MaybeMb(Some(266)),
                    height_crossings: 12,
                })),
                "memory.changed app_mb=48 ui_mb=531 threads=261 webviews=1 graphics_mb=266 height_crossings=12",
            ),
            (
                memory_changed(None),
                "memory.changed app_mb=48 ui_mb=531 threads=261 webviews=1",
            ),
            (
                opened(Some(12), Some(4)),
                "db.opened schema_version=13 migrated_from=12 size_mb=4",
            ),
            (
                opened(None, Some(0)),
                "db.opened schema_version=13 size_mb=0",
            ),
            (opened(None, None), "db.opened schema_version=13"),
            (
                backup_failed(Some(ImportRefusal::Url)),
                "backup.failed op=import kind=bad_body reason=url",
            ),
            (backup_failed(None), "backup.failed op=import kind=bad_body"),
            (
                expired(Some(200)),
                "session.expired reason=refresh_refused status=200",
            ),
            (expired(None), "session.expired reason=refresh_refused"),
            (
                news(FailureKind::ServerError, Some(502)),
                "news.check_failed source=blog kind=server_error status=502",
            ),
            (
                news(FailureKind::Offline, None),
                "news.check_failed source=blog kind=offline",
            ),
            (
                github_status(FailureKind::ClientError, Some(404)),
                "status.check_failed kind=client_error status=404",
            ),
            (
                github_status(FailureKind::BadBody, None),
                "status.check_failed kind=bad_body",
            ),
        ];
        for (event, expected) in cases {
            assert_eq!(event.to_string(), expected);
        }
    }

    #[test]
    fn should_record_the_panic_location_and_never_its_message() {
        install_panic_hook();
        let lines = test_log::lines_during(|| {
            let _ = std::panic::catch_unwind(|| panic!("canary-repo secret"));
        });
        assert!(
            lines
                .iter()
                .any(|line| line.starts_with("ERROR crash at=src/diagnostics/mod.rs:")),
            "{lines:?}"
        );
        assert!(lines.iter().all(|line| !line.contains("canary")));
    }

    #[test]
    fn should_print_webview_frames_and_the_count_of_external_ones() {
        let frame = |line, column| Frame {
            asset: AssetName::new("index-Bx3k9.js").expect("a bundled script name"),
            line,
            column,
        };
        let event = DiagEvent::WebviewError {
            source: WebviewSource::Render,
            error_type: WebviewErrorType::TypeError,
            frames: Frames::new([frame(1, 48213), frame(1, 12007)]),
            external_frames: 2,
        };
        assert_eq!(
            event.to_string(),
            "webview.error source=render type=TypeError \
             frames=index-Bx3k9.js:1:48213,index-Bx3k9.js:1:12007 external_frames=2"
        );
    }

    #[test]
    fn should_keep_at_most_twenty_webview_frames() {
        let frame = |line| Frame {
            asset: AssetName::new("a.js").expect("a bundled script name"),
            line,
            column: 1,
        };
        let event = DiagEvent::WebviewError {
            source: WebviewSource::Uncaught,
            error_type: WebviewErrorType::Error,
            frames: Frames::new((1..=30).map(frame)),
            external_frames: 0,
        };
        assert_eq!(event.to_string().matches("a.js:").count(), 20);
    }
}
