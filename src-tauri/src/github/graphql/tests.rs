use super::*;
use crate::github::test_support::{
    head_ref_json, mock_client, protected_head_ref_json, set_head_branch,
};
use wiremock::matchers::{body_partial_json, header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

#[derive(Deserialize, Debug, PartialEq)]
struct Viewer {
    viewer: Login,
}

const PROJECT_TYPENAMES: [&str; 4] = [
    "AddedToProjectV2Event",
    "RemovedFromProjectV2Event",
    "ProjectV2ItemStatusChangedEvent",
    "ConvertedFromDraftEvent",
];

/// Writes each conversation and details query as the app sends it, with and without the project part, to
/// the folder named by `GITTHREADS_QUERY_DIR`, for the release scope check in
/// `docs/releasing.md`. A tool, not a check, so it runs only with `--ignored`.
#[test]
#[ignore = "writes files for the release scope check"]
fn should_write_conversation_queries_when_asked() {
    let dir = std::env::var_os("GITTHREADS_QUERY_DIR").expect("set GITTHREADS_QUERY_DIR");
    let dir = std::path::Path::new(&dir);
    std::fs::create_dir_all(dir).unwrap();
    for (name, query) in [
        ("IssueConversation.graphql", issue_conversation_query(false)),
        (
            "IssueConversation-projects.graphql",
            issue_conversation_query(true),
        ),
        (
            "PullRequestConversation.graphql",
            pull_request_conversation_query(false),
        ),
        (
            "PullRequestConversation-projects.graphql",
            pull_request_conversation_query(true),
        ),
        (
            "PullRequestReviewThreads.graphql",
            PULL_REQUEST_REVIEW_THREADS.to_owned(),
        ),
        ("CommentRevisions.graphql", COMMENT_REVISIONS.to_owned()),
        ("IssueDetails.graphql", issue_details_query(false)),
        ("IssueDetails-projects.graphql", issue_details_query(true)),
        (
            "PullRequestDetails.graphql",
            pull_request_details_query(false),
        ),
        (
            "PullRequestDetails-projects.graphql",
            pull_request_details_query(true),
        ),
    ] {
        std::fs::write(dir.join(name), query).unwrap();
    }
}

#[test]
fn should_read_project_event_fields_only_with_the_project_part() {
    type Build = fn(bool) -> String;
    let cases: [(Build, &[&str]); 2] = [
        (issue_conversation_query, &PROJECT_TYPENAMES),
        (pull_request_conversation_query, &PROJECT_TYPENAMES[..3]),
    ];
    for (build, typenames) in cases {
        let default = build(false);
        let (_, count) = default.split_once("projectEvents: timelineItems").unwrap();
        let (_, count) = count.split_once('{').unwrap();
        assert!(count.trim_start().starts_with("filteredCount"));
        for typename in PROJECT_TYPENAMES {
            assert!(
                !default.contains(typename),
                "{typename} in the default query"
            );
        }

        let with_part = build(true);
        for typename in typenames {
            assert!(
                with_part.contains(&format!("... on {typename} {{")),
                "{typename}"
            );
        }
        // Listed once in the count and once in the timeline's item types.
        assert_eq!(with_part.matches("ADDED_TO_PROJECT_V2_EVENT").count(), 2);
    }
    assert!(!pull_request_conversation_query(true).contains("ConvertedFromDraftEvent"));
}

#[derive(Deserialize, Debug, PartialEq)]
struct Login {
    login: String,
}

const QUERY: &str = "query Viewer { viewer { login } }";

#[tokio::test]
async fn should_post_the_operation_and_return_typed_data() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .and(header("authorization", "Bearer ghp_mock"))
        .and(header("x-github-api-version", crate::github::API_VERSION))
        .and(header("user-agent", "GitThreads"))
        .and(body_partial_json(json!({
            "operationName": "Viewer",
            "query": QUERY,
            "variables": {"a": 1},
        })))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "data": {"viewer": {"login": "mockuser"}}
        })))
        .expect(1)
        .mount(&server)
        .await;
    let client = mock_client(&server.uri());
    let viewer: Viewer = client
        .graphql(
            "Viewer",
            QUERY,
            json!({"a": 1}),
            &SecretString::from("ghp_mock"),
        )
        .await
        .unwrap();
    assert_eq!(viewer.viewer.login, "mockuser");
}

#[test]
fn should_keep_checks_data_only_when_every_error_is_in_the_stack() {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let at = |path: Value| json!({"message": "No access", "type": "FORBIDDEN", "path": path});
    let stack = at(json!(["repository", "pullRequest", "stack"]));
    let below = at(json!([
        "repository",
        "pullRequest",
        "stack",
        "entries",
        "nodes",
        0,
        "pullRequest"
    ]));
    let rollup = at(json!(["repository", "pullRequest", "statusCheckRollup"]));
    let pathless = json!({"message": "No access", "type": "FORBIDDEN"});
    let data = json!({"viewer": {"login": "mockuser"}});
    let cases = [
        (json!([stack]), data.clone(), true),
        (json!([stack, below]), data.clone(), true),
        (json!([stack, rollup]), data.clone(), false),
        (json!([rollup]), data.clone(), false),
        (json!([pathless]), data, false),
        (json!([stack]), Value::Null, false),
    ];
    for (errors, data, kept) in cases {
        let server = runtime.block_on(MockServer::start());
        runtime.block_on(
            Mock::given(method("POST"))
                .respond_with(
                    ResponseTemplate::new(200)
                        .set_body_json(json!({"data": data, "errors": errors})),
                )
                .mount(&server),
        );
        let client = mock_client(&server.uri());
        let token = SecretString::from("ghp_mock");
        let mut answer = None;

        let lines = crate::diagnostics::test_log::lines_on_this_thread(|| {
            let request = client.graphql_checks::<Viewer>("Viewer", QUERY, json!({}), &token);
            answer = Some(runtime.block_on(request));
        });

        let failures: Vec<&String> = lines
            .iter()
            .filter(|line| line.contains("request.failed"))
            .collect();
        assert_eq!(failures.len(), 1, "{errors}");
        assert!(
            failures[0].ends_with("request.failed api=graphql op=Viewer kind=forbidden status=200"),
            "{failures:?}"
        );
        let answer = answer.unwrap();
        if kept {
            assert_eq!(answer.unwrap().viewer.login, "mockuser", "{errors}");
        } else {
            assert_eq!(
                answer.unwrap_err(),
                RequestError::Forbidden("No access".to_owned()),
                "{errors}"
            );
        }
    }
}

#[tokio::test]
async fn should_map_an_errors_array_to_graphql() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "data": null,
            "errors": [{"message": "Field 'x' missing"}, {"message": "Second", "type": "NOT_FOUND"}]
        })))
        .mount(&server)
        .await;
    let client = mock_client(&server.uri());
    let error = client
        .graphql::<Viewer>("Viewer", QUERY, json!({}), &SecretString::from("ghp_mock"))
        .await
        .unwrap_err();
    assert_eq!(
        error,
        RequestError::untyped_graphql(&["Field 'x' missing", "Second"])
    );
}

#[test]
fn should_classify_graphql_errors_by_a_missing_scope_before_the_first_error() {
    let error = |kind: Option<&str>, line: u32| GraphQlError {
        message: "message".to_owned(),
        kind: kind.map(str::to_owned),
        locations: Some(vec![GraphQlLocation { line }]),
        path: None,
    };
    let cases = [
        (
            vec![error(None, 3), error(Some("INSUFFICIENT_SCOPES"), 724)],
            GqlErrorType::InsufficientScopes,
            724,
        ),
        (
            vec![error(Some("SOMETHING_NEW"), 5), error(None, 9)],
            GqlErrorType::Other,
            5,
        ),
        (vec![error(None, 9)], GqlErrorType::Untyped, 9),
    ];
    for (errors, expected_type, expected_line) in cases {
        let count = errors.len();
        assert_eq!(
            map_errors(errors),
            RequestError::GraphQl {
                messages: vec!["message".to_owned(); count],
                error_type: expected_type,
                line: Some(expected_line),
            }
        );
    }
}

