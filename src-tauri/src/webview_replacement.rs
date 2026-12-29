//! When the app asks its page to be replaced by a new webview, which frees memory WebKit holds
//! until a webview ends. Only macOS asks, because the problem was measured only there. The page
//! answers with `replace_webview`, or stays silent while it can't be replaced without losing
//! something the user had open.

use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, EventTarget, Manager};

use crate::diagnostics::{self, DiagEvent};
use crate::window;

/// The page is replaced when the UI's memory is above this, the window has had no focus for
/// `REPLACE_AFTER_UNFOCUSED` or is closed, and `REPLACE_WAIT` has passed since the last
/// replacement. The `URGENT_` numbers are a second way in, sooner and more often, for a UI that
/// has grown much larger.
const REPLACE_ABOVE_MB: u32 = 300;
const REPLACE_AFTER_UNFOCUSED: Duration = Duration::from_secs(5 * 60);
const REPLACE_WAIT: Duration = Duration::from_secs(60 * 60);
const URGENT_ABOVE_MB: u32 = 600;
const URGENT_AFTER_UNFOCUSED: Duration = Duration::from_secs(30);
const URGENT_WAIT: Duration = Duration::from_secs(10 * 60);

/// A new UI's memory can peak for more than a minute, so the reading that says what a replacement
/// left is taken no sooner than this after the new webview shows.
const SETTLE: Duration = Duration::from_secs(3 * 60);

const REPLACE_REQUESTED_EVENT: &str = "webview-replace-requested";

/// `unfocused` is how long the window has had no focus, or `None` while it has focus. `since_last`
/// is `None` before the first replacement.
fn may_replace(
    ui_mb: Option<u32>,
    unfocused: Option<Duration>,
    closed: bool,
    since_last: Option<Duration>,
) -> bool {
    let (Some(ui_mb), Some(unfocused)) = (ui_mb, unfocused) else {
        return false;
    };
    [
        (REPLACE_ABOVE_MB, REPLACE_AFTER_UNFOCUSED, REPLACE_WAIT),
        (URGENT_ABOVE_MB, URGENT_AFTER_UNFOCUSED, URGENT_WAIT),
    ]
    .into_iter()
    .any(|(above_mb, after_unfocused, wait)| {
        ui_mb > above_mb
            && (closed || unfocused >= after_unfocused)
            && since_last.is_none_or(|since| since >= wait)
    })
}

/// A shown replacement whose memory has not been read yet.
#[derive(Debug)]
struct Unread {
    label: String,
    before_mb: u32,
    shown_at: Instant,
}

/// The UI's memory before and after one replacement.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Replaced {
    before_mb: u32,
    after_mb: u32,
}

#[derive(Debug)]
struct Schedule {
    /// `None` while the window has focus.
    unfocused_since: Option<Instant>,
    /// The app hid the window.
    closed: bool,
    /// The UI's memory at the latest ask.
    asked_mb: Option<u32>,
    last_shown: Option<Instant>,
    unread: Option<Unread>,
}

impl Schedule {
    /// A launch that never gets focus counts from `now`.
    fn new(now: Instant) -> Self {
        Self {
            unfocused_since: Some(now),
            closed: false,
            asked_mb: None,
            last_shown: None,
            unread: None,
        }
    }

    fn focus_changed(&mut self, focused: bool, now: Instant) {
        if focused {
            self.unfocused_since = None;
        } else {
            self.unfocused_since.get_or_insert(now);
        }
    }

    /// Whether to ask the page now. A page that stays silent, or a replacement that is refused or
    /// canceled, starts no wait, so a later reading asks again.
    fn ask(&mut self, ui_mb: Option<u32>, now: Instant) -> bool {
        let allowed = may_replace(
            ui_mb,
            self.unfocused_since
                .map(|since| now.saturating_duration_since(since)),
            self.closed,
            self.last_shown
                .map(|shown| now.saturating_duration_since(shown)),
        );
        if allowed {
            self.asked_mb = ui_mb;
        }
        allowed
    }

