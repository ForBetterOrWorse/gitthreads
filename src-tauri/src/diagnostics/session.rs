use std::fs;
use std::path::{Path, PathBuf};

use super::{DiagEvent, record};

/// A file that exists while the app runs and is removed on a clean exit. Finding it at launch
/// means the last run ended unexpectedly.
pub struct SessionMarker {
    path: PathBuf,
}

impl SessionMarker {
    /// Records `app.previous_session` when the last run left its marker behind, then writes the
    /// marker for this run. Mock mode has its own marker, like its own data.
    pub fn begin(dir: &Path, mock_mode: bool) -> Self {
        let name = if mock_mode {
            "session-running-mock"
        } else {
            "session-running"
        };
        let marker = Self {
            path: dir.join(name),
        };
        if marker.mark_running() {
            record(DiagEvent::AppPreviousSession);
        }
        marker
    }

    /// Writes the marker and returns whether it was already there.
    fn mark_running(&self) -> bool {
        let existed = self.path.exists();
        // A data folder that cannot be written has no recovery here, and launch fails on the
        // database anyway.
        let _ = fs::write(&self.path, b"");
        existed
    }

    pub fn end(&self) {
        // A missing marker is normal, and an unwritable folder has no recovery.
        let _ = fs::remove_file(&self.path);
    }

    /// Puts the marker back when a restart that had removed it did not happen.
    pub fn resume(&self) {
        let _ = fs::write(&self.path, b"");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn should_report_an_unclean_exit_only_when_the_marker_was_left_behind() {
        let dir = tempfile::tempdir().expect("a temp dir");
        let marker = |mock| SessionMarker {
            path: dir.path().join(if mock {
                "session-running-mock"
            } else {
                "session-running"
            }),
        };
        let first = marker(false);
        assert!(!first.mark_running());
        assert!(first.mark_running(), "the first run never ended");
        first.end();
        assert!(!first.mark_running());
        assert!(!marker(true).mark_running(), "mock mode has its own marker");
    }
}