#[tokio::test]
async fn should_map_typed_graphql_errors_to_forbidden_and_not_found() {
    for (kind, expected) in [
        ("FORBIDDEN", RequestError::Forbidden("No access".to_owned())),
        ("NOT_FOUND", RequestError::NotFound),
    ] {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "data": null,
                "errors": [{"message": "No access", "type": kind}]
            })))
            .mount(&server)
            .await;
        let client = mock_client(&server.uri());
        let error = client
            .graphql::<Viewer>("Viewer", QUERY, json!({}), &SecretString::from("ghp_mock"))
            .await
            .unwrap_err();
        assert_eq!(error, expected);
    }
}

#[tokio::test]
async fn should_map_a_rate_limited_error_type_to_rate_limited() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "errors": [{"type": "RATE_LIMITED", "message": "API rate limit exceeded"}]
        })))
        .mount(&server)
        .await;
    let client = mock_client(&server.uri());
    let error = client
        .graphql::<Viewer>("Viewer", QUERY, json!({}), &SecretString::from("ghp_mock"))
        .await
        .unwrap_err();
    assert!(matches!(error, RequestError::RateLimited { .. }));
}

#[tokio::test]
async fn should_read_a_rate_limit_from_a_200_answer() {
    #[derive(Debug, PartialEq)]
    enum Outcome {
        Limited,
        LimitedUntilReset,
        LimitedOnBothApis,
        GraphQlError,
        Unexpected(RequestError),
    }
    let reset = Timestamp::now().as_second() + 600;
    let reset_header = reset.to_string();
    let neutral = "Request refused";
    let secondary = "You have exceeded a secondary rate limit.";
    let timeout =
        "Something went wrong while executing your query. This may be the result of a timeout";
    type Headers<'a> = &'a [(&'static str, &'a str)];
    let cases: [(&str, Option<&str>, &str, Headers, Outcome); 7] = [
        (
            "type RATE_LIMITED",
            Some("RATE_LIMITED"),
            neutral,
            &[],
            Outcome::Limited,
        ),
        (
            "type RATE_LIMIT",
            Some("RATE_LIMIT"),
            neutral,
            &[],
            Outcome::Limited,
        ),
        (
            "no points left until a reset",
            None,
            neutral,
            &[
                ("x-ratelimit-remaining", "0"),
                ("x-ratelimit-reset", &reset_header),
            ],
            Outcome::LimitedUntilReset,
        ),
        (
            "no points left and no reset",
            None,
            neutral,
            &[("x-ratelimit-remaining", "0")],
            Outcome::Limited,
        ),
        (
            "rate limit message alone",
            None,
            secondary,
            &[],
            Outcome::Limited,
        ),
        (
            "secondary limit with retry-after",
            None,
            secondary,
            &[("retry-after", "600")],
            Outcome::LimitedOnBothApis,
        ),
        (
            "timeout with points left",
            None,
            timeout,
            &[("x-ratelimit-remaining", "4000")],
            Outcome::GraphQlError,
        ),
    ];

    let mut outcomes = Vec::new();
    let mut expected = Vec::new();
    for (name, kind, message, headers, outcome) in cases {
        let mut error = json!({"message": message});
        if let Some(kind) = kind {
            error["type"] = json!(kind);
        }
        let mut response =
            ResponseTemplate::new(200).set_body_json(json!({"data": null, "errors": [error]}));
        for (header, value) in headers {
            response = response.insert_header(*header, *value);
        }
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(response)
            .mount(&server)
            .await;
        let client = mock_client(&server.uri());

        let error = client
            .graphql::<Viewer>("Viewer", QUERY, json!({}), &SecretString::from("ghp_mock"))
            .await
            .unwrap_err();

        let holds_rest = client
            .gate
            .blocked_until(Api::Rest, Timestamp::now())
            .is_some();
        let actual = match error {
            RequestError::RateLimited { .. } if holds_rest => Outcome::LimitedOnBothApis,
            RequestError::RateLimited { resume_at } if resume_at.as_second() == reset => {
                Outcome::LimitedUntilReset
            }
            RequestError::RateLimited { .. } => Outcome::Limited,
            error if error == RequestError::untyped_graphql(&[message]) => Outcome::GraphQlError,
            error => Outcome::Unexpected(error),
        };
        outcomes.push((name, actual));
        expected.push((name, outcome));
    }

    assert_eq!(outcomes, expected);
}

#[tokio::test]
async fn should_use_partial_data_that_spent_the_last_point() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("x-ratelimit-remaining", "0")
                .set_body_json(json!({
                    "data": {
                        "t0": null,
                        "t1": {"issueOrPullRequest": {"__typename": "Issue", "viewerDidAuthor": false, "state": "OPEN", "stateReason": null}}
                    },
                    "errors": [{"message": "Something went wrong", "path": ["t0"]}]
                })),
        )
        .mount(&server)
        .await;

    let outcomes = mock_client(&server.uri())
        .state_batch(
            &SecretString::from("ghp_mock"),
            &[
                item("o", 1, ActivityKind::IssueOrPullRequest),
                item("o", 2, ActivityKind::IssueOrPullRequest),
            ],
        )
        .await
        .unwrap();

    assert_eq!(
        outcomes[0],
        Err(RequestError::untyped_graphql(&["Something went wrong"]))
    );
    assert!(outcomes[1].is_ok());
}

fn compact(query: &str) -> String {
    query.split_whitespace().collect()
}

fn item(owner: &'static str, number: i64, kind: ActivityKind) -> ActivityItem<'static> {
    ActivityItem {
        owner,
        name: "r",
        number,
        kind,
    }
}

#[test]
fn should_build_one_alias_per_item_with_variables_and_only_the_used_fragments() {
    let (query, variables) = activity_batch_query(&[
        item("o", 7, ActivityKind::IssueOrPullRequest),
        item("x\") { evil }", 9, ActivityKind::Discussion),
        item("o", 8, ActivityKind::IssueOrPullRequest),
    ]);

    let compacted = compact(&query);
    assert!(query.starts_with(
        "query ActivityBatch($o0: String!, $n0: String!, $k0: Int!, $o1: String!, $n1: String!, $k1: Int!, $o2: String!, $n2: String!, $k2: Int!) {"
    ));
    assert!(compacted.contains("rateLimit{costremaining}"));
    assert!(compacted.contains(
        "t0:repository(owner:$o0,name:$n0){issueOrPullRequest(number:$k0){...IssueActivityFields}}"
    ));
    assert!(compacted.contains(
        "t1:repository(owner:$o1,name:$n1){discussion(number:$k1){...DiscussionActivityFields}}"
    ));
    assert!(compacted.contains(
        "t2:repository(owner:$o2,name:$n2){issueOrPullRequest(number:$k2){...IssueActivityFields}}"
    ));
    assert_eq!(
        query
            .matches("fragment IssueActivityFields on IssueOrPullRequest")
            .count(),
        1
    );
    assert_eq!(
        query
            .matches("fragment DiscussionActivityFields on Discussion")
            .count(),
        1
    );
    assert!(!query.contains("evil"));
    assert_eq!(
        variables,
        json!({
            "o0": "o", "n0": "r", "k0": 7,
            "o1": "x\") { evil }", "n1": "r", "k1": 9,
            "o2": "o", "n2": "r", "k2": 8,
        })
    );
}

#[test]
fn should_ask_about_one_alias_per_branch_with_owner_name_and_branch_as_variables() {
    let branch = |owner, branch| BranchRef {
        owner,
        name: "r",
        branch,
    };

    let (query, variables) =
        branch_pull_requests_batch_query(&[branch("o", "fix"), branch("p", "x\") { evil }")]);

    let compacted = compact(&query);
    assert!(query.starts_with(
        "query BranchPullRequestsBatch($o0: String!, $n0: String!, $b0: String!, $o1: String!, $n1: String!, $b1: String!) {"
    ));
    assert!(compacted.contains("rateLimit{costremaining}"));
    for index in 0..2 {
        assert!(compacted.contains(&format!(
            "t{index}:repository(owner:$o{index},name:$n{index}){{pullRequests(headRefName:$b{index},first:10,orderBy:{{field:UPDATED_AT,direction:DESC}}){{nodes{{...CommitPullRequestFields}}}}}}"
        )));
    }
    assert_eq!(
        query
            .matches("fragment CommitPullRequestFields on PullRequest")
            .count(),
        1
    );
    assert!(!query.contains("evil"));
    assert_eq!(
        variables,
        json!({
            "o0": "o", "n0": "r", "b0": "fix",
            "o1": "p", "n1": "r", "b1": "x\") { evil }",
        })
    );
}

#[test]
fn should_leave_out_the_fragment_of_a_kind_the_batch_does_not_use() {
    let (issues, _) = activity_batch_query(&[item("o", 1, ActivityKind::IssueOrPullRequest)]);
    let (discussions, _) = activity_batch_query(&[item("o", 1, ActivityKind::Discussion)]);

    assert!(issues.contains("fragment IssueActivityFields"));
    assert!(!issues.contains("DiscussionActivityFields"));
    assert!(discussions.contains("fragment DiscussionActivityFields"));
    assert!(!discussions.contains("IssueActivityFields"));
}

fn open_issue(body: &str) -> Value {
    json!({"issueOrPullRequest": {
        "__typename": "Issue", "viewerDidAuthor": false, "state": "OPEN", "stateReason": null,
        "body": body, "createdAt": "2026-11-01T00:00:00Z", "timelineItems": {"nodes": []}
    }})
}

async fn batch_with(
    response: Value,
    items: &[ActivityItem<'_>],
) -> Result<Vec<Result<ActivityFacts, RequestError>>, RequestError> {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .and(body_partial_json(json!({"operationName": "ActivityBatch"})))
        .respond_with(ResponseTemplate::new(200).set_body_json(response))
        .expect(1)
        .mount(&server)
        .await;
    mock_client(&server.uri())
        .activity_batch(&SecretString::from("ghp_mock"), &never_read(items))
        .await
}

fn never_read<'a>(items: &[ActivityItem<'a>]) -> Vec<ActivityRead<'a>> {
    items
        .iter()
        .map(|item| ActivityRead {
            item: *item,
            anchor: None,
        })
        .collect()
}

