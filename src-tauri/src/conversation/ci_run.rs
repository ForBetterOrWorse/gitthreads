//! Reads a GitHub CI notification title and picks the workflow run it was about. GitHub's CI
//! notifications carry no run id, so the title, the signed-in user, and the time are all there is
//! to match on.

use std::collections::BTreeSet;

use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Deserializer};

use crate::dto::{CiConclusion, CiJob, CiRunOutcome};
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

#[derive(Debug, PartialEq, Deserialize)]
pub struct RawRunPullRequestRef {
    #[serde(rename = "ref")]
    pub branch: String,
}

#[derive(Debug, PartialEq, Deserialize)]
pub struct RawRunPullRequestRepo {
    pub url: String,
}

#[derive(Debug, PartialEq, Deserialize)]
pub struct RawRunPullRequestBase {
    pub repo: RawRunPullRequestRepo,
}

/// A pull request a run lists in `pull_requests`.
#[derive(Debug, PartialEq, Deserialize)]
pub struct RawRunPullRequest {
    pub number: i64,
    pub head: RawRunPullRequestRef,
    pub base: RawRunPullRequestBase,
}

#[derive(Debug, PartialEq, Deserialize)]
pub struct RawRunOwner {
    pub login: String,
}

/// The repository a run's head branch lives in.
#[derive(Debug, PartialEq, Deserialize)]
pub struct RawRunRepository {
    pub full_name: String,
    pub owner: RawRunOwner,
}

/// GitHub's schema types `pull_requests` as nullable, so a `null` reads as no pull requests.
fn null_as_empty<'de, D>(deserializer: D) -> Result<Vec<RawRunPullRequest>, D::Error>
where
    D: Deserializer<'de>,
{
    Ok(Option::deserialize(deserializer)?.unwrap_or_default())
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
    /// The open pull requests GitHub ties to the run. Empty for runs from forks and for runs
    /// whose pull request has merged.
    #[serde(default, deserialize_with = "null_as_empty")]
    pub pull_requests: Vec<RawRunPullRequest>,
    /// `null` when the head repository has been deleted.
    #[serde(default)]
    pub head_repository: Option<RawRunRepository>,
}