    /// The replacement `label` is now the page on screen.
    fn shown(&mut self, label: &str, now: Instant) {
        self.last_shown = Some(now);
        self.unread = self.asked_mb.take().map(|before_mb| Unread {
            label: label.to_owned(),
            before_mb,
            shown_at: now,
        });
    }

    /// Takes a reading of the page `label`, and returns what a replacement did once its page has
    /// settled. A reading of any other page, such as another account's, ends the wait with nothing.
    fn after_reading(&mut self, label: &str, ui_mb: Option<u32>, now: Instant) -> Option<Replaced> {
        let unread = self.unread.take()?;
        if unread.label != label {
            return None;
        }
        match ui_mb {
            Some(after_mb) if now.saturating_duration_since(unread.shown_at) >= SETTLE => {
                Some(Replaced {
                    before_mb: unread.before_mb,
                    after_mb,
                })
            }
            _ => {
                self.unread = Some(unread);
                None
            }
        }
    }
}

/// Managed by the app from launch.
#[derive(Debug)]
pub struct ReplacementSchedule(Mutex<Schedule>);

impl Default for ReplacementSchedule {
    fn default() -> Self {
        Self(Mutex::new(Schedule::new(Instant::now())))
    }
}

fn schedule(app: &AppHandle) -> MutexGuard<'_, Schedule> {
    app.state::<ReplacementSchedule>()
        .inner()
        .0
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

pub fn focus_changed(app: &AppHandle, focused: bool) {
    schedule(app).focus_changed(focused, Instant::now());
}

/// The app hid the window (`closed`) or showed it again.
pub fn closed_changed(app: &AppHandle, closed: bool) {
    schedule(app).closed = closed;
}

pub fn replacement_shown(app: &AppHandle, label: &str) {
    schedule(app).shown(label, Instant::now());
}