#[tokio::test]
async fn should_give_each_alias_its_own_result_in_order() {
    let issue = |number| item("o", number, ActivityKind::IssueOrPullRequest);
    let items = [
        issue(1),
        issue(2),
        issue(3),
        item("o", 4, ActivityKind::Discussion),
        issue(5),
        issue(6),
        issue(7),
    ];
    let results = batch_with(
        json!({
            "data": {
                "rateLimit": {"cost": 1, "remaining": 4000},
                "t0": open_issue("first"),
                "t1": {"issueOrPullRequest": null},
                "t2": null,
                "t3": {"discussion": {
                    "viewerDidAuthor": true, "body": "post", "createdAt": "2026-11-01T00:00:00Z",
                    "comments": {"pageInfo": {"hasPreviousPage": true}, "nodes": [
                        {"id": "DC_2", "body": "later", "createdAt": "2026-11-04T00:00:00Z", "replies": null},
                        {"id": "DC_1", "body": "c", "createdAt": "2026-11-02T00:00:00Z",
                        "url": "https://github.com/o/r/discussions/4#discussioncomment-1",
                        "replies": {"nodes": [{"id": "DR_1", "body": "reply", "createdAt": "2026-11-03T00:00:00Z",
                            "url": "https://github.com/o/r/discussions/4#discussioncomment-2"}]}}]}
                }},
                "t4": {"issueOrPullRequest": null},
                "t5": {"issueOrPullRequest": {"__typename": "Issue"}},
                "t6": open_issue("last"),
            },
            "errors": [
                {"type": "NOT_FOUND", "message": "No issue", "path": ["t1", "issueOrPullRequest"]},
                {"type": "FORBIDDEN", "message": "No access", "path": ["t2"]},
                {"type": "SOMETHING", "message": "Not tied to an alias", "path": ["rateLimit", 0]},
                {"message": "No path"}
            ]
        }),
        &items,
    )
    .await
    .unwrap();

    assert_eq!(results.len(), 7);
    assert_eq!(
        results[0].as_ref().unwrap().latest_comment_body.as_deref(),
        Some("first")
    );
    assert_eq!(results[1], Err(RequestError::NotFound));
    assert_eq!(
        results[2],
        Err(RequestError::Forbidden("No access".to_owned()))
    );
    let discussion = results[3].as_ref().unwrap();
    assert!(discussion.is_author);
    let ids: Vec<&str> = discussion.events.iter().map(ActivityEvent::id).collect();
    assert_eq!(ids, ["post", "DC_2", "DC_1", "DR_1"]);
    assert_eq!(
        urls_of(discussion),
        [
            None,
            None,
            Some("https://github.com/o/r/discussions/4#discussioncomment-1"),
            Some("https://github.com/o/r/discussions/4#discussioncomment-2")
        ]
    );
    assert_eq!(
        discussion.window_start.as_deref(),
        Some("2026-11-02T00:00:00Z")
    );
    assert_eq!(discussion.latest_comment_body.as_deref(), Some("later"));
    assert_eq!(results[4], Err(RequestError::NotFound));
    assert_eq!(
        results[5],
        Err(RequestError::Http {
            status: 200,
            message: "unexpected response body".to_owned()
        })
    );
    assert_eq!(
        results[6].as_ref().unwrap().latest_comment_body.as_deref(),
        Some("last")
    );
}

#[tokio::test]
async fn should_carry_node_ids_of_every_timeline_shape_into_events() {
    let timeline = json!([
        {"__typename": "IssueComment", "id": "IC_1", "body": "hi", "createdAt": "2026-11-02T00:00:00Z",
            "url": "https://github.com/o/r/pull/1#issuecomment-1"},
        null,
        {"__typename": "PullRequestReview", "id": "PRR_1", "body": "", "createdAt": "2026-11-03T00:00:00Z",
            "url": "https://github.com/o/r/pull/1#pullrequestreview-2",
            "comments": {"nodes": [{"id": "PRRC_1", "body": "inline", "createdAt": "2026-11-03T00:00:01Z",
                "url": "https://github.com/o/r/pull/1#discussion_r3"}]}},
        {"__typename": "PullRequestReview", "id": "PRR_2", "body": "looks good", "createdAt": "2026-11-03T01:00:00Z",
            "url": "https://github.com/o/r/pull/1#pullrequestreview-4",
            "comments": {"nodes": []}},
        {"__typename": "ReviewRequestedEvent", "id": "RRE_1", "createdAt": "2026-11-04T00:00:00Z",
            "requestedReviewer": {"__typename": "User", "login": "me"}},
        {"__typename": "ReviewRequestedEvent", "id": "RRE_2", "createdAt": "2026-11-04T00:00:00Z",
            "requestedReviewer": {"__typename": "Team", "combinedSlug": "o/web"}},
        {"__typename": "ReviewRequestedEvent", "id": "RRE_3", "createdAt": "2026-11-04T00:00:00Z",
            "requestedReviewer": {"__typename": "Bot"}},
        {"__typename": "ReviewRequestedEvent", "id": "RRE_4", "createdAt": "2026-11-04T00:00:00Z",
            "requestedReviewer": null},
        {"__typename": "AssignedEvent", "id": "AE_1", "createdAt": "2026-11-05T00:00:00Z",
            "assignee": {"__typename": "User", "login": "me"}}
    ]);
    let results = batch_with(
        json!({"data": {"t0": {"issueOrPullRequest": {
            "__typename": "PullRequest", "viewerDidAuthor": false, "state": "OPEN",
            "body": "opening", "createdAt": "2026-11-01T00:00:00Z",
            "timelineItems": {"nodes": timeline}
        }}}}),
        &[item("o", 1, ActivityKind::IssueOrPullRequest)],
    )
    .await
    .unwrap();

    let facts = results[0].as_ref().unwrap();
    let expected_urls = [
        None,
        Some("https://github.com/o/r/pull/1#issuecomment-1"),
        Some("https://github.com/o/r/pull/1#discussion_r3"),
        Some("https://github.com/o/r/pull/1#pullrequestreview-4"),
    ];
    let ids: Vec<&str> = facts.events.iter().map(ActivityEvent::id).collect();
    assert_eq!(
        ids,
        [
            "post", "IC_1", "PRR_1", "PRRC_1", "PRR_2", "RRE_1", "RRE_2", "RRE_3", "RRE_4", "AE_1"
        ]
    );
    assert_eq!(urls_of(facts), expected_urls);
    assert!(facts.events.contains(&ActivityEvent::ReviewRequested {
        actor: None,
        id: "RRE_2".to_owned(),
        user_login: None,
        team: Some("o/web".to_owned()),
        created_at: "2026-11-04T00:00:00Z".to_owned(),
    }));
    assert!(facts.events.contains(&ActivityEvent::Review {
        actor: None,
        id: "PRR_1".to_owned(),
        url: Some("https://github.com/o/r/pull/1#pullrequestreview-2".to_owned()),
        created_at: "2026-11-03T00:00:00Z".to_owned(),
        by_bot: false,
        state: ReviewState::Commented,
        body: String::new(),
    }));
    let anchor = Some("2026-11-02T12:00:00Z");
    assert_eq!(
        crate::classify::first_new_fragment(
            &facts.events,
            &crate::classify::Mentions::new("", &[]),
            anchor,
            None
        )
        .as_deref(),
        Some("pullrequestreview-2")
    );
    assert_eq!(facts.latest_comment_body.as_deref(), Some("looks good"));
}

