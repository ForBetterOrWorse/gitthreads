//! The details of an issue or pull request: reviewers, assignees, projects, milestone, linked
//! items, and branches. They are fetched from GitHub on every call and never stored: an assignee,
//! a review request, or a project status can change with no notification, so a saved copy could
//! stay wrong.

use secrecy::SecretString;
use serde::Deserialize;
use serde_json::json;

use super::fetch::{
    FetchEnv, REASON_GENERIC, auth_error, disable_lost_project_scope, forbidden_unless_oauth,
    insufficient_scope, is_unauthorized, lookup, map_error, other, with_fresh_token,
};
use crate::db::conversations::FetchThread;
use crate::dto::{
    Assignee, ConversationError, LinkedItem, Reviewer, ReviewerStatus, SubjectType, ThreadBranches,
    ThreadDetails, ThreadMilestone, ThreadProject,
};
use crate::github::graphql::{
    IssueStatus, Nodes, issue_details_query, issue_state, items, pull_request_details_query,
};
use crate::links::require_github;

#[derive(Debug, Deserialize)]
struct DetailsData {
    repository: Option<DetailsRepository>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DetailsRepository {
    issue: Option<RawDetails>,
    pull_request: Option<RawDetails>,
}

/// An issue or a pull request. A field the query does not select for its kind is `None`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawDetails {
    base_ref_name: Option<String>,
    head_ref_name: Option<String>,
    author: Option<RawAuthor>,
    review_requests: Option<Nodes<RawReviewRequest>>,
    latest_reviews: Option<Nodes<RawReview>>,
    latest_opinionated_reviews: Option<Nodes<RawReview>>,
    assigned_actors: Option<Nodes<RawAssignee>>,
    project_items: Option<Nodes<RawProjectItem>>,
    milestone: Option<RawTitledLink>,
    closing_issues_references: Option<Nodes<RawLinkedItem>>,
    closed_by_pull_requests_references: Option<Nodes<RawLinkedItem>>,
}

#[derive(Debug, Deserialize)]
struct RawAuthor {
    login: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawReviewRequest {
    as_code_owner: bool,
    requested_reviewer: Option<RawRequestedReviewer>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "__typename")]
