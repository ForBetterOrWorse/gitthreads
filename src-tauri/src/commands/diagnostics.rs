use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Deserialize;
use tauri::{AppHandle, Manager, Webview};
use ts_rs::TS;

use crate::diagnostics::event::{
    Frame, Frames, MaybeMb, OsVersion, WebviewErrorType, WebviewSource,
};
use crate::diagnostics::memory;
use crate::diagnostics::validated::AssetName;
use crate::diagnostics::{self, DiagEvent};
use crate::state::AppState;

/// A repeat of an error recorded this recently is dropped, so a render loop can't fill the log.
const REPEAT_WINDOW: Duration = Duration::from_secs(10);
/// More distinct errors than this within the window are dropped too, which also bounds memory.
const MAX_RECENT: usize = 32;

/// An error the webview caught, without its message: only its class and stack positions.
#[derive(Debug, Clone, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct WebviewErrorReport {
    pub source: WebviewSource,
    pub error_type: WebviewErrorType,
    pub frames: Vec<WebviewFrame>,
    pub external_frames: u32,
}

/// One stack frame in one of the app's bundled scripts: the file name, line, and column.
#[derive(Debug, Clone, Deserialize, TS)]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct WebviewFrame {
    pub asset: String,
    pub line: u32,
    pub column: u32,
}

type RepeatKey = (WebviewErrorType, Option<Frame>);

static RECENT: Mutex<Vec<(RepeatKey, Instant)>> = Mutex::new(Vec::new());

#[tauri::command]
pub async fn record_webview_error(report: WebviewErrorReport) {
    let (key, event) = to_event(report);
    let admitted = admit(
        &mut RECENT.lock().expect("the repeat list is not poisoned"),
        key,
        Instant::now(),
    );
    if admitted {
        diagnostics::record(event);
    }
}

/// The page calls this when content on screen grows or shrinks across the height where WebKit changes
/// how it draws. It carries no data.
#[tauri::command]
pub async fn record_height_crossing(webview: Webview) {
    memory::record_height_crossing(webview.label());
}

/// The webview is untrusted, so a frame whose file name isn't a bundled script name is counted as
/// external instead of recorded. The rest of the report still says where the error came from.
fn to_event(report: WebviewErrorReport) -> (RepeatKey, DiagEvent) {
    let mut external_frames = report.external_frames;
    let mut frames = Vec::new();
    for frame in report.frames {
        match AssetName::new(&frame.asset) {
            Some(asset) => frames.push(Frame {
                asset,
                line: frame.line,
                column: frame.column,
            }),
            None => external_frames = external_frames.saturating_add(1),
        }
    }
    let key = (report.error_type, frames.first().cloned());
    let event = DiagEvent::WebviewError {
        source: report.source,
        error_type: report.error_type,
        frames: Frames::new(frames),
        external_frames,
    };
    (key, event)
}

/// Whether to record an error with this type and top frame at `now`, remembering it if so.
fn admit(recent: &mut Vec<(RepeatKey, Instant)>, key: RepeatKey, now: Instant) -> bool {
    recent.retain(|(_, at)| now.duration_since(*at) < REPEAT_WINDOW);
    if recent.len() >= MAX_RECENT || recent.iter().any(|(seen, _)| *seen == key) {
        return false;
    }
    recent.push((key, now));
    true
}

/// The most characters the shared text may hold, so it fits in a GitHub issue body.
const MAX_LOG_TEXT_CHARS: usize = 60_000;
const LOG_UNREADABLE: &str = "The log file couldn't be read.";

/// The text the user can read and share: a header with the version, system, and memory, then the
/// log lines, oldest first. Every part comes from typed events or our own constants, so it holds
/// no user data. A log that can't be read is said so in the text.
#[tauri::command]
pub async fn get_diagnostic_log(app: AppHandle) -> String {
    let header = header(
        MaybeMb(memory::app_mb()),
        MaybeMb(memory::ui_sample(&app).await.map(|ui| ui.mb)),
    );
    let stem = diagnostics::log_file_stem(app.state::<AppState>().config.mock_mode);
    let dir = app.path().app_log_dir().ok();
    let lines = tauri::async_runtime::spawn_blocking(move || read_log_lines(dir.as_deref()?, stem))
        .await
        .ok()
        .flatten();
    match lines {
        Some(lines) => compose(&header, &lines, MAX_LOG_TEXT_CHARS),
        None => format!("{header}\n\n{LOG_UNREADABLE}"),
    }
}