/// Takes each memory reading of the current page: records what the last replacement did, and
/// asks the page to be replaced when it is time.
pub fn on_reading(app: &AppHandle, ui_mb: Option<u32>) {
    let Some(webview) = window::current_content(app) else {
        return;
    };
    // While a webview loads, a replacement would be refused.
    let loading = window::is_loading_content(app);
    let now = Instant::now();
    let (replaced, ask) = {
        let mut schedule = schedule(app);
        let replaced = schedule.after_reading(webview.label(), ui_mb, now);
        let ask = cfg!(target_os = "macos") && !loading && schedule.ask(ui_mb, now);
        (replaced, ask)
    };
    if let Some(Replaced {
        before_mb,
        after_mb,
    }) = replaced
    {
        diagnostics::record(DiagEvent::WebviewReplaced {
            before_mb,
            after_mb,
        });
    }
    if ask {
        let _ = app.emit_to(
            EventTarget::webview(webview.label()),
            REPLACE_REQUESTED_EVENT,
            (),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn secs(secs: u64) -> Duration {
        Duration::from_secs(secs)
    }

    #[test]
    fn should_allow_a_replacement_only_past_a_memory_focus_and_wait_limit() {
        const MIN_5: Duration = secs(300);
        const HOUR: Duration = secs(3600);
        const MIN_10: Duration = secs(600);
        let cases = [
            ("at 300 MB", Some(300), Some(HOUR), false, None, false),
            ("above 300 MB", Some(301), Some(MIN_5), false, None, true),
            (
                "under 5 minutes",
                Some(301),
                Some(secs(299)),
                false,
                None,
                false,
            ),
            (
                "at 600 MB, under 5 minutes",
                Some(600),
                Some(secs(30)),
                false,
                None,
                false,
            ),
            (
                "above 600 MB at 30 seconds",
                Some(601),
                Some(secs(30)),
                false,
                None,
                true,
            ),
            (
                "above 600 MB under 30 seconds",
                Some(601),
                Some(secs(29)),
                false,
                None,
                false,
            ),
            ("closed", Some(301), Some(secs(0)), true, None, true),
            (
                "closed at 300 MB",
                Some(300),
                Some(secs(0)),
                true,
                None,
                false,
            ),
            ("focused", Some(900), None, false, None, false),
            ("focused and closed", Some(900), None, true, None, false),
            (
                "an hour after the last",
                Some(301),
                Some(MIN_5),
                false,
                Some(HOUR),
                true,
            ),
            (
                "under an hour after the last",
                Some(301),
                Some(MIN_5),
                false,
                Some(secs(3599)),
                false,
            ),
            (
                "10 minutes after, above 600 MB",
                Some(601),
                Some(secs(30)),
                false,
                Some(MIN_10),
                true,
            ),
            (
                "under 10 minutes after",
                Some(601),
                Some(MIN_5),
                false,
                Some(secs(599)),
                false,
            ),
            (
                "closed, under the wait",
                Some(601),
                Some(MIN_5),
                true,
                Some(secs(599)),
                false,
            ),
            ("no reading", None, Some(HOUR), true, None, false),
        ];
        for (name, ui_mb, unfocused, closed, since_last, expected) in cases {
            assert_eq!(
                may_replace(ui_mb, unfocused, closed, since_last),
                expected,
                "{name}"
            );
        }
    }

    #[test]
    fn should_count_the_time_without_focus_from_launch_or_from_the_last_focus() {
        let launch = Instant::now();
        let mut schedule = Schedule::new(launch);
        assert!(schedule.ask(Some(301), launch + secs(300)), "never focused");

        schedule.focus_changed(true, launch + secs(400));
        assert!(!schedule.ask(Some(901), launch + secs(9000)), "focused");

        schedule.focus_changed(false, launch + secs(10_000));
        schedule.focus_changed(false, launch + secs(10_200));
        assert!(!schedule.ask(Some(301), launch + secs(10_299)));
        assert!(schedule.ask(Some(301), launch + secs(10_300)));
    }

    #[test]
    fn should_start_a_wait_only_for_a_replacement_that_showed() {
        let launch = Instant::now();
        let mut schedule = Schedule::new(launch);
        let asked = launch + secs(300);
        assert!(schedule.ask(Some(301), asked));
        assert!(
            schedule.ask(Some(301), asked + secs(30)),
            "refused or canceled"
        );

        schedule.shown("content-1", asked + secs(31));
        assert!(!schedule.ask(Some(301), asked + secs(60)));
        assert!(schedule.ask(Some(301), asked + secs(31 + 3600)));
    }

    /// A schedule whose replacement `content-1`, asked for at 700 MB, shows at `shown`.
    fn replaced(shown: Instant) -> Schedule {
        let mut schedule = Schedule::new(shown - secs(300));
        assert!(schedule.ask(Some(700), shown));
        schedule.shown("content-1", shown);
        schedule
    }

    #[test]
    fn should_report_a_replacement_once_from_the_first_settled_reading() {
        let shown = Instant::now() + secs(300);
        let mut schedule = replaced(shown);
        let early = shown + secs(179);
        assert_eq!(schedule.after_reading("content-1", Some(400), early), None);
        assert_eq!(
            schedule.after_reading("content-1", None, shown + secs(180)),
            None
        );
        assert_eq!(
            schedule.after_reading("content-1", Some(90), shown + secs(210)),
            Some(Replaced {
                before_mb: 700,
                after_mb: 90
            })
        );
        assert_eq!(
            schedule.after_reading("content-1", Some(95), shown + secs(240)),
            None
        );
    }

    #[test]
    fn should_report_nothing_once_another_page_shows() {
        let shown = Instant::now() + secs(300);
        let mut schedule = replaced(shown);
        assert_eq!(
            schedule.after_reading("content-2", Some(80), shown + secs(30)),
            None
        );
        assert_eq!(
            schedule.after_reading("content-1", Some(90), shown + secs(210)),
            None
        );
    }
}