#[tokio::test]
async fn should_add_only_the_replies_the_timeline_left_out() {
    let review = |id: &str, state: &str, body: &str, comment: &str, reply_to: Value| {
        json!({"id": id, "state": state, "body": body, "comments": {"nodes": [
            {"id": comment, "body": comment, "createdAt": "2026-11-05T00:00:00Z", "replyTo": reply_to}
        ]}})
    };
    let starter = json!({"id": "PRRC_0"});
    let results = batch_with(
        json!({"data": {"t0": {"issueOrPullRequest": {
            "__typename": "PullRequest", "viewerDidAuthor": false, "state": "OPEN",
            "body": "opening", "createdAt": "2026-11-01T00:00:00Z",
            "timelineItems": {"nodes": [
                {"__typename": "PullRequestReview", "id": "PRR_shown", "state": "COMMENTED", "body": "",
                    "createdAt": "2026-11-04T00:00:00Z",
                    "comments": {"nodes": [{"id": "shown", "body": "shown", "createdAt": "2026-11-04T00:00:00Z"}]}}
            ]},
            "reviews": {"nodes": [
                review("PRR_shown", "COMMENTED", "", "shown", starter.clone()),
                review("PRR_starter", "COMMENTED", "", "starts a thread", Value::Null),
                review("PRR_body", "COMMENTED", "see below", "with a body", starter.clone()),
                review("PRR_verdict", "APPROVED", "", "with a verdict", starter.clone()),
                review("PRR_draft", "PENDING", "", "unsent", starter.clone()),
                review("PRR_reply", "COMMENTED", "", "reply", starter),
            ]}
        }}}}),
        &[item("o", 1, ActivityKind::IssueOrPullRequest)],
    )
    .await
    .unwrap();

    let facts = results[0].as_ref().unwrap();
    let ids: Vec<&str> = facts.events.iter().map(ActivityEvent::id).collect();
    assert_eq!(ids, ["post", "PRR_shown", "shown", "reply"]);
    assert_eq!(facts.latest_comment_body.as_deref(), Some("reply"));
}

fn urls_of(facts: &ActivityFacts) -> Vec<Option<&str>> {
    facts
        .events
        .iter()
        .filter_map(|event| match event {
            ActivityEvent::Comment { url, .. } => Some(url.as_deref()),
            ActivityEvent::Review { url, body, .. } if !body.is_empty() => Some(url.as_deref()),
            _ => None,
        })
        .collect()
}

#[tokio::test]
async fn should_parse_a_comment_without_a_url_as_none() {
    let results = batch_with(
        json!({"data": {"t0": {"issueOrPullRequest": {
            "__typename": "Issue", "viewerDidAuthor": false, "state": "OPEN", "stateReason": null,
            "body": "b", "createdAt": "2026-11-01T00:00:00Z",
            "timelineItems": {"nodes": [
                {"__typename": "IssueComment", "id": "IC_1", "body": "x", "createdAt": "2026-11-02T00:00:00Z"}
            ]}
        }}}}),
        &[item("o", 1, ActivityKind::IssueOrPullRequest)],
    )
    .await
    .unwrap();

    assert_eq!(urls_of(results[0].as_ref().unwrap()), [None, None]);
}

async fn window_start_of(timeline_items: Value) -> Option<String> {
    let results = batch_with(
        json!({"data": {"t0": {"issueOrPullRequest": {
            "__typename": "Issue", "viewerDidAuthor": false, "state": "OPEN", "stateReason": null,
            "body": "b", "createdAt": "2026-11-01T00:00:00Z",
            "timelineItems": timeline_items
        }}}}),
        &[item("o", 1, ActivityKind::IssueOrPullRequest)],
    )
    .await
    .unwrap();
    results[0].as_ref().unwrap().window_start.clone()
}

#[tokio::test]
async fn should_report_the_oldest_timeline_item_only_when_older_items_exist() {
    let nodes = json!([
        {"__typename": "IssueComment", "id": "IC_2", "body": "b", "createdAt": "2026-11-04T00:00:00Z"},
        {"__typename": "IssueComment", "id": "IC_1", "body": "a", "createdAt": "2026-11-03T00:00:00Z"}
    ]);
    assert_eq!(
        window_start_of(json!({"pageInfo": {"hasPreviousPage": true}, "nodes": nodes})).await,
        Some("2026-11-03T00:00:00Z".to_owned())
    );
    assert_eq!(
        window_start_of(json!({"pageInfo": {"hasPreviousPage": false}, "nodes": nodes})).await,
        None
    );
    assert_eq!(window_start_of(json!({"nodes": nodes})).await, None);
}

#[tokio::test]
async fn should_read_earlier_pages_until_the_window_reaches_the_anchor_or_the_page_limit() {
    let comment = |day: i64| {
        json!({"__typename": "IssueComment", "id": format!("IC_{day}"), "body": "b",
               "createdAt": format!("2026-11-{day:02}T00:00:00Z")})
    };
    // Page `cN` holds one comment on day 20 - N and always has an older page.
    let earlier = move |request: &wiremock::Request| {
        let body: Value = serde_json::from_slice(&request.body).unwrap();
        let page: i64 = body["variables"]["c0"].as_str().unwrap()[1..]
            .parse()
            .unwrap();
        ResponseTemplate::new(200).set_body_json(json!({"data": {"t0": {"issueOrPullRequest": {
            "__typename": "Issue", "timelineItems": {
                "pageInfo": {"hasPreviousPage": true, "startCursor": format!("c{}", page + 1)},
                "nodes": [comment(20 - page)]
            }
        }}}}))
    };
    // (name, anchor, earlier pages read, window start after the check)
    let cases = [
        (
            "window already reaches the anchor",
            Some("2026-11-20T00:00:00Z"),
            0,
            "2026-11-20T00:00:00Z",
        ),
        (
            "anchor two pages back",
            Some("2026-11-18T00:00:00Z"),
            2,
            "2026-11-18T00:00:00Z",
        ),
        (
            "never read",
            None,
            MAX_EARLIER_PAGES,
            "2026-11-16T00:00:00Z",
        ),
    ];
    for (name, anchor, pages, window_start) in cases {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(json!({"operationName": "ActivityBatch"})))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"data": {"t0": {"issueOrPullRequest": {
                "__typename": "Issue", "viewerDidAuthor": false, "state": "OPEN", "stateReason": null,
                "body": "b", "createdAt": "2026-11-01T00:00:00Z",
                "timelineItems": {
                    "pageInfo": {"hasPreviousPage": true, "startCursor": "c1"},
                    "nodes": [comment(20), comment(21)]
                }
            }}}})))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(json!({"operationName": "ActivityPages"})))
            .respond_with(earlier)
            .expect(pages as u64)
            .mount(&server)
            .await;

        let results = mock_client(&server.uri())
            .activity_batch(
                &SecretString::from("ghp_mock"),
                &[ActivityRead {
                    item: item("o", 1, ActivityKind::IssueOrPullRequest),
                    anchor,
                }],
            )
            .await
            .unwrap();

        let facts = results[0].as_ref().unwrap();
        assert_eq!(facts.window_start.as_deref(), Some(window_start), "{name}");
        // The opening post, the first window, and one comment per earlier page.
        assert_eq!(facts.events.len(), 3 + pages, "{name}");
        server.verify().await;
    }
}