enum RawRequestedReviewer {
    User(RawAssignee),
    Bot(RawAssignee),
    Mannequin(RawAssignee),
    Team(RawTeam),
    /// An enterprise team, whose name the query does not ask for.
    #[serde(other)]
    Other,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawTeam {
    team_name: String,
    team_avatar_url: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawReview {
    state: String,
    /// `None` for a deleted account.
    author: Option<RawAssignee>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawAssignee {
    login: String,
    avatar_url: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawProjectItem {
    is_archived: bool,
    project: RawTitledLink,
    /// Empty when the Status field is not a single select.
    field_value_by_name: Option<RawFieldValue>,
}

#[derive(Debug, Deserialize)]
struct RawFieldValue {
    name: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawTitledLink {
    title: String,
    url: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawLinkedItem {
    state: String,
    /// Issues only.
    state_reason: Option<String>,
    /// Issues only.
    status: Option<IssueStatus>,
    /// Pull requests only.
    #[serde(default)]
    is_draft: bool,
    title: String,
    number: i64,
    url: String,
}

/// A reviewer while the reviews and requests are being merged. A user and a team with the same
/// name are different reviewers.
struct Candidate {
    is_team: bool,
    reviewer: Reviewer,
}

/// A pending request wins over an earlier review. Otherwise an approval or a request for changes
/// wins over a later comment, which doesn't withdraw it. Those who have reviewed come first.
fn reviewers(
    author: Option<&str>,
    requests: Vec<RawReviewRequest>,
    opinionated: Vec<RawReview>,
    latest: Vec<RawReview>,
) -> Vec<Reviewer> {
    let mut reviewed: Vec<Candidate> = Vec::new();
    for review in opinionated.into_iter().chain(latest) {
        let status = match review.state.as_str() {
            "APPROVED" => ReviewerStatus::Approved,
            "CHANGES_REQUESTED" => ReviewerStatus::ChangesRequested,
            // The signed-in user's review that is not submitted yet.
            "PENDING" => continue,
            _ => ReviewerStatus::Commented,
        };
        let Some(user) = review.author else {
            continue;
        };
        if Some(user.login.as_str()) == author {
            continue;
        }
        match reviewed
            .iter_mut()
            .find(|candidate| candidate.reviewer.name == user.login)
        {
            Some(candidate) => {
                if candidate.reviewer.status == ReviewerStatus::Commented {
                    candidate.reviewer.status = status;
                }
            }
            None => reviewed.push(Candidate {
                is_team: false,
                reviewer: Reviewer {
                    name: user.login,
                    avatar_url: Some(user.avatar_url),
                    status,
                    as_code_owner: false,
                },
            }),
        }
    }

    let awaited: Vec<Candidate> = requests
        .into_iter()
        .filter_map(|request| {
            let (is_team, name, avatar_url) = match request.requested_reviewer? {
                RawRequestedReviewer::User(user)
                | RawRequestedReviewer::Bot(user)
                | RawRequestedReviewer::Mannequin(user) => {
                    (false, user.login, Some(user.avatar_url))
                }
                RawRequestedReviewer::Team(team) => (true, team.team_name, team.team_avatar_url),
                RawRequestedReviewer::Other => return None,
            };
            Some(Candidate {
                is_team,
                reviewer: Reviewer {
                    name,
                    avatar_url,
                    status: ReviewerStatus::Awaiting,
                    as_code_owner: request.as_code_owner,
                },
            })
        })
        .collect();
    reviewed.retain(|candidate| {
        !awaited.iter().any(|request| {
            request.is_team == candidate.is_team && request.reviewer.name == candidate.reviewer.name
        })
    });
    reviewed
        .into_iter()
        .chain(awaited)
        .map(|candidate| candidate.reviewer)
        .collect()
}

/// `None` for an archived item, or a project whose link is not on github.com.
fn project(item: RawProjectItem) -> Option<ThreadProject> {
    if item.is_archived {
        return None;
    }
    Some(ThreadProject {
        title: item.project.title,
        status: item.field_value_by_name.and_then(|value| value.name),
        url: require_github(item.project.url).ok()?,
    })
}

/// `None` for a state the app does not know, or a link that is not on github.com.
fn linked_item(item: RawLinkedItem) -> Option<LinkedItem> {
    let is_draft = item.is_draft || item.status.as_ref().is_some_and(IssueStatus::is_draft);
    let (state, close_reason, is_draft) =
        issue_state(&item.state, item.state_reason.as_deref(), is_draft);
    Some(LinkedItem {
        state: state?,
        is_draft,
        close_reason,
        title: item.title,
        number: item.number,
        url: require_github(item.url).ok()?,
    })
}

fn parse(details: RawDetails, include_projects: bool) -> ThreadDetails {
    let author = details.author.map(|author| author.login);
    ThreadDetails {
        reviewers: reviewers(
            author.as_deref(),
            items(details.review_requests),
            items(details.latest_opinionated_reviews),
            items(details.latest_reviews),
        ),
        assignees: items(details.assigned_actors)
            .into_iter()
            .map(|assignee| Assignee {
                login: assignee.login,
                avatar_url: assignee.avatar_url,
            })
            .collect(),
        projects: include_projects.then(|| {
            items(details.project_items)
                .into_iter()
                .filter_map(project)
                .collect()
        }),
        milestone: details.milestone.and_then(|milestone| {
            Some(ThreadMilestone {
                title: milestone.title,
                url: require_github(milestone.url).ok()?,
            })
        }),
        linked_items: items(details.closing_issues_references)
            .into_iter()
            .chain(items(details.closed_by_pull_requests_references))
            .filter_map(linked_item)
            .collect(),
        branches: details
            .base_ref_name
            .zip(details.head_ref_name)
            .map(|(base, head)| ThreadBranches { base, head }),
    }
}

/// Reads the details, with the project fields while Read project changes is on. When the sign-in
/// turns out to have lost that scope, the setting is turned off and the details are read without
/// them.
async fn fetch_with_token(
    env: &FetchEnv<'_>,
    thread: &FetchThread,
    number: i64,
    include_projects: bool,
    token: &SecretString,
) -> Result<ThreadDetails, ConversationError> {
    let is_issue = thread.subject_type == SubjectType::Issue;
    let send = async |include_projects: bool| {
        let (operation, query) = if is_issue {
            ("IssueDetails", issue_details_query(include_projects))
        } else {
            (
                "PullRequestDetails",
                pull_request_details_query(include_projects),
            )
        };
        env.github
            .graphql_conversation::<DetailsData>(
                operation,
                &query,
                json!({
                    "owner": thread.repo_owner,
                    "name": thread.repo_name,
                    "number": number,
                }),
                token,
            )
            .await
    };
    let (answer, included) = match send(include_projects).await {
        Err(error) if include_projects && insufficient_scope(&error) => {
            disable_lost_project_scope(env)?;
            (send(false).await, false)
        }
        answer => (answer, include_projects),
    };
    let details = answer
        .map_err(map_error)?
        .repository
        .and_then(|repository| repository.issue.or(repository.pull_request))
        .ok_or(ConversationError::NotFound)?;
    Ok(parse(details, included))
}

/// The details of an issue or pull request thread, always from GitHub. A `401` refreshes an OAuth
/// token once and asks again. The read is safe to repeat.
pub async fn fetch_thread_details(
    env: &FetchEnv<'_>,
    thread_id: &str,
) -> Result<ThreadDetails, ConversationError> {
    let found = lookup(env.db, thread_id)?;
    let thread = found.thread;
    if !matches!(
        thread.subject_type,
        SubjectType::Issue | SubjectType::PullRequest
    ) {
        return Err(ConversationError::NotFound);
    }
    let number = thread.subject_number.ok_or_else(|| other(REASON_GENERIC))?;
    with_fresh_token(env, auth_error, is_unauthorized, |token| {
        let thread = &thread;
        async move {
            fetch_with_token(env, thread, number, found.include_project_events, &token)
                .await
                .map_err(|error| forbidden_unless_oauth(error, env.auth, found.account_id))
        }
    })
    .await
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use serde_json::{Value, json};
    use wiremock::matchers::{body_string_contains, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    use super::*;
    use crate::auth::refresh::test_support::auth;
    use crate::conversation::fetch::tests::{FixedToken, db_with_thread};
    use crate::db::permissions;
    use crate::dto::{ProjectScopeStatus, SubjectState};
    use crate::github::test_support::mock_client;
    use crate::state::{ClosableDb, lock_db};
    use crate::sync::poller::TokioSleeper;

    const UPDATED: &str = "2026-12-05T10:00:00Z";

    fn parsed(details: Value) -> ThreadDetails {
        parse(serde_json::from_value(details).unwrap(), true)
    }

    fn user(login: &str) -> Value {
        json!({"__typename": "User", "login": login, "avatarUrl": "https://a/u"})
    }

    fn review(login: &str, state: &str) -> Value {
        json!({"state": state, "author": user(login)})
    }

    fn request(reviewer: Value, as_code_owner: bool) -> Value {
        json!({"asCodeOwner": as_code_owner, "requestedReviewer": reviewer})
    }

    #[test]
    fn should_list_each_reviewer_once_with_the_status_that_stands() {
        use ReviewerStatus::{Approved, Awaiting, ChangesRequested, Commented};
        let team = json!({"__typename": "Team", "teamName": "ann", "teamAvatarUrl": null});
        type Expected = &'static [(&'static str, ReviewerStatus, bool)];
        // Requests, opinionated reviews, latest reviews, and the reviewers they make.
        let cases: [(&str, Value, Value, Value, Expected); 8] = [
            (
                "a pending request after an approval",
                json!([request(user("ann"), false)]),
                json!([review("ann", "APPROVED")]),
                json!([]),
                &[("ann", Awaiting, false)],
            ),
            (
                "a comment after an approval or a request for changes",
                json!([]),
                json!([
                    review("ann", "APPROVED"),
                    review("bob", "CHANGES_REQUESTED")
                ]),
                json!([review("ann", "COMMENTED"), review("bob", "COMMENTED")]),
                &[("ann", Approved, false), ("bob", ChangesRequested, false)],
            ),
            (
                "a dismissed review",
                json!([]),
                json!([review("ann", "DISMISSED")]),
                json!([review("ann", "DISMISSED")]),
                &[("ann", Commented, false)],
            ),
            (
                "a team and a user with the same name",
                json!([request(team, false)]),
                json!([review("ann", "APPROVED")]),
                json!([]),
                &[("ann", Approved, false), ("ann", Awaiting, false)],
            ),
            (
                "a code owner request, listed after those who reviewed",
                json!([
                    request(user("cat"), true),
                    null,
                    request(Value::Null, false),
                    request(json!({"__typename": "EnterpriseTeam"}), false)
                ]),
                json!([]),
                json!([review("bob", "COMMENTED")]),
                &[("bob", Commented, false), ("cat", Awaiting, true)],
            ),
            (
                "the author's own review",
                json!([]),
                json!([]),
                json!([review("author", "COMMENTED")]),
                &[],
            ),
            (
                "a review that is not submitted",
                json!([]),
                json!([]),
                json!([review("ann", "PENDING")]),
                &[],
            ),
            (
                "a deleted account",
                json!([]),
                json!([]),
                json!([{"state": "APPROVED", "author": null}]),
                &[],
            ),
        ];
        for (case, requests, opinionated, latest, expected) in cases {
            let details = parsed(json!({
                "author": {"login": "author"},
                "reviewRequests": {"nodes": requests},
                "latestOpinionatedReviews": {"nodes": opinionated},
                "latestReviews": {"nodes": latest},
            }));

            let reviewers: Vec<_> = details
                .reviewers
                .iter()
                .map(|r| (r.name.as_str(), r.status, r.as_code_owner))
                .collect();
            assert_eq!(reviewers, expected, "{case}");
        }
    }

    #[test]
    fn should_leave_out_archived_projects_unreadable_items_and_links_off_github() {
        let project = |title: &str, url: &str, archived: bool| {
            json!({
                "isArchived": archived,
                "project": {"title": title, "url": url},
                "fieldValueByName": {"name": "Todo"},
            })
        };
        let linked = |number: i64, url: &str| json!({"state": "MERGED", "isDraft": false, "title": "Fix", "number": number, "url": url});

        let details = parsed(json!({
            "assignedActors": {"nodes": [null, user("ann")]},
            "projectItems": {"nodes": [
                null,
                project("Old", "https://github.com/orgs/o/projects/1", true),
                project("Elsewhere", "https://example.com/p", false),
                project("Board", "https://github.com/orgs/o/projects/2", false),
            ]},
            "milestone": {"title": "v1", "url": "https://github.com.example.com/m"},
            "closedByPullRequestsReferences": {"nodes": [
                null,
                linked(8, "https://example.com/pull/8"),
                linked(9, "https://github.com/o/r/pull/9"),
            ]},
        }));

        let titles: Vec<_> = details
            .projects
            .unwrap()
            .into_iter()
            .map(|p| (p.title, p.status))
            .collect();
        assert_eq!(titles, [("Board".to_owned(), Some("Todo".to_owned()))]);
        assert_eq!(details.assignees.len(), 1);
        assert_eq!(details.milestone, None);
        let linked: Vec<_> = details
            .linked_items
            .iter()
            .map(|item| (item.number, item.state))
            .collect();
        assert_eq!(linked, [(9, SubjectState::Merged)]);
    }

    fn set_project_setting(db: &ClosableDb, enabled: bool) {
        let guard = lock_db(db);
        let conn = guard.as_ref().unwrap();
        permissions::set_scope_status(conn, ProjectScopeStatus::Granted).unwrap();
        permissions::set_enabled(conn, enabled).unwrap();
    }

    async fn mount_issue(server: &MockServer) {
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "data": {"repository": {"issue": {"assignedActors": {"nodes": []}}}},
            })))
            .mount(server)
            .await;
    }

    async fn run(server: &MockServer, db: &ClosableDb) -> ThreadDetails {
        let github = mock_client(&server.uri());
        let env = FetchEnv {
            github: &github,
            auth: &auth(Arc::new(FixedToken)),
            db,
            sleeper: &TokioSleeper,
        };
        fetch_thread_details(&env, "t1").await.unwrap()
    }

    #[tokio::test]
    async fn should_ask_for_no_project_fields_while_the_setting_is_off() {
        let server = MockServer::start().await;
        mount_issue(&server).await;
        let (_dir, db) = db_with_thread("Issue", UPDATED);
        set_project_setting(&db, false);

        let details = run(&server, &db).await;

        assert_eq!(details.projects, None);
        let requests = server.received_requests().await.unwrap();
        let body = String::from_utf8_lossy(&requests[0].body);
        assert!(!body.contains("projectItems"), "{body}");
    }

    #[tokio::test]
    async fn should_turn_the_setting_off_and_load_details_without_projects_after_a_scope_error() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_string_contains("projectItems"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "data": null,
                "errors": [{"type": "INSUFFICIENT_SCOPES",
                    "message": "The 'title' field requires one of the following scopes: ['read:project']"}],
            })))
            .with_priority(1)
            .mount(&server)
            .await;
        mount_issue(&server).await;
        let (_dir, db) = db_with_thread("Issue", UPDATED);
        set_project_setting(&db, true);

        let details = run(&server, &db).await;

        assert_eq!(details.projects, None);
        let settings = permissions::read(lock_db(&db).as_ref().unwrap()).unwrap();
        assert!(!settings.enabled && settings.turned_off_by_app);
    }
}
