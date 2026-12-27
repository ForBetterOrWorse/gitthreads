//! Reads a GitHub CI notification title and picks the workflow run it was about. GitHub's CI
//! notifications carry no run id, so the title, the signed-in user, and the time are all there is
//! to match on.

use jiff::{SignedDuration, Timestamp};
use serde::Deserialize;

use crate::dto::{CiConclusion, CiJob, CiRunOutcome};
use crate::error::AppError;
use crate::github::api_path::ApiPath;
use crate::github::limits::RequestError;
use crate::links::require_github;

/// How long before the notification a run may have finished. GitHub delivers a notification some
/// seconds after the run ends; the window is kept narrow so a second failed run of the same
/// workflow a few minutes later does not match the first thread.
pub const WINDOW_BEFORE: SignedDuration = SignedDuration::from_mins(2);
/// How long after the notification a run may have finished, to absorb clock differences.
pub const WINDOW_AFTER: SignedDuration = SignedDuration::from_mins(1);

const TITLE_BRANCH_SUFFIX: &str = " branch";
const TITLE_BRANCH_SEPARATOR: &str = " for ";
const TITLE_RUN_MARKER: &str = " workflow run";
const TITLE_ATTEMPT_MARKER: &str = ", Attempt #";

/// The outcome phrases GitHub writes in CI notification titles. No phrase is a suffix of another,
/// so at most one matches.
const TITLE_OUTCOMES: [(&str, CiRunOutcome); 5] = [
    ("succeeded", CiRunOutcome::Success),
    ("failed", CiRunOutcome::Failure),
    ("failed at startup", CiRunOutcome::StartupFailure),
    ("cancelled", CiRunOutcome::Cancelled),
    ("skipped", CiRunOutcome::Skipped),
];

/// The parts of a CI notification title.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CiTitle {
    pub workflow_name: String,
    /// The run attempt the notification is about. A title without `, Attempt #<n>` is about the
    /// first attempt.
    pub attempt: i64,
    pub outcome: CiRunOutcome,
    pub branch: String,
}

#[derive(Debug, PartialEq, Deserialize)]
pub struct RawRunActor {
    pub login: String,
}

#[derive(Debug, PartialEq, Deserialize)]
pub struct RawRunCommit {
    pub message: String,
}

/// One entry of `workflow_runs` in the Actions runs response. `conclusion` stays a string because
/// GitHub may add values.
#[derive(Debug, PartialEq, Deserialize)]
pub struct RawRun {
    pub id: i64,
    pub name: Option<String>,
    pub head_branch: Option<String>,
    pub conclusion: Option<String>,
    pub updated_at: String,
    /// The latest attempt. A re-run keeps the run's id and raises this.
    pub run_attempt: Option<i64>,
    pub triggering_actor: Option<RawRunActor>,
    pub run_number: i64,
    pub html_url: String,
    pub head_sha: String,
    pub head_commit: Option<RawRunCommit>,
    pub run_started_at: Option<String>,
    /// What started the run, such as `push`. A string because GitHub may add values.
    pub event: String,
}

/// The Actions runs response.
#[derive(Debug, Deserialize)]
pub struct RawRunsResponse {
    pub workflow_runs: Vec<RawRun>,
}

#[derive(Debug, Deserialize)]
pub struct RawStep {
    pub name: String,
    pub conclusion: Option<String>,
}

/// One entry of `jobs` in the Actions jobs response. Conclusions stay strings because GitHub may
/// add values.
#[derive(Debug, Deserialize)]
pub struct RawJob {
    pub name: String,
    pub conclusion: Option<String>,
    pub started_at: Option<String>,
    pub completed_at: Option<String>,
    pub html_url: Option<String>,
    pub steps: Option<Vec<RawStep>>,
}

/// The Actions jobs response. `total_count` can exceed `jobs.len()`.
#[derive(Debug, Deserialize)]
pub struct RawJobsResponse {
    pub total_count: i64,
    pub jobs: Vec<RawJob>,
}

/// Maps a job from GitHub. A conclusion this app does not know becomes `None`. A job without a
/// page of its own links to `run_html_url`. A link off github.com is refused.
pub fn ci_job(raw: RawJob, run_html_url: &str) -> Result<CiJob, AppError> {
    let failed_step = raw
        .steps
        .unwrap_or_default()
        .into_iter()
        .find(|step| step.conclusion.as_deref() == Some(CiConclusion::Failure.github_value()))
        .map(|step| step.name);
    Ok(CiJob {
        name: raw.name,
        conclusion: raw
            .conclusion
            .as_deref()
            .and_then(CiConclusion::from_github_value),
        started_at: raw.started_at,
        completed_at: raw.completed_at,
        html_url: require_github(raw.html_url.unwrap_or_else(|| run_html_url.to_owned()))?,
        failed_step,
    })
}

