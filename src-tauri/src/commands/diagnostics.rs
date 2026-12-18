use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Deserialize;
use ts_rs::TS;

use crate::diagnostics::event::{Frame, Frames, WebviewErrorType, WebviewSource};
use crate::diagnostics::validated::AssetName;
use crate::diagnostics::{self, DiagEvent};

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
}