/// One entry of the pull request search `GET /repos/{o}/{r}/pulls?head=...`.
#[derive(Debug, PartialEq, Deserialize)]
pub struct RawPull {
    pub number: i64,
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
    notified_at: DateTime<Utc>,
    runs: &'a [RawRun],
) -> RunMatch<'a> {
    let earliest = notified_at - WINDOW_BEFORE;
    let latest = notified_at + WINDOW_AFTER;
    let mut fitting = runs.iter().filter(|run| {
        run.name.as_deref() == Some(title.workflow_name.as_str())
            && run.head_branch.as_deref() == Some(title.branch.as_str())
            && run.conclusion.as_deref() == Some(title.outcome.github_value())
            && run.run_attempt == Some(title.attempt)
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
    notified_at: DateTime<Utc>,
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

const CI_RUNS_PER_PAGE: &str = "30";

/// The request for the completed runs on `branch`. The conversation pane and the pull request
/// link step both send it, so they read the same runs.
pub fn runs_request_path(owner: &str, name: &str, branch: &str) -> String {
    let query = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("branch", branch)
        .append_pair("status", "completed")
        .append_pair("per_page", CI_RUNS_PER_PAGE)
        .finish();
    format!("/repos/{owner}/{name}/actions/runs?{query}")
}

/// The request for the open pull requests whose head is `branch` on `fork_owner`'s fork.
pub fn head_search_path(owner: &str, name: &str, fork_owner: &str, branch: &str) -> String {
    let query = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("head", &format!("{fork_owner}:{branch}"))
        .append_pair("state", "open")
        .finish();
    format!("/repos/{owner}/{name}/pulls?{query}")
}

/// Where a CI notification's pull request was found.
#[derive(Debug, PartialEq)]
pub enum PrLink {
    One(i64),
    None,
    Many,
    /// The runs list no pull request and come from a fork owned by `owner`. GitHub leaves
    /// `pull_requests` empty for fork runs, so the caller searches by head.
    Fork {
        owner: String,
    },
}

/// Finds the pull request for the title's branch from the viewer's runs on it. A run counts a
/// pull request only when its head is the branch and its base is this repository, so a failure
/// on `main` never links to a pull request that merely targets `main`.
pub fn pr_for_branch(
    title: &CiTitle,
    viewer_login: &str,
    repo_full_name: &str,
    runs: &[RawRun],
) -> PrLink {
    let base_repo_suffix = format!("/repos/{repo_full_name}");
    let considered: Vec<&RawRun> = runs
        .iter()
        .filter(|run| {
            run.head_branch.as_deref() == Some(title.branch.as_str())
                && run
                    .triggering_actor
                    .as_ref()
                    .is_some_and(|actor| actor.login == viewer_login)
        })
        .collect();
    let numbers: BTreeSet<i64> = considered
        .iter()
        .flat_map(|run| &run.pull_requests)
        .filter(|pr| {
            pr.head.branch == title.branch && pr.base.repo.url.ends_with(&base_repo_suffix)
        })
        .map(|pr| pr.number)
        .collect();
    let mut numbers = numbers.into_iter();
    match (numbers.next(), numbers.next()) {
        (Some(number), None) => PrLink::One(number),
        (Some(_), Some(_)) => PrLink::Many,
        (None, _) => considered
            .iter()
            .filter_map(|run| run.head_repository.as_ref())
            .find(|head| head.full_name != repo_full_name)
            .map_or(PrLink::None, |head| PrLink::Fork {
                owner: head.owner.login.clone(),
            }),
    }
}

/// Reads the head search result: exactly one open pull request links.
pub fn pr_from_head_search(pulls: &[RawPull]) -> PrLink {
    match pulls {
        [] => PrLink::None,
        [pull] => PrLink::One(pull.number),
        _ => PrLink::Many,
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
            run_attempt: Some(1),
            triggering_actor: Some(RawRunActor {
                login: "octocat".to_string(),
            }),
            run_number: id,
            html_url: format!("https://github.com/o/r/actions/runs/{id}"),
            head_sha: "abc".to_string(),
            head_commit: None,
            run_started_at: None,
            pull_requests: Vec::new(),
            head_repository: None,
        }
    }

    const REPO: &str = "octo-org/app";
    const BRANCH: &str = "test/ci-notification";

    fn listed_pr(number: i64, head_ref: &str, base_repo: &str) -> RawRunPullRequest {
        RawRunPullRequest {
            number,
            head: RawRunPullRequestRef {
                branch: head_ref.to_string(),
            },
            base: RawRunPullRequestBase {
                repo: RawRunPullRequestRepo {
                    url: format!("https://api.github.com/repos/{base_repo}"),
                },
            },
        }
    }

    fn run_listing(id: i64, prs: Vec<RawRunPullRequest>) -> RawRun {
        let mut run = run(id, "2026-12-04T12:59:52Z");
        run.pull_requests = prs;
        run
    }

    fn head_repo(full_name: &str) -> Option<RawRunRepository> {
        let (owner, _) = full_name.split_once('/').unwrap();
        Some(RawRunRepository {
            full_name: full_name.to_string(),
            owner: RawRunOwner {
                login: owner.to_string(),
            },
        })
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
    #[test]
    fn should_link_a_branch_from_the_pull_requests_its_runs_list() {
        let own = || listed_pr(7, BRANCH, REPO);
        let cases: Vec<(&str, Vec<RawRun>, PrLink)> = vec![
            (
                "one pull request across several runs",
                vec![
                    run_listing(1, vec![own()]),
                    run_listing(2, vec![own()]),
                    run_listing(3, vec![]),
                ],
                PrLink::One(7),
            ),
            (
                "runs too many for match_runs to pick one, all naming the same pull request",
                vec![run_listing(1, vec![own()]), run_listing(2, vec![own()])],
                PrLink::One(7),
            ),
            (
                "two different pull requests",
                vec![
                    run_listing(1, vec![own()]),
                    run_listing(2, vec![listed_pr(8, BRANCH, REPO)]),
                ],
                PrLink::Many,
            ),
            (
                "a run by another actor is ignored",
                {
                    let mut other = run_listing(2, vec![listed_pr(8, BRANCH, REPO)]);
                    other.triggering_actor = Some(RawRunActor {
                        login: "someone-else".to_string(),
                    });
                    vec![run_listing(1, vec![own()]), other]
                },
                PrLink::One(7),
            ),
            (
                "a run on another branch is ignored",
                {
                    let mut other = run_listing(2, vec![listed_pr(8, BRANCH, REPO)]);
                    other.head_branch = Some("main".to_string());
                    vec![run_listing(1, vec![own()]), other]
                },
                PrLink::One(7),
            ),
            (
                "an empty array on a fork run",
                {
                    let mut fork = run_listing(1, vec![]);
                    fork.head_repository = head_repo("forker/app");
                    vec![fork]
                },
                PrLink::Fork {
                    owner: "forker".to_string(),
                },
            ),
            (
                "an empty array on a same-repo run",
                {
                    let mut same = run_listing(1, vec![]);
                    same.head_repository = head_repo(REPO);
                    vec![same]
                },
                PrLink::None,
            ),
            (
                "an empty array on a run with no head repository",
                vec![run_listing(1, vec![])],
                PrLink::None,
            ),
            (
                "a push run on main listing a pull request from another head ref",
                {
                    let mut push = run_listing(1, vec![listed_pr(9, "feature", REPO)]);
                    push.head_branch = Some("main".to_string());
                    vec![push]
                },
                PrLink::None,
            ),
            (
                "an entry whose base repo shares the name but not the owner",
                vec![run_listing(1, vec![listed_pr(7, BRANCH, "someone/app")])],
                PrLink::None,
            ),
        ];
        for (name, runs, expected) in cases {
            let branch_title = if name.contains("push run on main") {
                parse_title("CI workflow run failed for main branch").unwrap()
            } else {
                title()
            };
            assert_eq!(
                pr_for_branch(&branch_title, "octocat", REPO, &runs),
                expected,
                "{name}"
            );
        }
    }

    #[test]
    fn should_link_a_head_search_only_when_it_finds_exactly_one_pull_request() {
        let pulls = |numbers: &[i64]| -> Vec<RawPull> {
            numbers.iter().map(|&number| RawPull { number }).collect()
        };
        assert_eq!(pr_from_head_search(&pulls(&[])), PrLink::None);
        assert_eq!(pr_from_head_search(&pulls(&[12])), PrLink::One(12));
        assert_eq!(pr_from_head_search(&pulls(&[12, 13])), PrLink::Many);
    }

    #[test]
    fn should_parse_a_run_with_pull_requests_and_a_head_repository() {
        let json = r#"{
            "id": 1, "name": "CI", "head_branch": "feat", "conclusion": "failure",
            "updated_at": "2026-12-05T10:00:00Z", "run_attempt": 1, "run_number": 4,
            "html_url": "https://github.com/octo-org/app/actions/runs/1", "head_sha": "abc",
            "pull_requests": [{
                "id": 99, "number": 7, "url": "https://api.github.com/repos/octo-org/app/pulls/7",
                "head": {"ref": "feat", "sha": "abc", "repo": {"id": 1, "url": "u", "name": "app"}},
                "base": {"ref": "main", "sha": "def",
                         "repo": {"id": 1, "url": "https://api.github.com/repos/octo-org/app", "name": "app"}}
            }],
            "head_repository": {"id": 2, "full_name": "forker/app", "owner": {"login": "forker", "id": 3}}
        }"#;
        let run: RawRun = serde_json::from_str(json).unwrap();
        assert_eq!(
            run.pull_requests,
            vec![listed_pr(7, "feat", "octo-org/app")]
        );
        assert_eq!(run.head_repository, head_repo("forker/app"));
    }

    #[test]
    fn should_parse_a_run_with_null_pull_requests_and_head_repository() {
        let json = r#"{
            "id": 1, "name": "CI", "head_branch": "feat", "conclusion": "failure",
            "updated_at": "2026-12-05T10:00:00Z", "run_attempt": 1, "run_number": 4,
            "html_url": "https://github.com/octo-org/app/actions/runs/1", "head_sha": "abc",
            "pull_requests": null, "head_repository": null
        }"#;
        let run: RawRun = serde_json::from_str(json).unwrap();
        assert!(run.pull_requests.is_empty());
        assert_eq!(run.head_repository, None);
    }
}