/// The result of matching a title against a page of runs.
#[derive(Debug, PartialEq)]
pub enum RunMatch<'a> {
    One(&'a RawRun),
    None,
    Many,
}

/// Parses `<workflow name> workflow run[, Attempt #<n>] <outcome> for <branch> branch`. It reads
/// from the end because the workflow name may contain spaces and even " for ". An unrecognized
/// outcome gives `None`, so the thread keeps its plain pane.
pub fn parse_title(title: &str) -> Option<CiTitle> {
    let rest = title.strip_suffix(TITLE_BRANCH_SUFFIX)?;
    let (rest, branch) = rest.rsplit_once(TITLE_BRANCH_SEPARATOR)?;
    if branch.is_empty() || branch.contains(char::is_whitespace) {
        return None;
    }
    let (rest, outcome) = TITLE_OUTCOMES.iter().find_map(|&(phrase, outcome)| {
        let rest = rest.strip_suffix(phrase)?.strip_suffix(' ')?;
        Some((rest, outcome))
    })?;
    let (workflow_name, attempt) = match rest.strip_suffix(TITLE_RUN_MARKER) {
        Some(name) => (name, 1),
        None => {
            let (rest, digits) = rest.rsplit_once(TITLE_ATTEMPT_MARKER)?;
            if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            let attempt = digits.parse::<i64>().ok().filter(|n| *n >= 1)?;
            (rest.strip_suffix(TITLE_RUN_MARKER)?, attempt)
        }
    };
    if workflow_name.is_empty() {
        return None;
    }
    Some(CiTitle {
        workflow_name: workflow_name.to_string(),
        attempt,
        outcome,
        branch: branch.to_string(),
    })
}

/// Picks the run a notification was about. GitHub notifies whoever triggered the run, so the
/// viewer must be the triggering actor. A run lists only its latest attempt, so a run re-run since
/// the notification no longer fits. A run whose `updated_at` does not parse is excluded.
pub fn match_runs<'a>(
    title: &CiTitle,
    viewer_login: &str,
    notified_at: Timestamp,
    runs: &'a [RawRun],
) -> RunMatch<'a> {
    let mut fitting = fitting_runs(title, viewer_login, notified_at, runs);
    match (fitting.next(), fitting.next()) {
        (None, _) => RunMatch::None,
        (Some(run), None) => RunMatch::One(run),
        (Some(_), Some(_)) => RunMatch::Many,
    }
}

fn fitting_runs<'a>(
    title: &CiTitle,
    viewer_login: &str,
    notified_at: Timestamp,
    runs: &'a [RawRun],
) -> impl Iterator<Item = &'a RawRun> {
    let earliest = notified_at - WINDOW_BEFORE;
    let latest = notified_at + WINDOW_AFTER;
    runs.iter().filter(move |run| {
        run.name.as_deref() == Some(title.workflow_name.as_str())
            && run.head_branch.as_deref() == Some(title.branch.as_str())
            && run.conclusion.as_deref() == Some(title.outcome.github_value())
            && run.run_attempt == Some(title.attempt)
            && is_triggered_by(run, viewer_login)
            && run
                .updated_at
                .parse::<Timestamp>()
                .is_ok_and(|at| (earliest..=latest).contains(&at))
    })
}

fn is_triggered_by(run: &RawRun, login: &str) -> bool {
    run.triggering_actor
        .as_ref()
        .is_some_and(|actor| actor.login == login)
}

/// The commit a notification's run was for.
#[derive(Debug, PartialEq, Eq)]
pub struct RunCommit<'a> {
    pub sha: &'a str,
    /// Whether a pull request started a run of this commit in this repository.
    pub from_pull_request: bool,
}

/// The commit of the runs that fit a notification. `None` when no run fits, or the fitting runs are
/// for different commits.
pub fn run_commit<'a>(
    title: &CiTitle,
    viewer_login: &str,
    notified_at: Timestamp,
    runs: &'a [RawRun],
) -> Option<RunCommit<'a>> {
    let mut fitting = fitting_runs(title, viewer_login, notified_at, runs);
    let sha = fitting.next()?.head_sha.as_str();
    fitting.all(|run| run.head_sha == sha).then(|| RunCommit {
        sha,
        from_pull_request: runs
            .iter()
            .any(|run| run.head_sha == sha && PULL_REQUEST_EVENTS.contains(&run.event.as_str())),
    })
}

