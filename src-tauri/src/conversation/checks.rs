//! A pull request's current check results. They are fetched from GitHub on every call and never
//! stored: a check finishes without moving the thread's `updated_at`, so a cached copy would go
//! stale unnoticed.

use std::cmp::Reverse;

use secrecy::SecretString;
use serde::Deserialize;
use serde_json::json;

use super::fetch::{
    FetchEnv, REASON_GENERIC, auth_error, drop_outdated_copy, forbidden_unless_oauth, html_url,
    insufficient_scope, is_unauthorized, lookup, map_error, other, with_fresh_token,
};
use crate::db::conversations::FetchThread;
use crate::dto::{
    Check, CheckConclusion, CheckRollupState, CheckStatus, ConversationError, PullRequestChecks,
    PullRequestStack, StackEntry, SubjectState, SubjectType,
};
use crate::github::graphql::{CheckStatusRollup, issue_state, pull_request_checks_query};
use crate::links::require_github;

#[derive(Debug, Deserialize)]
struct ChecksData {
    repository: Option<ChecksRepository>,
}

#[derive(Debug, Deserialize)]
struct ChecksRepository {
    #[serde(rename = "pullRequest")]
    pull_request: Option<RawChecksPullRequest>,
}

#[derive(Debug, Deserialize)]
struct RawChecksPullRequest {
    state: String,
    mergeable: String,
    #[serde(rename = "headRefOid")]
    head_ref_oid: String,
    #[serde(rename = "updatedAt")]
    updated_at: String,
    #[serde(rename = "statusCheckRollup")]
    status_check_rollup: Option<RawRollup>,
    /// `None` when the base branch was deleted.
    #[serde(rename = "baseRef")]
    base_ref: Option<RawBaseRef>,
    /// Set when auto-merge was turned on for this pull request itself.
    #[serde(rename = "autoMergeRequest")]
    auto_merge_request: Option<RawAutoMergeRequest>,
    stack: Option<RawStack>,
}

/// Only its presence matters.
#[derive(Debug, Deserialize)]
struct RawAutoMergeRequest {}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawStack {
    number: i64,
    base_ref_name: String,
    entries: RawStackEntries,
}