#[tokio::test]
async fn should_read_the_earlier_comments_and_replies_of_a_discussion() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .and(body_partial_json(json!({"operationName": "ActivityBatch"})))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"data": {"t0": {"discussion": {
            "viewerDidAuthor": false, "body": "b", "createdAt": "2026-11-01T00:00:00Z",
            "comments": {
                "pageInfo": {"hasPreviousPage": true, "startCursor": "c1"},
                "nodes": [{"id": "DC_3", "body": "b", "createdAt": "2026-11-03T00:00:00Z", "replies": {"nodes": []}}]
            }
        }}}})))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .and(body_partial_json(json!({"operationName": "ActivityPages", "variables": {"c0": "c1"}})))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"data": {"t0": {"discussion": {
            "comments": {
                "pageInfo": {"hasPreviousPage": false, "startCursor": "c2"},
                "nodes": [{"id": "DC_2", "body": "b", "createdAt": "2026-11-02T00:00:00Z", "replies": {"nodes": [
                    {"id": "DR_1", "body": "hey @mockuser", "createdAt": "2026-11-02T01:00:00Z"}
                ]}}]
            }
        }}}})))
        .expect(1)
        .mount(&server)
        .await;

    let results = mock_client(&server.uri())
        .activity_batch(
            &SecretString::from("ghp_mock"),
            &never_read(&[item("o", 1, ActivityKind::Discussion)]),
        )
        .await
        .unwrap();

    let facts = results[0].as_ref().unwrap();
    let ids: Vec<&str> = facts.events.iter().map(ActivityEvent::id).collect();
    assert_eq!(ids, ["post", "DC_3", "DC_2", "DR_1"]);
    assert_eq!(facts.window_start, None);
}

#[tokio::test]
async fn should_fail_a_thread_whose_timeline_node_has_no_id() {
    let results = batch_with(
        json!({"data": {"t0": {"issueOrPullRequest": {
            "__typename": "Issue", "viewerDidAuthor": false, "state": "OPEN", "stateReason": null,
            "body": "b", "createdAt": "2026-11-01T00:00:00Z",
            "timelineItems": {"nodes": [{"__typename": "IssueComment", "body": "x", "createdAt": "2026-11-02T00:00:00Z"}]}
        }}}}),
        &[item("o", 1, ActivityKind::IssueOrPullRequest)],
    )
    .await
    .unwrap();
    assert!(matches!(
        results[0],
        Err(RequestError::Http { status: 200, .. })
    ));
}

#[tokio::test]
async fn should_map_a_non_typed_alias_error_to_graphql() {
    let results = batch_with(
        json!({
            "data": {"t0": null},
            "errors": [{"message": "Something went wrong", "path": ["t0", "issueOrPullRequest"]}]
        }),
        &[item("o", 1, ActivityKind::IssueOrPullRequest)],
    )
    .await
    .unwrap();

    assert_eq!(
        results,
        vec![Err(RequestError::untyped_graphql(&[
            "Something went wrong"
        ]))]
    );
}

#[tokio::test]
async fn should_fail_the_whole_batch_on_a_rate_limited_error() {
    let error = batch_with(
        json!({
            "data": {"rateLimit": {"cost": 1, "remaining": 0}, "t0": null},
            "errors": [{"type": "RATE_LIMITED", "message": "API rate limit exceeded"}]
        }),
        &[item("o", 1, ActivityKind::IssueOrPullRequest)],
    )
    .await
    .unwrap_err();

    assert!(matches!(error, RequestError::RateLimited { .. }));
}

#[tokio::test]
async fn should_fail_the_whole_batch_on_an_unscoped_error_with_null_data() {
    let items = [
        item("o", 1, ActivityKind::IssueOrPullRequest),
        item("o", 2, ActivityKind::Discussion),
    ];
    for (errors, expected) in [
        (
            json!([{"type": "FORBIDDEN", "message": "SAML enforcement"}]),
            RequestError::Forbidden("SAML enforcement".to_owned()),
        ),
        (
            json!([{"type": "NOT_FOUND", "message": "Gone"}]),
            RequestError::NotFound,
        ),
        (
            json!([{"message": "Parse error"}]),
            RequestError::untyped_graphql(&["Parse error"]),
        ),
    ] {
        let error = batch_with(json!({"data": null, "errors": errors}), &items)
            .await
            .unwrap_err();

        assert_eq!(error, expected);
    }
}

#[tokio::test]
async fn should_record_the_budget_from_a_batch() {
    for (name, remaining, body) in [
        ("activity batch", 321, json!({"t0": open_issue("x")})),
        (
            "state batch",
            4321,
            json!({"t0": {"discussion": {"viewerDidAuthor": false}}}),
        ),
    ] {
        let mut data = body;
        data["rateLimit"] = json!({"cost": 1, "remaining": remaining});
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"data": data})))
            .mount(&server)
            .await;
        let client = mock_client(&server.uri());

        if name == "activity batch" {
            client
                .activity_batch(
                    &SecretString::from("ghp_mock"),
                    &never_read(&[item("o", 1, ActivityKind::IssueOrPullRequest)]),
                )
                .await
                .unwrap();
        } else {
            client
                .state_batch(
                    &SecretString::from("ghp_mock"),
                    &[item("o", 1, ActivityKind::Discussion)],
                )
                .await
                .unwrap();
        }

        assert_eq!(client.graphql_remaining(), Some(remaining), "case {name}");
    }
}

#[test]
fn should_build_a_state_batch_with_the_same_aliases_variables_and_state_fragments() {
    let (query, variables) = state_batch_query(&[
        item("o", 7, ActivityKind::IssueOrPullRequest),
        item("o", 9, ActivityKind::Discussion),
    ]);

    let compacted = compact(&query);
    assert!(query.starts_with(
        "query StateBatch($o0: String!, $n0: String!, $k0: Int!, $o1: String!, $n1: String!, $k1: Int!) {"
    ));
    assert!(compacted.contains("rateLimit{costremaining}"));
    assert!(compacted.contains(
        "t0:repository(owner:$o0,name:$n0){issueOrPullRequest(number:$k0){...IssueStateFields}}"
    ));
    assert!(compacted.contains(
        "t1:repository(owner:$o1,name:$n1){discussion(number:$k1){...DiscussionStateFields}}"
    ));
    assert!(!query.contains("Activity"));
    assert!(!query.contains("timelineItems"));
    assert_eq!(
        variables,
        json!({"o0": "o", "n0": "r", "k0": 7, "o1": "o", "n1": "r", "k1": 9})
    );
}

#[test]
fn should_build_a_branch_batch_that_reads_only_the_head_branch() {
    let (query, variables) = branch_batch_query(&[item("o", 7, ActivityKind::IssueOrPullRequest)]);

    let compacted = compact(&query);
    assert!(query.starts_with("query BranchBatch($o0: String!, $n0: String!, $k0: Int!) {"));
    assert!(compacted.contains(
        "t0:repository(owner:$o0,name:$n0){issueOrPullRequest(number:$k0){...IssueBranchFields}}"
    ));
    assert_eq!(
        compact(ISSUE_BRANCH_FIELDS),
        "fragmentIssueBranchFieldsonIssueOrPullRequest{__typename...onPullRequest{headRefOidheadRef{idnametarget{oid}refUpdateRule{allowsDeletions}rules(first:100){nodes{type}}}headRepository{viewerPermissiondefaultBranchRef{name}}}}"
    );
    assert_eq!(variables, json!({"o0": "o", "n0": "r", "k0": 7}));
}

#[tokio::test]
async fn should_read_the_draft_flag_and_every_rollup_state_of_a_check_status_batch() {
    use ThreadCheckStatus::{Failing, Passing, Running};
    let cases = [
        (Some("SUCCESS"), false, Some(Passing)),
        (Some("FAILURE"), false, Some(Failing)),
        (Some("ERROR"), false, Some(Failing)),
        (Some("PENDING"), true, Some(Running)),
        (Some("EXPECTED"), false, Some(Running)),
        (None, true, None),
    ];
    let items: Vec<ActivityItem<'_>> = (0..)
        .zip(cases)
        .map(|(number, _)| item("o", number, ActivityKind::IssueOrPullRequest))
        .collect();
    let mut data = serde_json::Map::new();
    for (index, (state, is_draft, _)) in cases.iter().enumerate() {
        let rollup = state.map(|state| json!({"state": state}));
        data.insert(
            format!("t{index}"),
            json!({"issueOrPullRequest": {
                "__typename": "PullRequest",
                "state": "OPEN",
                "isDraft": is_draft,
                "commits": {"nodes": [{"commit": {"statusCheckRollup": rollup}}]},
            }}),
        );
    }
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .and(body_partial_json(
            json!({"operationName": "CheckStatusBatch"}),
        ))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"data": data})))
        .mount(&server)
        .await;

    let outcomes = mock_client(&server.uri())
        .check_status_batch(&SecretString::from("ghp_mock"), &items)
        .await
        .unwrap();

    for ((state, is_draft, checks), outcome) in cases.into_iter().zip(outcomes) {
        let expected = PullRequestStatus {
            state: Some(SubjectState::Open),
            is_draft,
            checks,
        };
        assert_eq!(outcome, Ok(expected), "{state:?}");
    }
}