/// Whether a notification is about a pull request the viewer is working on: a run that fits it has
/// the same commit as a run the viewer triggered through a pull request. The commit ties in
/// workflows that start on `push`. It also settles a notification that several runs fit, because
/// `push` and `pull_request` runs of one workflow often finish together.
pub fn is_from_viewer_pr(
    title: &CiTitle,
    viewer_login: &str,
    notified_at: Timestamp,
    runs: &[RawRun],
) -> bool {
    fitting_runs(title, viewer_login, notified_at, runs).any(|fitting| {
        runs.iter().any(|run| {
            PULL_REQUEST_EVENTS.contains(&run.event.as_str())
                && run.head_sha == fitting.head_sha
                && is_triggered_by(run, viewer_login)
        })
    })
}

/// The fields of a matched run that the conversation pane shows. `html_url` is on github.com.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MatchedRun {
    pub id: i64,
    pub run_number: i64,
    pub html_url: String,
    pub head_sha: String,
    pub commit_headline: String,
    pub started_at: Option<String>,
}

/// The run a notification was about, read from one page of runs. The sync's link step stores it
/// and the conversation pane reads it back, so both see the same match.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CiMatch {
    One(MatchedRun),
    None,
    Many,
}

/// Runs `match_runs` and keeps the fields of the one run that fits. A run link off github.com is
/// refused.
pub fn resolve_match(
    title: &CiTitle,
    viewer_login: &str,
    notified_at: Timestamp,
    runs: &[RawRun],
) -> Result<CiMatch, AppError> {
    Ok(match match_runs(title, viewer_login, notified_at, runs) {
        RunMatch::One(run) => CiMatch::One(MatchedRun {
            id: run.id,
            run_number: run.run_number,
            html_url: require_github(run.html_url.clone())?,
            head_sha: run.head_sha.clone(),
            commit_headline: run
                .head_commit
                .as_ref()
                .and_then(|commit| commit.message.lines().next())
                .unwrap_or_default()
                .to_owned(),
            started_at: run.run_started_at.clone(),
        }),
        RunMatch::None => CiMatch::None,
        RunMatch::Many => CiMatch::Many,
    })
}

/// The run events that a pull request starts.
const PULL_REQUEST_EVENTS: [&str; 2] = ["pull_request", "pull_request_target"];

const CI_RUNS_PER_PAGE: &str = "30";

/// The request for the completed runs on `branch`. The conversation pane and the sync's
/// link step both send it, so they read the same runs.
pub fn runs_request_path(owner: &str, name: &str, branch: &str) -> Result<ApiPath, RequestError> {
    let path = ApiPath::with_segments("/repos/{}/{}/actions/runs", &[owner, name])?;
    Ok(path.with_query(&[
        ("branch", branch),
        ("status", "completed"),
        ("per_page", CI_RUNS_PER_PAGE),
    ]))
}

#[cfg(test)]
mod tests {
    use super::*;

    const CAPTURED_TITLE: &str =
        "Notification test workflow run failed for test/ci-notification branch";

    fn at(value: &str) -> Timestamp {
        value.parse::<Timestamp>().unwrap()
    }

    fn title() -> CiTitle {
        parse_title(CAPTURED_TITLE).unwrap()
    }

    fn run(id: i64, updated_at: &str) -> RawRun {
        RawRun {
            id,
            name: Some("Notification test".to_string()),
            head_branch: Some("test/ci-notification".to_string()),
            conclusion: Some("failure".to_string()),
            updated_at: updated_at.to_string(),
            run_attempt: Some(1),
            triggering_actor: Some(RawRunActor {
                login: "octocat".to_string(),
            }),
            run_number: id,
            html_url: format!("https://github.com/o/r/actions/runs/{id}"),
            head_sha: "abc".to_string(),
            head_commit: None,
            run_started_at: None,
            event: "push".to_string(),
        }
    }