fn header(app_mb: MaybeMb, ui_mb: MaybeMb) -> String {
    let os_version = OsVersion::from(&tauri_plugin_os::version());
    let megabytes = |mb: MaybeMb| match mb.0 {
        Some(_) => format!("{mb} MB"),
        None => mb.to_string(),
    };
    format!(
        "GitThreads {}\nOS: {} {os_version}\nArchitecture: {}\nMemory: app {}, UI {}",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS,
        std::env::consts::ARCH,
        megabytes(app_mb),
        megabytes(ui_mb),
    )
}

/// True for `<stem>_<yyyy-mm-dd_hh-mm-ss>.log` and `<stem>_<yyyy-mm-dd_hh-mm-ss>_<n>.log`, the
/// names `tauri-plugin-log` gives a rotated file. The `_` after the stem keeps `gitthreads` from
/// matching `gitthreads-mock_...`.
fn is_rotated_name(name: &str, stem: &str) -> bool {
    let Some(rest) = name
        .strip_prefix(stem)
        .and_then(|rest| rest.strip_prefix('_'))
        .and_then(|rest| rest.strip_suffix(".log"))
    else {
        return false;
    };
    let (date, counter) = match rest.split_at_checked(19) {
        Some((date, "")) => (date, None),
        Some((date, tail)) => (date, tail.strip_prefix('_')),
        None => return false,
    };
    let digits = |text: &str| !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit());
    let date_ok = date.len() == 19
        && date.bytes().enumerate().all(|(i, b)| match i {
            4 | 7 | 13 | 16 => b == b'-',
            10 => b == b'_',
            _ => b.is_ascii_digit(),
        });
    date_ok && counter.is_none_or(digits) && (counter.is_some() || rest.len() == 19)
}

/// The older rotated file's lines, then the active file's. `None` when the active file can't be
/// read. A missing or unreadable older file adds nothing.
fn read_log_lines(dir: &Path, stem: &str) -> Option<Vec<String>> {
    let active = std::fs::read_to_string(dir.join(format!("{stem}.log"))).ok()?;
    let mut rotated: Vec<String> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
        .filter(|name| is_rotated_name(name, stem))
        .collect();
    // The dates sort as text, and a `_<n>` suffix sorts after the same second without one.
    rotated.sort();
    let older = rotated
        .last()
        .and_then(|name| std::fs::read_to_string(dir.join(name)).ok())
        .unwrap_or_default();
    Some(
        older
            .lines()
            .chain(active.lines())
            .filter(|line| !line.is_empty())
            .map(str::to_owned)
            .collect(),
    )
}

