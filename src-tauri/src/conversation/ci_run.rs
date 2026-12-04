//! Reads a GitHub CI notification title and picks the workflow run it was about. GitHub's CI
//! notifications carry no run id, so the title, the signed-in user, and the time are all there is
//! to match on.

use chrono::{DateTime, Duration, Utc};
use serde::Deserialize;

use crate::dto::{CiConclusion, CiJob};
use crate::error::AppError;
use crate::links::require_github;

/// How long before the notification a run may have finished. GitHub delivers a notification some
/// seconds after the run ends; the window is kept narrow so a second failed run of the same
/// workflow a few minutes later does not match the first thread.
const WINDOW_BEFORE: Duration = Duration::minutes(2);
/// How long after the notification a run may have finished, to absorb clock differences.
const WINDOW_AFTER: Duration = Duration::minutes(1);

const TITLE_BRANCH_SUFFIX: &str = " branch";
const TITLE_BRANCH_SEPARATOR: &str = " for ";
const TITLE_RUN_MARKER: &str = " workflow run";

/// The parts of a CI notification title.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CiTitle {
    pub workflow_name: String,
    pub outcome: CiConclusion,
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
    pub triggering_actor: Option<RawRunActor>,
    pub run_number: i64,
    pub html_url: String,
    pub head_sha: String,
    pub head_commit: Option<RawRunCommit>,
    pub run_started_at: Option<String>,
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

/// Parses `<workflow name> workflow run <outcome> for <branch> branch`. It reads from the end
/// because the workflow name may contain spaces and even " for ". An unrecognized outcome word
/// gives `None`, so the thread keeps its plain pane.
pub fn parse_title(title: &str) -> Option<CiTitle> {
    let rest = title.strip_suffix(TITLE_BRANCH_SUFFIX)?;
    let (rest, branch) = rest.rsplit_once(TITLE_BRANCH_SEPARATOR)?;
    if branch.is_empty() || branch.contains(char::is_whitespace) {
        return None;
    }
    let (rest, outcome_word) = rest.rsplit_once(' ')?;
    let outcome = match outcome_word {
        "failed" => CiConclusion::Failure,
        _ => return None,
    };
    let workflow_name = rest.strip_suffix(TITLE_RUN_MARKER)?;
    if workflow_name.is_empty() {
        return None;
    }
    Some(CiTitle {
        workflow_name: workflow_name.to_string(),
        outcome,
        branch: branch.to_string(),
    })
}

/// Picks the run a notification was about. GitHub notifies whoever triggered the run, so the
/// viewer must be the triggering actor. A run whose `updated_at` does not parse is excluded.
pub fn match_runs<'a>(
    title: &CiTitle,
    viewer_login: &str,
    notified_at: DateTime<Utc>,
    runs: &'a [RawRun],
) -> RunMatch<'a> {
    let earliest = notified_at - WINDOW_BEFORE;
    let latest = notified_at + WINDOW_AFTER;
    let mut fitting = runs.iter().filter(|run| {
        run.name.as_deref() == Some(title.workflow_name.as_str())
            && run.head_branch.as_deref() == Some(title.branch.as_str())
            && run.conclusion.as_deref() == Some(title.outcome.github_value())
            && run
                .triggering_actor
                .as_ref()
                .is_some_and(|actor| actor.login == viewer_login)
            && DateTime::parse_from_rfc3339(&run.updated_at)
                .is_ok_and(|at| (earliest..=latest).contains(&at.with_timezone(&Utc)))
    });
    match (fitting.next(), fitting.next()) {
        (None, _) => RunMatch::None,
        (Some(run), None) => RunMatch::One(run),
        (Some(_), Some(_)) => RunMatch::Many,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CAPTURED_TITLE: &str =
        "Notification test workflow run failed for test/ci-notification branch";

    fn at(value: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(value)
            .unwrap()
            .with_timezone(&Utc)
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
            triggering_actor: Some(RawRunActor {
                login: "octocat".to_string(),
            }),
            run_number: id,
            html_url: format!("https://github.com/o/r/actions/runs/{id}"),
            head_sha: "abc".to_string(),
            head_commit: None,
            run_started_at: None,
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
        assert_eq!(parsed.outcome, CiConclusion::Failure);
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
            "Notification test workflow run cancelled for main branch",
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