    #[test]
    fn should_tie_a_notification_to_the_viewers_pull_request_by_commit() {
        let push = || run(1, "2026-12-04T12:59:52Z");
        let pull_request = |id: i64, updated_at: &str| RawRun {
            event: "pull_request".to_string(),
            ..run(id, updated_at)
        };
        let earlier = "2026-12-04T12:50:00Z";
        let other_commit = RawRun {
            head_sha: "def".to_string(),
            ..pull_request(2, earlier)
        };
        let other_actor = RawRun {
            triggering_actor: Some(RawRunActor {
                login: "someone-else".to_string(),
            }),
            ..pull_request(2, earlier)
        };
        let cases = [
            (
                "pull request run",
                vec![pull_request(1, "2026-12-04T12:59:52Z")],
                true,
            ),
            ("push run alone", vec![push()], false),
            (
                "push run on the pull request's commit",
                vec![push(), pull_request(2, earlier)],
                true,
            ),
            (
                "push and pull request runs that both fit",
                vec![push(), pull_request(2, "2026-12-04T12:59:50Z")],
                true,
            ),
            (
                "pull request run on another commit",
                vec![push(), other_commit],
                false,
            ),
            (
                "pull request run by another person",
                vec![push(), other_actor],
                false,
            ),
            ("no fitting run", vec![pull_request(1, earlier)], false),
        ];
        for (name, runs, expected) in cases {
            assert_eq!(
                is_from_viewer_pr(&title(), "octocat", at(NOTIFIED), &runs),
                expected,
                "{name}"
            );
        }
    }

    fn matched_id(runs: &[RawRun], notified_at: &str) -> Option<i64> {
        match match_runs(&title(), "octocat", at(notified_at), runs) {
            RunMatch::One(run) => Some(run.id),
            _ => None,
        }
    }

    const NOTIFIED: &str = "2026-12-04T13:00:14Z";

    #[test]
    fn should_parse_the_captured_title() {
        let parsed = parse_title(CAPTURED_TITLE).unwrap();
        assert_eq!(parsed.workflow_name, "Notification test");
        assert_eq!(parsed.branch, "test/ci-notification");
        assert_eq!(parsed.outcome, CiRunOutcome::Failure);
        assert_eq!(parsed.attempt, 1);
    }

    #[test]
    fn should_parse_every_title_form() {
        let cases = [
            (
                "CI workflow run succeeded for main branch",
                CiRunOutcome::Success,
                1,
            ),
            (
                "CI workflow run failed for main branch",
                CiRunOutcome::Failure,
                1,
            ),
            (
                "CI workflow run failed at startup for main branch",
                CiRunOutcome::StartupFailure,
                1,
            ),
            (
                "CI workflow run cancelled for main branch",
                CiRunOutcome::Cancelled,
                1,
            ),
            (
                "CI workflow run skipped for main branch",
                CiRunOutcome::Skipped,
                1,
            ),
            (
                "CI workflow run, Attempt #3 failed for main branch",
                CiRunOutcome::Failure,
                3,
            ),
            (
                "CI workflow run, Attempt #2 failed at startup for main branch",
                CiRunOutcome::StartupFailure,
                2,
            ),
            (
                "CI workflow run, Attempt #12 succeeded for main branch",
                CiRunOutcome::Success,
                12,
            ),
        ];
        for (title, outcome, attempt) in cases {
            let parsed = parse_title(title).unwrap_or_else(|| panic!("{title:?}"));
            assert_eq!(parsed.workflow_name, "CI", "{title:?}");
            assert_eq!(parsed.branch, "main", "{title:?}");
            assert_eq!(parsed.outcome, outcome, "{title:?}");
            assert_eq!(parsed.attempt, attempt, "{title:?}");
        }
    }

    #[test]
    fn should_parse_a_name_with_many_spaces_and_a_branch_with_many_slashes() {
        let parsed =
            parse_title("Build and test all the things workflow run failed for feat/a/b/c branch")
                .unwrap();
        assert_eq!(parsed.workflow_name, "Build and test all the things");
        assert_eq!(parsed.branch, "feat/a/b/c");
    }

    #[test]
    fn should_keep_for_inside_the_workflow_name() {
        let parsed = parse_title("Deploy for prod workflow run failed for main branch").unwrap();
        assert_eq!(parsed.workflow_name, "Deploy for prod");
        assert_eq!(parsed.branch, "main");
    }

    #[test]
    fn should_reject_titles_it_cannot_read() {
        let cases = [
            "Notification test workflow run unknown-status for main branch",
            "Notification test workflow run timed out for main branch",
            "Notification test workflow run, Attempt #0 failed for main branch",
            "Notification test workflow run, Attempt #+2 failed for main branch",
            "Notification test workflow run, Attempt # failed for main branch",
            "Notification test workflow run, Attempt #two failed for main branch",
            "Notification test workflow run failed for main",
            "Notification test workflow run failed for  branch",
            " workflow run failed for main branch",
            "",
        ];
        for case in cases {
            assert_eq!(parse_title(case), None, "{case:?}");
        }
    }