#[derive(Debug, Deserialize)]
struct RawStackEntries {
    nodes: Option<Vec<Option<RawStackEntry>>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawStackEntry {
    /// 1 is the pull request closest to the stack's base branch.
    position: i64,
    pull_request: Option<RawStackPullRequest>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawStackPullRequest {
    number: i64,
    title: String,
    state: String,
    is_draft: bool,
    head_ref_name: String,
    status_check_rollup: Option<CheckStatusRollup>,
    base_ref: Option<RawBaseRef>,
    /// Set when auto-merge was turned on for this pull request or for one above it.
    auto_merge_request: Option<RawAutoMergeRequest>,
}

impl RawStack {
    /// Takes the base branch of the bottom pull request. GitHub applies its merge requirements to
    /// every pull request in the stack.
    fn take_base_ref(&mut self) -> Option<RawBaseRef> {
        self.entries
            .nodes
            .iter_mut()
            .flatten()
            .flatten()
            .find(|entry| entry.position == 1)?
            .pull_request
            .as_mut()?
            .base_ref
            .take()
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawBaseRef {
    /// The classic branch protection rule.
    ref_update_rule: Option<RawRefUpdateRule>,
    /// The rules of active rulesets.
    rules: Option<RawRules>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawRefUpdateRule {
    required_status_check_contexts: Option<Vec<Option<String>>>,
}

#[derive(Debug, Deserialize)]
struct RawRules {
    nodes: Option<Vec<Option<RawRule>>>,
}

#[derive(Debug, Deserialize)]
struct RawRule {
    parameters: Option<RawRuleParameters>,
}

/// A rule of another type arrives with no fields.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawRuleParameters {
    required_status_checks: Option<Vec<RawRequiredCheck>>,
}

#[derive(Debug, Deserialize)]
struct RawRequiredCheck {
    context: String,
}

impl RawBaseRef {
    fn required_checks(self) -> Vec<String> {
        let classic = self
            .ref_update_rule
            .and_then(|rule| rule.required_status_check_contexts)
            .into_iter()
            .flatten()
            .flatten();
        let rulesets = self
            .rules
            .and_then(|rules| rules.nodes)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|rule| rule.parameters?.required_status_checks)
            .flatten()
            .map(|check| check.context);
        classic.chain(rulesets).collect()
    }
}

#[derive(Debug, Deserialize)]
struct RawRollup {
    state: String,
    contexts: RawContexts,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawContexts {
    total_count: i64,
    nodes: Option<Vec<Option<RawContext>>>,
}

/// A rollup entry. A type the query does not select arrives with only `__typename` and is
/// skipped.
#[derive(Debug, Deserialize)]
#[serde(tag = "__typename")]
enum RawContext {
    CheckRun(RawCheckRun),
    StatusContext(RawStatusContext),
    #[serde(other)]
    Other,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawCheckRun {
    name: String,
    status: String,
    conclusion: Option<String>,
    started_at: Option<String>,
    completed_at: Option<String>,
    details_url: Option<String>,
    is_required: bool,
    check_suite: Option<RawCheckSuite>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawCheckSuite {
    workflow_run: Option<RawWorkflowRun>,
}

#[derive(Debug, Deserialize)]
struct RawWorkflowRun {
    event: String,
    workflow: Option<RawWorkflow>,
}

#[derive(Debug, Deserialize)]
struct RawWorkflow {
    name: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawStatusContext {
    context: String,
    state: String,
    target_url: Option<String>,
    created_at: Option<String>,
    is_required: bool,
}

pub(super) fn rollup_state(value: &str) -> CheckRollupState {
    match value {
        "ERROR" => CheckRollupState::Error,
        "EXPECTED" => CheckRollupState::Expected,
        "FAILURE" => CheckRollupState::Failure,
        "PENDING" => CheckRollupState::Pending,
        "SUCCESS" => CheckRollupState::Success,
        _ => CheckRollupState::Unknown,
    }
}

fn check_status(value: &str) -> CheckStatus {
    match value {
        "COMPLETED" => CheckStatus::Completed,
        "IN_PROGRESS" => CheckStatus::InProgress,
        "PENDING" => CheckStatus::Pending,
        "QUEUED" => CheckStatus::Queued,
        "REQUESTED" => CheckStatus::Requested,
        "WAITING" => CheckStatus::Waiting,
        _ => CheckStatus::Unknown,
    }
}

fn check_conclusion(value: &str) -> CheckConclusion {
    match value {
        "ACTION_REQUIRED" => CheckConclusion::ActionRequired,
        "CANCELLED" => CheckConclusion::Cancelled,
        "FAILURE" => CheckConclusion::Failure,
        "NEUTRAL" => CheckConclusion::Neutral,
        "SKIPPED" => CheckConclusion::Skipped,
        "STALE" => CheckConclusion::Stale,
        "STARTUP_FAILURE" => CheckConclusion::StartupFailure,
        "SUCCESS" => CheckConclusion::Success,
        "TIMED_OUT" => CheckConclusion::TimedOut,
        _ => CheckConclusion::Unknown,
    }
}

/// A link from a third-party response, kept only when it is on github.com.
fn github_link(url: Option<String>) -> Option<String> {
    url.and_then(|url| require_github(url).ok())
}

fn parse_check_run(run: RawCheckRun) -> Check {
    let workflow_run = run.check_suite.and_then(|suite| suite.workflow_run);
    let (workflow_name, event) = match workflow_run {
        Some(RawWorkflowRun { event, workflow }) => {
            (workflow.map(|workflow| workflow.name), Some(event))
        }
        None => (None, None),
    };
    Check {
        name: run.name,
        workflow_name,
        event,
        status: check_status(&run.status),
        conclusion: run.conclusion.as_deref().map(check_conclusion),
        started_at: run.started_at,
        completed_at: run.completed_at,
        url: github_link(run.details_url),
        is_required: run.is_required,
    }
}

fn parse_status_context(status: RawStatusContext) -> Check {
    let (check_status, conclusion) = match status.state.as_str() {
        "SUCCESS" => (CheckStatus::Completed, Some(CheckConclusion::Success)),
        "FAILURE" | "ERROR" => (CheckStatus::Completed, Some(CheckConclusion::Failure)),
        "PENDING" => (CheckStatus::Pending, None),
        "EXPECTED" => (CheckStatus::Expected, None),
        _ => (CheckStatus::Unknown, None),
    };
    Check {
        name: status.context,
        workflow_name: None,
        event: None,
        status: check_status,
        conclusion,
        started_at: status.created_at,
        completed_at: None,
        url: github_link(status.target_url),
        is_required: status.is_required,
    }
}

/// A required check that has not reported on the head commit, such as one whose workflow waits for
/// a maintainer's approval. GitHub leaves it out of the rollup.
fn expected_check(name: String) -> Check {
    Check {
        name,
        workflow_name: None,
        event: None,
        status: CheckStatus::Expected,
        conclusion: None,
        started_at: None,
        completed_at: None,
        url: None,
        is_required: true,
    }
}

fn pull_request(data: ChecksData) -> Result<RawChecksPullRequest, ConversationError> {
    data.repository
        .and_then(|repository| repository.pull_request)
        .ok_or(ConversationError::NotFound)
}

fn parse_stack_entry(
    entry: RawStackPullRequest,
    repo_url: &str,
    current_number: i64,
) -> Option<StackEntry> {
    let (state, _, is_draft) = issue_state(&entry.state, None, entry.is_draft);
    let state = state?;
    Some(StackEntry {
        number: entry.number,
        title: entry.title,
        url: format!("{repo_url}/pull/{}", entry.number),
        head_ref_name: entry.head_ref_name,
        state,
        is_draft,
        check_status: entry
            .status_check_rollup
            .filter(|_| state == SubjectState::Open)
            .map(CheckStatusRollup::status),
        is_current: entry.number == current_number,
        blocked_by_draft: false,
        auto_merge: state == SubjectState::Open && entry.auto_merge_request.is_some(),
    })
}

/// A stack merges from the bottom up, so a draft holds back every pull request above it.
fn mark_blocked_by_draft(entries: &mut [StackEntry]) {
    let mut draft_below = false;
    for entry in entries.iter_mut().rev() {
        entry.blocked_by_draft =
            draft_below && entry.state == SubjectState::Open && !entry.is_draft;
        draft_below |= entry.is_draft;
    }
}

fn parse_stack(stack: RawStack, repo_url: &str, current_number: i64) -> PullRequestStack {
    let mut entries: Vec<RawStackEntry> = stack
        .entries
        .nodes
        .into_iter()
        .flatten()
        .flatten()
        .collect();
    entries.sort_by_key(|entry| Reverse(entry.position));
    let mut entries: Vec<StackEntry> = entries
        .into_iter()
        .filter_map(|entry| entry.pull_request)
        .filter_map(|entry| parse_stack_entry(entry, repo_url, current_number))
        .collect();
    mark_blocked_by_draft(&mut entries);
    PullRequestStack {
        number: stack.number,
        url: format!("{repo_url}/stack/{}", stack.number),
        base_ref_name: stack.base_ref_name,
        entries,
    }
}

fn parse(
    pull_request: RawChecksPullRequest,
    repo_url: &str,
    number: i64,
    checks_url: String,
    conversation_outdated: bool,
) -> PullRequestChecks {
    // GitHub keeps computing mergeability after a pull request closes, but shows conflicts only while it is open.
    let merge_conflicts = pull_request.state == "OPEN" && pull_request.mergeable == "CONFLICTING";
    let own_auto_merge = pull_request.state == "OPEN" && pull_request.auto_merge_request.is_some();
    let (state, contexts, reported) = match pull_request.status_check_rollup {
        Some(RawRollup { state, contexts }) => (
            Some(rollup_state(&state)),
            contexts.nodes.unwrap_or_default(),
            contexts.total_count,
        ),
        None => (None, Vec::new(), 0),
    };
    let all_read = usize::try_from(reported).is_ok_and(|reported| reported <= contexts.len());
    let mut checks: Vec<Check> = contexts
        .into_iter()
        .flatten()
        .filter_map(|context| match context {
            RawContext::CheckRun(run) => Some(parse_check_run(run)),
            RawContext::StatusContext(status) => Some(parse_status_context(status)),
            RawContext::Other => None,
        })
        .collect();
    let mut total_count = reported;
    let mut stack = pull_request.stack;
    // With checks left unread, a required one that seems missing may be among them.
    if pull_request.state == "OPEN" && all_read {
        let stack_base = stack.as_mut().and_then(RawStack::take_base_ref);
        let required = [pull_request.base_ref, stack_base]
            .into_iter()
            .flatten()
            .flat_map(RawBaseRef::required_checks);
        for name in required {
            if !checks.iter().any(|check| check.name == name) {
                checks.push(expected_check(name));
                total_count += 1;
            }
        }
    }
    let stack = stack.map(|stack| parse_stack(stack, repo_url, number));
    let stack_auto_merge = stack
        .iter()
        .flat_map(|stack| &stack.entries)
        .any(|entry| entry.is_current && entry.auto_merge);
    PullRequestChecks {
        state,
        head_ref_oid: pull_request.head_ref_oid,
        merge_conflicts,
        auto_merge: own_auto_merge || stack_auto_merge,
        checks,
        total_count,
        checks_url,
        conversation_outdated,
        stack,
    }
}

/// Reads the checks with the stack. A scope error about the stack refuses the whole query, so the
/// checks are then read without it.
async fn fetch_with_token(
    env: &FetchEnv<'_>,
    thread: &FetchThread,
    number: i64,
    token: &SecretString,
) -> Result<RawChecksPullRequest, ConversationError> {
    let send = async |include_stack: bool| {
        env.github
            .graphql_checks::<ChecksData>(
                "PullRequestChecks",
                &pull_request_checks_query(include_stack),
                json!({
                    "owner": thread.repo_owner,
                    "name": thread.repo_name,
                    "number": number,
                }),
                token,
            )
            .await
    };
    let answer = match send(true).await {
        Err(error) if insufficient_scope(&error) => send(false).await,
        answer => answer,
    };
    pull_request(answer.map_err(map_error)?)
}

/// The current checks of a pull request thread, always from GitHub. A `401` refreshes an OAuth
/// token once and asks again. The read is safe to repeat. The answer also tells whether the saved
/// conversation is out of date (`drop_outdated_copy`).
pub async fn fetch_pr_checks(
    env: &FetchEnv<'_>,
    thread_id: &str,
) -> Result<PullRequestChecks, ConversationError> {
    let found = lookup(env.db, thread_id)?;
    let thread = found.thread;
    if thread.subject_type != SubjectType::PullRequest {
        return Err(ConversationError::NotFound);
    }
    let number = thread.subject_number.ok_or_else(|| other(REASON_GENERIC))?;
    let checks_url = format!("{}/checks", html_url(&thread)?);
    let pull_request = with_fresh_token(env, auth_error, is_unauthorized, |token| {
        let thread = &thread;
        async move {
            fetch_with_token(env, thread, number, &token)
                .await
                .map_err(|error| forbidden_unless_oauth(error, env.auth, found.account_id))
        }
    })
    .await?;
    let conversation_outdated = drop_outdated_copy(env, thread_id, &pull_request.updated_at);
    Ok(parse(
        pull_request,
        thread.repo_html_url.trim_end_matches('/'),
        number,
        checks_url,
        conversation_outdated,
    ))
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;
    use crate::dto::ThreadCheckStatus;

    const REPO_URL: &str = "https://github.com/o/r";
    const CHECKS_URL: &str = "https://github.com/o/r/pull/7/checks";
    const UPDATED_AT: &str = "2026-12-05T10:00:00Z";
    const HEAD_OID: &str = "1a2b3c4d5e6f7a8b9c0d1a2b3c4d5e6f7a8b9c0d";

    fn parsed(data: &Value) -> PullRequestChecks {
        let data: ChecksData = serde_json::from_value(data.clone()).unwrap();
        let pull_request = pull_request(data).unwrap();
        parse(pull_request, REPO_URL, 7, CHECKS_URL.to_owned(), false)
    }

    fn rollup(state: &str, total: i64, nodes: Value) -> Value {
        json!({
            "repository": {
                "pullRequest": {
                    "state": "OPEN",
                    "mergeable": "MERGEABLE",
                    "headRefOid": HEAD_OID,
                    "updatedAt": UPDATED_AT,
                    "statusCheckRollup": {
                        "state": state,
                        "contexts": {"totalCount": total, "nodes": nodes},
                    }
                }
            }
        })
    }

    fn check_run(overrides: Value) -> Value {
        let mut run = json!({
            "__typename": "CheckRun",
            "name": "test-rust (macos-latest)",
            "status": "COMPLETED",
            "conclusion": "FAILURE",
            "startedAt": "2026-12-05T10:00:00Z",
            "completedAt": "2026-12-05T10:05:00Z",
            "detailsUrl": "https://github.com/o/r/actions/runs/1/job/2",
            "isRequired": true,
            "checkSuite": {
                "workflowRun": {"event": "pull_request", "workflow": {"name": "CI"}},
            },
        });
        for (key, value) in overrides.as_object().unwrap() {
            run[key] = value.clone();
        }
        run
    }

    fn status_context(overrides: Value) -> Value {
        let mut status = json!({
            "__typename": "StatusContext",
            "context": "ci/external",
            "state": "SUCCESS",
            "targetUrl": "https://github.com/o/r/status/1",
            "createdAt": "2026-12-05T10:01:00Z",
            "isRequired": false,
        });
        for (key, value) in overrides.as_object().unwrap() {
            status[key] = value.clone();
        }
        status
    }

    #[test]
    fn should_parse_check_runs_and_a_status_context_with_the_rollup_state() {
        let data = rollup(
            "FAILURE",
            3,
            json!([
                check_run(json!({})),
                check_run(json!({
                    "name": "Vercel",
                    "status": "IN_PROGRESS",
                    "conclusion": null,
                    "completedAt": null,
                    "isRequired": false,
                    "checkSuite": {"workflowRun": null},
                })),
                status_context(json!({"state": "FAILURE"})),
            ]),
        );

        let checks = parsed(&data);

        assert_eq!(checks.state, Some(CheckRollupState::Failure));
        assert_eq!(checks.total_count, 3);
        assert_eq!(checks.head_ref_oid, HEAD_OID);
        assert_eq!(checks.checks_url, CHECKS_URL);
        assert_eq!(checks.stack, None);
        assert_eq!(
            checks.checks,
            vec![
                Check {
                    name: "test-rust (macos-latest)".to_owned(),
                    workflow_name: Some("CI".to_owned()),
                    event: Some("pull_request".to_owned()),
                    status: CheckStatus::Completed,
                    conclusion: Some(CheckConclusion::Failure),
                    started_at: Some("2026-12-05T10:00:00Z".to_owned()),
                    completed_at: Some("2026-12-05T10:05:00Z".to_owned()),
                    url: Some("https://github.com/o/r/actions/runs/1/job/2".to_owned()),
                    is_required: true,
                },
                Check {
                    name: "Vercel".to_owned(),
                    workflow_name: None,
                    event: None,
                    status: CheckStatus::InProgress,
                    conclusion: None,
                    started_at: Some("2026-12-05T10:00:00Z".to_owned()),
                    completed_at: None,
                    url: Some("https://github.com/o/r/actions/runs/1/job/2".to_owned()),
                    is_required: false,
                },
                Check {
                    name: "ci/external".to_owned(),
                    workflow_name: None,
                    event: None,
                    status: CheckStatus::Completed,
                    conclusion: Some(CheckConclusion::Failure),
                    started_at: Some("2026-12-05T10:01:00Z".to_owned()),
                    completed_at: None,
                    url: Some("https://github.com/o/r/status/1".to_owned()),
                    is_required: false,
                },
            ]
        );
    }

    #[test]
    fn should_map_each_status_context_state_to_a_status_and_conclusion() {
        let cases = [
            (
                "SUCCESS",
                CheckStatus::Completed,
                Some(CheckConclusion::Success),
            ),
            (
                "FAILURE",
                CheckStatus::Completed,
                Some(CheckConclusion::Failure),
            ),
            (
                "ERROR",
                CheckStatus::Completed,
                Some(CheckConclusion::Failure),
            ),
            ("PENDING", CheckStatus::Pending, None),
            ("EXPECTED", CheckStatus::Expected, None),
        ];
        for (state, status, conclusion) in cases {
            let data = rollup(
                "PENDING",
                1,
                json!([status_context(json!({"state": state}))]),
            );

            let check = parsed(&data).checks.remove(0);

            assert_eq!(
                (check.status, check.conclusion),
                (status, conclusion),
                "{state}"
            );
        }
    }

    #[test]
    fn should_report_merge_conflicts_only_on_an_open_pull_request_that_conflicts() {
        for (state, mergeable, expected) in [
            ("OPEN", "CONFLICTING", true),
            ("OPEN", "MERGEABLE", false),
            ("OPEN", "UNKNOWN", false),
            ("CLOSED", "CONFLICTING", false),
            ("MERGED", "UNKNOWN", false),
        ] {
            let mut data = rollup("SUCCESS", 0, json!([]));
            data["repository"]["pullRequest"]["state"] = json!(state);
            data["repository"]["pullRequest"]["mergeable"] = json!(mergeable);

            let checks = parsed(&data);

            assert_eq!(checks.merge_conflicts, expected, "{state} {mergeable}");
        }
    }

    #[test]
    fn should_keep_an_unknown_conclusion_status_and_rollup_state_as_unknown() {
        let data = rollup(
            "SOMETHING_NEW",
            1,
            json!([check_run(
                json!({"status": "PARKED", "conclusion": "VAPORIZED"})
            )]),
        );

        let checks = parsed(&data);

        assert_eq!(checks.state, Some(CheckRollupState::Unknown));
        assert_eq!(checks.checks[0].status, CheckStatus::Unknown);
        assert_eq!(checks.checks[0].conclusion, Some(CheckConclusion::Unknown));
    }

    #[test]
    fn should_drop_a_link_that_is_not_on_github() {
        let data = rollup(
            "SUCCESS",
            2,
            json!([
                check_run(json!({"detailsUrl": "https://ci.example.com/build/9"})),
                status_context(json!({"targetUrl": "https://github.com.evil.example/x"})),
            ]),
        );

        let checks = parsed(&data);

        assert_eq!(checks.checks[0].url, None);
        assert_eq!(checks.checks[1].url, None);
    }

    #[test]
    fn should_return_no_state_for_a_pull_request_without_a_rollup() {
        let data = json!({"repository": {"pullRequest": {
            "state": "OPEN",
            "mergeable": "MERGEABLE",
            "headRefOid": HEAD_OID,
            "updatedAt": UPDATED_AT,
            "statusCheckRollup": null
        }}});

        let checks = parsed(&data);

        assert_eq!(checks.state, None);
        assert_eq!(checks.head_ref_oid, HEAD_OID);
        assert!(checks.checks.is_empty());
        assert_eq!(checks.total_count, 0);
        assert_eq!(checks.checks_url, CHECKS_URL);
    }

    fn with_required_checks(mut data: Value) -> Value {
        data["repository"]["pullRequest"]["baseRef"] = json!({
            "refUpdateRule": {"requiredStatusCheckContexts": ["build", "lint"]},
            "rules": {"nodes": [
                {"parameters": null},
                {"parameters": {}},
                {"parameters": {"requiredStatusChecks": [{"context": "lint"}, {"context": "unit-tests"}]}},
            ]},
        });
        data
    }

    fn names_and_statuses(checks: &PullRequestChecks) -> Vec<(&str, CheckStatus)> {
        checks
            .checks
            .iter()
            .map(|check| (check.name.as_str(), check.status))
            .collect()
    }

    #[test]
    fn should_add_each_required_check_that_has_not_reported_once() {
        let data = with_required_checks(rollup(
            "SUCCESS",
            1,
            json!([check_run(json!({"name": "build"}))]),
        ));

        let checks = parsed(&data);

        assert_eq!(
            names_and_statuses(&checks),
            [
                ("build", CheckStatus::Completed),
                ("lint", CheckStatus::Expected),
                ("unit-tests", CheckStatus::Expected),
            ]
        );
        assert!(checks.checks.iter().all(|check| check.is_required));
        assert_eq!(checks.total_count, 3);
    }

    #[test]
    fn should_list_the_required_checks_when_nothing_has_reported() {
        let mut data = with_required_checks(rollup("PENDING", 0, json!([])));
        data["repository"]["pullRequest"]["statusCheckRollup"] = Value::Null;

        let checks = parsed(&data);

        assert_eq!(checks.state, None);
        assert_eq!(
            names_and_statuses(&checks),
            [
                ("build", CheckStatus::Expected),
                ("lint", CheckStatus::Expected),
                ("unit-tests", CheckStatus::Expected),
            ]
        );
    }

    #[test]
    fn should_expect_the_checks_that_the_base_branch_of_the_stack_requires() {
        let requires = |names: Value| json!({"refUpdateRule": {"requiredStatusCheckContexts": names}, "rules": null});
        let mut data = with_stack(json!([
            stack_entry(2, 7, json!({"baseRef": requires(json!(["feature-only"]))})),
            stack_entry(1, 6, json!({"baseRef": requires(json!(["build", "lint"]))})),
        ]));
        data["repository"]["pullRequest"]["baseRef"] = requires(json!(["build"]));

        let checks = parsed(&data);

        assert_eq!(
            names_and_statuses(&checks),
            [
                ("build", CheckStatus::Expected),
                ("lint", CheckStatus::Expected),
            ]
        );
        assert_eq!(checks.total_count, 2);
    }

    #[test]
    fn should_not_expect_checks_on_a_closed_pull_request_or_when_some_are_unread() {
        let reported = json!([check_run(json!({"name": "build"}))]);
        let mut closed = with_required_checks(rollup("SUCCESS", 1, reported.clone()));
        closed["repository"]["pullRequest"]["state"] = json!("CLOSED");
        let unread = with_required_checks(rollup("SUCCESS", 130, reported));

        for (data, total) in [(closed, 1), (unread, 130)] {
            let checks = parsed(&data);

            assert_eq!(
                names_and_statuses(&checks),
                [("build", CheckStatus::Completed)]
            );
            assert_eq!(checks.total_count, total);
        }
    }

    fn stack_entry(position: i64, number: i64, overrides: Value) -> Value {
        let mut pull_request = json!({
            "number": number,
            "title": format!("Part {position}"),
            "state": "OPEN",
            "isDraft": false,
            "headRefName": format!("part-{position}"),
            "statusCheckRollup": null,
        });
        for (key, value) in overrides.as_object().unwrap() {
            pull_request[key] = value.clone();
        }
        json!({"position": position, "pullRequest": pull_request})
    }

    fn with_stack(entries: Value) -> Value {
        let mut data = rollup("SUCCESS", 0, json!([]));
        data["repository"]["pullRequest"]["stack"] = json!({
            "number": 3,
            "baseRefName": "main",
            "entries": {"nodes": entries},
        });
        data
    }

    fn entry(position: i64, number: i64) -> StackEntry {
        StackEntry {
            number,
            title: format!("Part {position}"),
            url: format!("https://github.com/o/r/pull/{number}"),
            head_ref_name: format!("part-{position}"),
            state: SubjectState::Open,
            is_draft: false,
            check_status: None,
            is_current: false,
            blocked_by_draft: false,
            auto_merge: false,
        }
    }

    #[test]
    fn should_list_a_stack_from_the_top_with_each_entry_state_and_checks() {
        let data = with_stack(json!([
            stack_entry(
                1,
                5,
                json!({"state": "MERGED", "isDraft": true, "statusCheckRollup": {"state": "FAILURE"}})
            ),
            stack_entry(2, 6, json!({"statusCheckRollup": {"state": "SUCCESS"}})),
            stack_entry(3, 7, json!({"statusCheckRollup": {"state": "FAILURE"}})),
            stack_entry(4, 9, json!({"statusCheckRollup": {"state": "PENDING"}})),
            stack_entry(5, 8, json!({"isDraft": true})),
        ]));

        let stack = parsed(&data).stack.unwrap();

        assert_eq!(
            stack,
            PullRequestStack {
                number: 3,
                url: "https://github.com/o/r/stack/3".to_owned(),
                base_ref_name: "main".to_owned(),
                entries: vec![
                    StackEntry {
                        is_draft: true,
                        ..entry(5, 8)
                    },
                    StackEntry {
                        check_status: Some(ThreadCheckStatus::Running),
                        ..entry(4, 9)
                    },
                    StackEntry {
                        check_status: Some(ThreadCheckStatus::Failing),
                        is_current: true,
                        ..entry(3, 7)
                    },
                    StackEntry {
                        check_status: Some(ThreadCheckStatus::Passing),
                        ..entry(2, 6)
                    },
                    StackEntry {
                        state: SubjectState::Merged,
                        ..entry(1, 5)
                    },
                ],
            }
        );
    }

    #[test]
    fn should_block_every_ready_pull_request_above_a_draft() {
        let data = with_stack(json!([
            stack_entry(1, 1, json!({"state": "MERGED", "isDraft": true})),
            stack_entry(2, 2, json!({})),
            stack_entry(3, 3, json!({"isDraft": true})),
            stack_entry(4, 4, json!({})),
            stack_entry(5, 5, json!({"isDraft": true})),
            stack_entry(6, 6, json!({"state": "CLOSED"})),
            stack_entry(7, 7, json!({})),
        ]));

        let blocked: Vec<i64> = parsed(&data)
            .stack
            .unwrap()
            .entries
            .into_iter()
            .filter(|entry| entry.blocked_by_draft)
            .map(|entry| entry.number)
            .collect();

        assert_eq!(blocked, [7, 4]);
    }

    #[test]
    fn should_report_auto_merge_only_on_open_pull_requests_it_covers() {
        let on = json!({"enabledAt": UPDATED_AT});
        for (name, state, own, current, expected) in [
            ("turned on for it", "OPEN", &on, &Value::Null, true),
            ("covered from above", "OPEN", &Value::Null, &on, true),
            ("not covered", "OPEN", &Value::Null, &Value::Null, false),
            ("already merged", "MERGED", &on, &on, false),
        ] {
            let mut data = with_stack(json!([
                stack_entry(1, 5, json!({"state": "MERGED", "autoMergeRequest": on})),
                stack_entry(2, 6, json!({"autoMergeRequest": on})),
                stack_entry(3, 7, json!({"state": state, "autoMergeRequest": current})),
                stack_entry(4, 8, json!({})),
            ]));
            data["repository"]["pullRequest"]["state"] = json!(state);
            data["repository"]["pullRequest"]["autoMergeRequest"] = own.clone();

            let checks = parsed(&data);

            assert_eq!(checks.auto_merge, expected, "{name}");
            let covered: Vec<i64> = checks
                .stack
                .unwrap()
                .entries
                .iter()
                .filter(|entry| entry.number != 7 && entry.auto_merge)
                .map(|entry| entry.number)
                .collect();
            assert_eq!(covered, [6], "{name}");
        }
    }

    #[test]
    fn should_skip_a_stack_entry_without_a_pull_request() {
        let data = with_stack(json!([
            stack_entry(1, 7, json!({})),
            {"position": 2, "pullRequest": null},
            null,
        ]));

        let stack = parsed(&data).stack.unwrap();

        assert_eq!(
            stack.entries,
            [StackEntry {
                is_current: true,
                ..entry(1, 7)
            }]
        );
    }

    #[test]
    fn should_report_not_found_for_a_missing_pull_request() {
        let data: ChecksData =
            serde_json::from_value(json!({"repository": {"pullRequest": null}})).unwrap();

        assert_eq!(pull_request(data).unwrap_err(), ConversationError::NotFound);
    }
}