/// A pull request of the repository, on `branch` with `head` as its newest commit.
fn commit_pull_request_json(number: i64, branch: &str, head: &str, is_fork: bool) -> Value {
    json!({
        "number": number, "title": "Fix login", "isCrossRepository": is_fork,
        "headRefName": branch, "headRefOid": head, "viewerDidAuthor": true,
        "author": {"__typename": "User", "login": "mockuser", "avatarUrl": "https://a/m"},
        "authorAssociation": "MEMBER", "state": "OPEN", "isDraft": false,
        "baseRepository": {"viewerPermission": "WRITE"},
    })
}

/// A pull request of `o/r` as `WorkflowWaits` reads it. Each suite is its conclusion and
/// `createdAt`.
fn wait_pull_request_json(number: i64, permission: &str, suites: &[(&str, &str)]) -> Value {
    let suites: Vec<Value> = suites
        .iter()
        .map(|(conclusion, at)| json!({"conclusion": conclusion, "createdAt": at}))
        .collect();
    let mut node = commit_pull_request_json(number, "fix", "abc", true);
    node["baseRepository"] = json!({"viewerPermission": permission});
    node["waitRepository"] = json!({
        "name": "r", "nameWithOwner": "o/r", "url": "https://github.com/o/r", "isPrivate": true,
        "owner": {"__typename": "Organization", "login": "o", "avatarUrl": "https://a/o"},
    });
    node["commits"] = json!({"nodes": [{"commit": {"checkSuites": {"nodes": suites}}}]});
    node
}

/// The wait that `wait_pull_request_json` with write access stands for.
fn expected_wait(number: i64, since: &str) -> WorkflowWait {
    WorkflowWait {
        repository: WaitRepository {
            full_name: "o/r".to_owned(),
            name: "r".to_owned(),
            owner_login: "o".to_owned(),
            owner_avatar_url: "https://a/o".to_owned(),
            owner_type: OwnerType::Organization,
            is_private: true,
            html_url: "https://github.com/o/r".to_owned(),
        },
        pull_request: LinkedPullRequest {
            number,
            title: "Fix login".to_owned(),
            facts: StateFacts {
                is_author: true,
                bot: None,
                author: Some(ThreadAuthor {
                    login: "mockuser".to_owned(),
                    avatar_url: "https://a/m".to_owned(),
                    association: Some(AuthorAssociation::Member),
                }),
                can_write_base: true,
                state: Some(SubjectState::Open),
                close_reason: None,
                is_draft: false,
                head_branch_exists: None,
                head_branch_deletable: None,
                head_oid: Some("abc".to_owned()),
                labels: None,
            },
        },
        head_oid: "abc".to_owned(),
        since: since.to_owned(),
    }
}

async fn workflow_waits_for(answer: Value) -> Result<WorkflowWaits, RequestError> {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(body_partial_json(json!({"operationName": "WorkflowWaits"})))
        .respond_with(ResponseTemplate::new(200).set_body_json(answer))
        .mount(&server)
        .await;
    mock_client(&server.uri())
        .workflow_waits(&SecretString::from("ghp_mock"))
        .await
}

#[tokio::test]
async fn should_list_a_workflow_wait_only_for_a_waiting_run_the_user_can_approve() {
    const EARLY: &str = "2026-12-01T08:00:00Z";
    const LATE: &str = "2026-12-01T09:00:00Z";
    const LATEST: &str = "2026-12-01T10:00:00Z";
    let waiting = |number| wait_pull_request_json(number, "WRITE", &[("ACTION_REQUIRED", EARLY)]);
    // Each case: the pull requests, whether the answer has an error, and the expected waits.
    let cases = [
        (
            "waiting with write access",
            vec![waiting(7)],
            false,
            vec![expected_wait(7, EARLY)],
        ),
        (
            "waiting without write access",
            vec![wait_pull_request_json(
                7,
                "READ",
                &[("ACTION_REQUIRED", EARLY)],
            )],
            false,
            vec![],
        ),
        (
            "passing suites",
            vec![wait_pull_request_json(7, "WRITE", &[("SUCCESS", EARLY)])],
            false,
            vec![],
        ),
        (
            "no suites",
            vec![wait_pull_request_json(7, "WRITE", &[])],
            false,
            vec![],
        ),
        (
            "the newest waiting suite",
            vec![wait_pull_request_json(
                7,
                "WRITE",
                &[
                    ("ACTION_REQUIRED", EARLY),
                    ("ACTION_REQUIRED", LATE),
                    ("SUCCESS", LATEST),
                ],
            )],
            false,
            vec![expected_wait(7, LATE)],
        ),
        (
            "an unreadable pull request",
            vec![Value::Null, waiting(8)],
            true,
            vec![expected_wait(8, EARLY)],
        ),
    ];
    for (case, nodes, has_error, waits) in cases {
        let mut answer = json!({"data": {"viewer": {"pullRequests": {"nodes": nodes}}}});
        if has_error {
            answer["errors"] = json!([{"type": "FORBIDDEN", "message": "SAML enforcement"}]);
        }

        let found = workflow_waits_for(answer).await.unwrap();

        let expected = WorkflowWaits {
            waits,
            complete: !has_error,
        };
        assert_eq!(found, expected, "{case}");
    }
}

#[tokio::test]
async fn should_fail_a_workflow_wait_read_that_has_an_error_and_no_data() {
    let answer = json!({
        "data": null,
        "errors": [{"type": "FORBIDDEN", "message": "SAML enforcement"}],
    });

    let found = workflow_waits_for(answer).await;

    assert!(
        matches!(&found, Err(RequestError::Forbidden(message)) if message == "SAML enforcement"),
        "{found:?}"
    );
}

#[test]
fn should_leave_the_labels_unknown_for_a_pull_request_read_without_them() {
    let node = commit_pull_request_json(7, "fix", "abc", false);

    let found: BranchPullRequest = serde_json::from_value::<CommitPullRequest>(node)
        .unwrap()
        .into();

    assert_eq!(found.pull_request.facts.labels, None);
}

#[tokio::test]
async fn should_name_the_pull_request_of_a_commit_only_when_exactly_one_fits() {
    let own = |number| commit_pull_request_json(number, "fix", "abc", false);
    let fork = || commit_pull_request_json(7, "fix", "abc", true);
    let moved_on = || commit_pull_request_json(7, "fix", "newer", false);
    // Each case: pull requests with the branch, pull requests with the commit, whether a pull
    // request started a run of the commit, and the expected number.
    let cases = [
        ("named twice", vec![own(7)], vec![own(7)], false, Some(7)),
        ("head commit alone", vec![own(7)], vec![], false, Some(7)),
        (
            "newer commits since",
            vec![moved_on()],
            vec![moved_on()],
            false,
            Some(7),
        ),
        ("reused branch name", vec![moved_on()], vec![], false, None),
        (
            "merged into the branch the run was on",
            vec![],
            vec![commit_pull_request_json(7, "other", "abc", false)],
            false,
            None,
        ),
        ("two fit", vec![own(7), own(8)], vec![], false, None),
        ("fork, push run", vec![fork()], vec![], false, None),
        (
            "fork, pull request run",
            vec![fork()],
            vec![],
            true,
            Some(7),
        ),
    ];
    for (name, with_branch, with_commit, from_pull_request, expected) in cases {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(json!({
                "operationName": "CommitPullRequests",
                "variables": {"owner": "o", "name": "r", "oid": "abc"},
            })))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "data": {"repository": {
                    "object": {"associatedPullRequests": {"nodes": with_commit}},
                }},
            })))
            .mount(&server)
            .await;

        let with_branch: Vec<BranchPullRequest> = with_branch
            .into_iter()
            .map(|node| {
                serde_json::from_value::<CommitPullRequest>(node)
                    .unwrap()
                    .into()
            })
            .collect();

        let found = mock_client(&server.uri())
            .commit_pull_request(
                &SecretString::from("ghp_mock"),
                BranchRef {
                    owner: "o",
                    name: "r",
                    branch: "fix",
                },
                "abc",
                from_pull_request,
                &with_branch,
            )
            .await
            .unwrap();

        assert_eq!(found.map(|found| found.number), expected, "{name}");
    }
}