    #[test]
    fn should_match_one_fitting_run() {
        let runs = [run(1, "2026-12-04T12:59:52Z")];
        assert_eq!(matched_id(&runs, NOTIFIED), Some(1));
    }

    #[test]
    fn should_exclude_a_run_with_another_workflow_name() {
        let mut other = run(1, "2026-12-04T12:59:52Z");
        other.name = Some("Other".to_string());
        assert_eq!(matched_id(&[other], NOTIFIED), None);
    }

    #[test]
    fn should_exclude_a_run_on_another_branch() {
        let mut other = run(1, "2026-12-04T12:59:52Z");
        other.head_branch = Some("main".to_string());
        assert_eq!(matched_id(&[other], NOTIFIED), None);
    }

    #[test]
    fn should_exclude_a_run_with_another_conclusion() {
        let mut other = run(1, "2026-12-04T12:59:52Z");
        other.conclusion = Some("cancelled".to_string());
        assert_eq!(matched_id(&[other], NOTIFIED), None);
    }

    #[test]
    fn should_tell_apart_attempts_of_the_same_run() {
        let mut rerun = run(1, "2026-12-04T12:59:52Z");
        rerun.run_attempt = Some(2);
        let runs = [rerun];
        let first = title();
        let second = parse_title(
            "Notification test workflow run, Attempt #2 failed for test/ci-notification branch",
        )
        .unwrap();
        assert_eq!(
            match_runs(&first, "octocat", at(NOTIFIED), &runs),
            RunMatch::None
        );
        assert!(matches!(
            match_runs(&second, "octocat", at(NOTIFIED), &runs),
            RunMatch::One(run) if run.id == 1
        ));
    }

    #[test]
    fn should_exclude_a_run_with_no_attempt_number() {
        let mut other = run(1, "2026-12-04T12:59:52Z");
        other.run_attempt = None;
        assert_eq!(matched_id(&[other], NOTIFIED), None);
    }

    #[test]
    fn should_exclude_a_run_by_another_actor() {
        let mut other = run(1, "2026-12-04T12:59:52Z");
        other.triggering_actor = Some(RawRunActor {
            login: "someone-else".to_string(),
        });
        assert_eq!(matched_id(&[other], NOTIFIED), None);
    }

    #[test]
    fn should_exclude_a_run_with_no_actor() {
        let mut other = run(1, "2026-12-04T12:59:52Z");
        other.triggering_actor = None;
        assert_eq!(matched_id(&[other], NOTIFIED), None);
    }

    #[test]
    fn should_exclude_a_run_with_an_unreadable_time() {
        let runs = [run(1, "yesterday")];
        assert_eq!(matched_id(&runs, NOTIFIED), None);
    }

    #[test]
    fn should_include_both_window_edges() {
        let before = [run(1, "2026-12-04T12:58:14Z")];
        let after = [run(2, "2026-12-04T13:01:14Z")];
        assert_eq!(matched_id(&before, NOTIFIED), Some(1));
        assert_eq!(matched_id(&after, NOTIFIED), Some(2));
    }

    #[test]
    fn should_exclude_a_run_one_second_before_the_window() {
        let runs = [run(1, "2026-12-04T12:58:13Z")];
        assert_eq!(matched_id(&runs, NOTIFIED), None);
    }

    #[test]
    fn should_exclude_a_run_one_second_after_the_window() {
        let runs = [run(1, "2026-12-04T13:01:15Z")];
        assert_eq!(matched_id(&runs, NOTIFIED), None);
    }

    #[test]
    fn should_resolve_each_captured_thread_to_its_own_run() {
        let runs = [
            run(47339372199, "2026-12-04T12:59:52Z"),
            run(2, "2026-12-04T13:09:30Z"),
        ];
        assert_eq!(matched_id(&runs, "2026-12-04T13:00:14Z"), Some(47339372199));
        assert_eq!(matched_id(&runs, "2026-12-04T13:09:52Z"), Some(2));
    }

    #[test]
    fn should_report_many_when_two_runs_fit() {
        let runs = [
            run(1, "2026-12-04T12:59:52Z"),
            run(2, "2026-12-04T13:00:05Z"),
        ];
        assert_eq!(
            match_runs(&title(), "octocat", at(NOTIFIED), &runs),
            RunMatch::Many
        );
    }

    #[test]
    fn should_report_none_when_no_run_fits() {
        assert_eq!(
            match_runs(&title(), "octocat", at(NOTIFIED), &[]),
            RunMatch::None
        );
    }
}