/// The header, a blank line, then as many of the newest lines as fit in `cap` characters. The
/// header is never cut, and neither is a line: the oldest whole lines go first.
fn compose(header: &str, lines: &[String], cap: usize) -> String {
    // Each line costs its length plus a newline, except the last, which has none: hence the +1.
    let mut budget = (cap + 1).saturating_sub(header.chars().count() + 2);
    let mut kept = 0;
    for line in lines.iter().rev() {
        let cost = line.chars().count() + 1;
        if cost > budget {
            break;
        }
        budget -= cost;
        kept += 1;
    }
    if kept == 0 {
        return header.to_owned();
    }
    let start = lines.len() - kept;
    format!("{header}\n\n{}", lines[start..].join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(asset: &str, line: u32) -> WebviewFrame {
        WebviewFrame {
            asset: asset.to_owned(),
            line,
            column: 7,
        }
    }

    fn report(error_type: WebviewErrorType, frames: Vec<WebviewFrame>) -> WebviewErrorReport {
        WebviewErrorReport {
            source: WebviewSource::Render,
            error_type,
            frames,
            external_frames: 1,
        }
    }

    fn key(error_type: WebviewErrorType, asset: &str, line: u32) -> RepeatKey {
        to_event(report(error_type, vec![frame(asset, line)])).0
    }

    #[test]
    fn should_drop_a_repeat_of_the_same_type_and_top_frame_for_ten_seconds() {
        let start = Instant::now();
        let mut recent = Vec::new();
        let first = key(WebviewErrorType::TypeError, "index-Bx3k9.js", 10);
        assert!(admit(&mut recent, first.clone(), start));
        assert!(!admit(
            &mut recent,
            first.clone(),
            start + Duration::from_secs(9)
        ));
        assert!(admit(
            &mut recent,
            key(WebviewErrorType::TypeError, "index-Bx3k9.js", 11),
            start + Duration::from_secs(9)
        ));
        assert!(admit(
            &mut recent,
            key(WebviewErrorType::RangeError, "index-Bx3k9.js", 10),
            start + Duration::from_secs(9)
        ));
        assert!(admit(&mut recent, first, start + Duration::from_secs(10)));
    }

    #[test]
    fn should_hold_at_most_the_capped_number_of_recent_errors() {
        let start = Instant::now();
        let mut recent = Vec::new();
        for line in 0..40 {
            admit(
                &mut recent,
                key(WebviewErrorType::Error, "index-Bx3k9.js", line),
                start,
            );
        }
        assert_eq!(recent.len(), MAX_RECENT);
        assert!(admit(
            &mut recent,
            key(WebviewErrorType::Error, "index-Bx3k9.js", 99),
            start + REPEAT_WINDOW
        ));
    }

    #[test]
    fn should_count_a_frame_with_a_bad_file_name_as_external() {
        let (_, event) = to_event(report(
            WebviewErrorType::TypeError,
            vec![
                frame("/Users/canary/app.js", 1),
                frame("https://canary.example/x.js", 2),
                frame("canary name.js", 3),
                frame("index-Bx3k9.js", 4),
            ],
        ));
        assert_eq!(
            event.to_string(),
            "webview.error source=render type=TypeError frames=index-Bx3k9.js:4:7 external_frames=4"
        );
    }

    #[test]
    fn should_key_repeats_on_the_first_frame_that_passes_validation() {
        let (key, _) = to_event(report(
            WebviewErrorType::Error,
            vec![frame("../canary.js", 1), frame("index-Bx3k9.js", 2)],
        ));
        assert_eq!(key.1.map(|top| top.line), Some(2));
    }

    fn lines(texts: &[&str]) -> Vec<String> {
        texts.iter().map(|text| (*text).to_owned()).collect()
    }

    #[test]
    fn should_trim_the_oldest_whole_lines_to_fit_the_cap() {
        // (header, lines, cap, expected)
        let cases: [(&str, &[&str], usize, &str); 5] = [
            ("H", &["aaa", "bbb"], 100, "H\n\naaa\nbbb"),
            // 1 + 2 + 3 + 1 + 3 = 10 characters exactly.
            ("H", &["aaa", "bbb"], 10, "H\n\naaa\nbbb"),
            ("H", &["aaa", "bbb"], 9, "H\n\nbbb"),
            ("H", &["aaa", "bbb"], 5, "H"),
            ("H", &[], 100, "H"),
        ];
        for (header, texts, cap, expected) in cases {
            assert_eq!(compose(header, &lines(texts), cap), expected, "cap {cap}");
        }
    }

    #[test]
    fn should_keep_a_header_longer_than_the_cap() {
        assert_eq!(compose("HEADER", &lines(&["aaa"]), 3), "HEADER");
    }

    #[test]
    fn should_match_only_the_rotated_files_of_the_same_log() {
        let cases = [
            ("gitthreads_2026-12-17_09-41-07.log", "gitthreads", true),
            ("gitthreads_2026-12-17_09-41-07_2.log", "gitthreads", true),
            ("gitthreads.log", "gitthreads", false),
            (
                "gitthreads-mock_2026-12-17_09-41-07.log",
                "gitthreads",
                false,
            ),
            ("gitthreads-mock.log", "gitthreads", false),
            (
                "gitthreads_2026-12-17_09-41-07.log",
                "gitthreads-mock",
                false,
            ),
            (
                "gitthreads-mock_2026-12-17_09-41-07.log",
                "gitthreads-mock",
                true,
            ),
            ("gitthreads_notes.log", "gitthreads", false),
            (
                "gitthreads_2026-12-17_09-41-07.log.bak",
                "gitthreads",
                false,
            ),
        ];
        for (name, stem, expected) in cases {
            assert_eq!(is_rotated_name(name, stem), expected, "{name} for {stem}");
        }
    }
}