async fn state_with(
    response: Value,
    items: &[ActivityItem<'_>],
) -> Result<Vec<Result<StateFacts, RequestError>>, RequestError> {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .and(body_partial_json(json!({"operationName": "StateBatch"})))
        .respond_with(ResponseTemplate::new(200).set_body_json(response))
        .expect(1)
        .mount(&server)
        .await;
    mock_client(&server.uri())
        .state_batch(&SecretString::from("ghp_mock"), items)
        .await
}

fn state_facts(
    is_author: bool,
    state: SubjectState,
    close_reason: Option<CloseReason>,
    is_draft: bool,
) -> StateFacts {
    StateFacts {
        is_author,
        bot: None,
        author: None,
        can_write_base: false,
        state: Some(state),
        close_reason,
        is_draft,
        head_branch_exists: (state == SubjectState::Merged).then_some(false),
        head_branch_deletable: (state == SubjectState::Merged).then_some(false),
        head_oid: None,
        labels: None,
    }
}

#[test]
fn should_read_a_normalized_bot_login_only_from_a_bot_author() {
    let cases = [
        (
            json!({
                "__typename": "Bot", "login": "Dependabot[bot]",
                "avatarUrl": "https://avatars.githubusercontent.com/in/29110",
            }),
            Some((
                "dependabot",
                "https://avatars.githubusercontent.com/in/29110",
            )),
        ),
        (
            json!({
                "__typename": "User", "login": "octocat",
                "avatarUrl": "https://avatars.githubusercontent.com/u/583231",
            }),
            None,
        ),
        (Value::Null, None),
    ];
    for (author, expected) in cases {
        let issue = json!({
            "viewerDidAuthor": false, "author": author, "state": "OPEN", "stateReason": null,
        });
        let facts = serde_json::from_value::<IssueState>(issue)
            .unwrap()
            .into_facts();
        let bot = facts
            .bot
            .as_ref()
            .map(|bot| (bot.login.as_str(), bot.avatar_url.as_str()));
        assert_eq!(bot, expected, "{author}");
    }
}

#[test]
fn should_mark_a_comment_or_review_by_its_author_type() {
    let cases = [
        (json!({"__typename": "Bot", "login": "octo"}), true),
        (json!({"__typename": "User", "login": "octo"}), false),
        (Value::Null, false),
    ];
    for (author, expected) in cases {
        let comment = json!({
            "__typename": "IssueComment", "id": "IC_1", "body": "hi",
            "createdAt": "2026-11-20T10:00:00Z", "author": author,
        });
        let review = json!({
            "__typename": "PullRequestReview", "id": "PRR_1", "body": "",
            "createdAt": "2026-11-20T10:00:00Z", "author": author,
        });
        for node in [comment, review] {
            let events = serde_json::from_value::<TimelineNode>(node)
                .unwrap()
                .into_events();
            let by_bot = match &events[0] {
                ActivityEvent::Comment { by_bot, .. } | ActivityEvent::Review { by_bot, .. } => {
                    *by_bot
                }
                other => panic!("unexpected event {other:?}"),
            };
            assert_eq!(by_bot, expected, "{author}");
        }
    }
}

fn events_of(node: Value) -> Vec<ActivityEvent> {
    serde_json::from_value::<TimelineNode>(node)
        .unwrap()
        .into_events()
}

#[test]
fn should_read_every_review_state() {
    let cases = [
        ("COMMENTED", ReviewState::Commented),
        ("APPROVED", ReviewState::Approved),
        ("CHANGES_REQUESTED", ReviewState::ChangesRequested),
        ("DISMISSED", ReviewState::Dismissed),
        ("PENDING", ReviewState::Pending),
    ];
    for (raw, expected) in cases {
        let events = events_of(json!({
            "__typename": "PullRequestReview", "id": "PRR_1", "state": raw, "body": "",
            "createdAt": "2026-11-20T10:00:00Z",
        }));
        assert!(
            matches!(&events[..], [ActivityEvent::Review { state, .. }] if *state == expected),
            "{raw}: {events:?}"
        );
    }
}

#[test]
fn should_keep_a_review_body_and_mark_its_inline_comments() {
    let events = events_of(json!({
        "__typename": "PullRequestReview", "id": "PRR_1", "state": "CHANGES_REQUESTED",
        "body": "please fix", "createdAt": "2026-11-20T10:00:00Z",
        "comments": {"nodes": [{"id": "PRRC_1", "body": "inline @mockuser", "createdAt": "2026-11-20T10:00:01Z"}]},
    }));

    assert!(matches!(
        &events[0],
        ActivityEvent::Review { body, state: ReviewState::ChangesRequested, .. } if body == "please fix"
    ));
    assert!(matches!(
        &events[1],
        ActivityEvent::Comment {
            in_review: true,
            ..
        }
    ));
    let mentions = crate::classify::Mentions::new("mockuser", &[]);
    assert_eq!(
        crate::classify::categorize(&events[1], &mentions),
        Some(crate::dto::AttentionCategory::Mention)
    );
}

#[test]
fn should_categorize_a_review_body_that_mentions_the_user_or_a_team() {
    let mentions = crate::classify::Mentions::new("mockuser", &["o/web".to_owned()]);
    let cases = [
        ("cc @mockuser", Some(crate::dto::AttentionCategory::Mention)),
        (
            "cc @o/web",
            Some(crate::dto::AttentionCategory::TeamMention),
        ),
        ("looks good", None),
    ];
    for (body, expected) in cases {
        let events = events_of(json!({
            "__typename": "PullRequestReview", "id": "PRR_1", "state": "COMMENTED",
            "body": body, "createdAt": "2026-11-20T10:00:00Z",
        }));
        assert_eq!(
            crate::classify::categorize(&events[0], &mentions),
            expected,
            "{body}"
        );
    }
}

#[test]
fn should_read_merged_closed_and_reopened_events() {
    let cases = [
        ("MergedEvent", StateChange::Merged),
        ("ClosedEvent", StateChange::Closed),
        ("ReopenedEvent", StateChange::Reopened),
    ];
    for (typename, expected) in cases {
        let events = events_of(json!({
            "__typename": typename, "id": "E_1", "createdAt": "2026-11-20T10:00:00Z",
            "actor": {"login": "someone"},
        }));
        assert_eq!(
            events,
            [ActivityEvent::StateChanged {
                actor: Some("someone".to_owned()),
                id: "E_1".to_owned(),
                created_at: "2026-11-20T10:00:00Z".to_owned(),
                to: expected,
            }],
            "{typename}"
        );
    }
}

#[test]
fn should_read_only_the_merge_when_github_also_records_a_close_a_second_later() {
    let nodes = [
        ("ClosedEvent", "CE_1", "2026-11-20T09:00:00Z"),
        ("ReopenedEvent", "RE_1", "2026-11-20T09:30:00Z"),
        ("MergedEvent", "ME_1", "2026-11-20T10:00:00Z"),
        ("ClosedEvent", "CE_2", "2026-11-20T10:00:01Z"),
    ]
    .map(|(typename, id, created_at)| {
        serde_json::from_value(json!({
            "__typename": typename, "id": id, "createdAt": created_at,
        }))
        .unwrap()
    });
    let events = timeline_events(nodes.into());
    let ids: Vec<&str> = events.iter().map(ActivityEvent::id).collect();
    assert_eq!(ids, ["CE_1", "RE_1", "ME_1"]);
}

#[tokio::test]
async fn should_read_the_head_commit_id_and_newest_commit_of_a_pull_request() {
    let pull_request = |commit: Value| {
        let mut subject = json!({
            "__typename": "PullRequest", "viewerDidAuthor": false, "state": "OPEN",
            "isDraft": false, "body": "b", "createdAt": "2026-11-01T00:00:00Z",
            "timelineItems": {"nodes": []},
            "commits": {"nodes": [{"commit": commit}]},
        });
        set_head_branch(&mut subject, head_ref_json());
        subject
    };
    let response = json!({"data": {
        "t0": {"issueOrPullRequest": pull_request(json!({
            "committedDate": "2026-11-02T00:00:00Z",
            "author": {"user": {"login": "octocat"}},
        }))},
        "t1": {"issueOrPullRequest": pull_request(json!({
            "committedDate": "2026-11-03T00:00:00Z",
            "author": {"user": null},
        }))},
        "t2": {"issueOrPullRequest": {
            "__typename": "Issue", "viewerDidAuthor": false, "state": "OPEN", "stateReason": null,
            "body": "b", "createdAt": "2026-11-01T00:00:00Z", "timelineItems": {"nodes": []},
        }},
    }});
    let results = batch_with(
        response,
        &[
            item("o", 1, ActivityKind::IssueOrPullRequest),
            item("o", 2, ActivityKind::IssueOrPullRequest),
            item("o", 3, ActivityKind::IssueOrPullRequest),
        ],
    )
    .await
    .unwrap();

    let commit = |facts: &ActivityFacts| facts.head_commit.clone();
    let first = results[0].as_ref().unwrap();
    assert_eq!(first.head_oid.as_deref(), Some("abc"));
    assert_eq!(
        commit(first),
        Some(HeadCommit {
            committed_at: "2026-11-02T00:00:00Z".to_owned(),
            author_login: Some("octocat".to_owned()),
        })
    );
    assert_eq!(
        commit(results[1].as_ref().unwrap()),
        Some(HeadCommit {
            committed_at: "2026-11-03T00:00:00Z".to_owned(),
            author_login: None,
        })
    );
    let issue = results[2].as_ref().unwrap();
    assert_eq!((issue.head_oid.clone(), commit(issue)), (None, None));
}

#[tokio::test]
async fn should_read_the_head_commit_id_in_a_state_batch() {
    let mut pull_request = json!({
        "__typename": "PullRequest", "viewerDidAuthor": true, "state": "OPEN", "isDraft": false,
    });
    set_head_branch(&mut pull_request, head_ref_json());
    let outcomes = state_with(
        json!({"data": {"t0": {"issueOrPullRequest": pull_request}}}),
        &[item("o", 1, ActivityKind::IssueOrPullRequest)],
    )
    .await
    .unwrap();

    assert_eq!(
        outcomes[0].as_ref().unwrap().head_oid.as_deref(),
        Some("abc")
    );
}

#[test]
fn should_read_the_head_branch_only_for_a_merged_pull_request() {
    let cases = [
        ("MERGED", head_ref_json(), Some(true), Some(true)),
        ("MERGED", protected_head_ref_json(), Some(true), Some(false)),
        ("MERGED", Value::Null, Some(false), Some(false)),
        ("CLOSED", Value::Null, None, None),
        ("OPEN", head_ref_json(), None, None),
    ];
    for (state, head_ref, exists, deletable) in cases {
        let mut subject = json!({
            "viewerDidAuthor": true,
            "state": state,
            "isDraft": false,
        });
        set_head_branch(&mut subject, head_ref.clone());
        let facts = serde_json::from_value::<IssueState>(subject)
            .unwrap()
            .into_facts();
        assert_eq!(facts.head_branch_exists, exists, "{state} {head_ref}");
        assert_eq!(facts.head_branch_deletable, deletable, "{state} {head_ref}");
    }
    let without_field = json!({"viewerDidAuthor": true, "state": "MERGED", "stateReason": null});
    let facts = serde_json::from_value::<IssueState>(without_field)
        .unwrap()
        .into_facts();
    assert_eq!(facts.head_branch_exists, Some(false));
    assert_eq!(facts.head_branch_deletable, Some(false));
}

#[tokio::test]
async fn should_read_an_open_issue_with_the_draft_status_as_a_draft() {
    let cases = [
        ("OPEN", json!({"name": "Draft"}), true),
        ("OPEN", json!({"name": "Backlog"}), false),
        ("OPEN", Value::Null, false),
        ("CLOSED", json!({"name": "Draft"}), false),
    ];
    for (state, status, expected) in cases {
        let response = json!({"data": {
            "rateLimit": {"cost": 1, "remaining": 4900},
            "t0": {"issueOrPullRequest": {
                "__typename": "Issue", "viewerDidAuthor": true, "state": state, "stateReason": null, "status": status,
            }},
        }});

        let outcomes = state_with(response, &[item("o", 1, ActivityKind::IssueOrPullRequest)])
            .await
            .unwrap();

        let facts = outcomes[0].as_ref().unwrap();
        assert_eq!(facts.is_draft, expected, "{state} {status}");
    }
}

#[tokio::test]
async fn should_read_every_state_batch_shape() {
    let issue = |number| item("o", number, ActivityKind::IssueOrPullRequest);
    let items = [
        issue(1),
        issue(2),
        issue(3),
        issue(4),
        issue(5),
        item("o", 6, ActivityKind::Discussion),
        issue(7),
        item("o", 8, ActivityKind::Discussion),
    ];
    let subject = |value: Value| json!({"issueOrPullRequest": value});
    let response = json!({"data": {
        "rateLimit": {"cost": 1, "remaining": 4900},
        "t0": subject(json!({"__typename": "Issue", "viewerDidAuthor": true, "state": "CLOSED", "stateReason": "NOT_PLANNED"})),
        "t1": subject(json!({"__typename": "Issue", "viewerDidAuthor": false, "state": "OPEN", "stateReason": null})),
        "t2": subject(json!({"__typename": "PullRequest", "viewerDidAuthor": true, "state": "OPEN", "isDraft": true})),
        "t3": subject(json!({"__typename": "PullRequest", "viewerDidAuthor": true, "state": "CLOSED", "isDraft": true})),
        "t4": subject(json!({"__typename": "PullRequest", "viewerDidAuthor": false, "state": "MERGED", "isDraft": false})),
        "t5": {"discussion": {"viewerDidAuthor": true}},
        "t6": null,
        "t7": {"discussion": null},
    }});

    let outcomes = state_with(response, &items).await.unwrap();

    assert_eq!(outcomes.len(), 8);
    assert_eq!(
        outcomes[0],
        Ok(state_facts(
            true,
            SubjectState::Closed,
            Some(CloseReason::NotPlanned),
            false
        ))
    );
    assert_eq!(
        outcomes[1],
        Ok(state_facts(false, SubjectState::Open, None, false))
    );
    assert_eq!(
        outcomes[2],
        Ok(state_facts(true, SubjectState::Open, None, true))
    );
    assert_eq!(
        outcomes[3],
        Ok(state_facts(true, SubjectState::Closed, None, false))
    );
    assert_eq!(
        outcomes[4],
        Ok(state_facts(false, SubjectState::Merged, None, false))
    );
    assert_eq!(
        outcomes[5],
        Ok(StateFacts {
            is_author: true,
            bot: None,
            author: None,
            can_write_base: false,
            state: None,
            close_reason: None,
            is_draft: false,
            head_branch_exists: None,
            head_branch_deletable: None,
            head_oid: None,
            labels: None,
        })
    );
    assert!(matches!(outcomes[6], Err(RequestError::NotFound)));
    assert!(matches!(outcomes[7], Err(RequestError::NotFound)));
}

#[tokio::test]
async fn should_give_a_state_alias_error_to_its_item_only() {
    let items = [
        item("o", 1, ActivityKind::IssueOrPullRequest),
        item("o", 2, ActivityKind::IssueOrPullRequest),
    ];
    let response = json!({
        "data": {
            "rateLimit": {"cost": 1, "remaining": 4900},
            "t0": null,
            "t1": {"issueOrPullRequest": {"__typename": "Issue", "viewerDidAuthor": false, "state": "OPEN", "stateReason": null}}
        },
        "errors": [{"type": "FORBIDDEN", "message": "no access", "path": ["t0"]}]
    });

    let outcomes = state_with(response, &items).await.unwrap();

    assert!(matches!(outcomes[0], Err(RequestError::Forbidden(_))));
    assert!(outcomes[1].is_ok());
}

#[test]
fn should_skip_a_newer_bare_review_for_the_latest_comment_body() {
    let events = [
        ActivityEvent::Comment {
            actor: None,
            id: "IC_1".to_owned(),
            body: "Looks close".to_owned(),
            created_at: "2026-11-20T10:00:00Z".to_owned(),
            url: None,
            by_bot: false,
            in_review: false,
        },
        ActivityEvent::Review {
            actor: None,
            id: "PRR_1".to_owned(),
            url: Some("https://github.com/o/r/pull/1#pullrequestreview-2".to_owned()),
            created_at: "2026-11-21T10:00:00Z".to_owned(),
            by_bot: false,
            state: ReviewState::Commented,
            body: String::new(),
        },
    ];

    assert_eq!(newest_comment_body(&events).as_deref(), Some("Looks close"));
}
