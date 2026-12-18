//! Serves GitHub answers in which every string is a planted name, drives the real request code
//! through them, and checks that no planted name reaches the diagnostic log.

use chrono::Utc;
use secrecy::SecretString;
use serde::Deserialize;
use serde_json::json;
use wiremock::matchers::method;
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::{DiagEvent, record, test_log};
use crate::github::GitHubClient;
use crate::github::limits::RequestError;
use crate::github::test_support::mock_client;

const QUERY: &str = "query Viewer { viewer { login } }";
const PATH: &str = "/repos/canary-owner/canary-repo/issues/1";

#[derive(Deserialize, Debug)]
struct Counted {
    #[allow(dead_code)]
    viewer: Counts,
}

#[derive(Deserialize, Debug)]
struct Counts {
    #[allow(dead_code)]
    total: u32,
}

#[derive(Deserialize, Debug)]
struct Issue {
    #[allow(dead_code)]
    number: u32,
}

fn token() -> SecretString {
    SecretString::from("ghp_mock")
}

async fn serve(verb: &str, template: ResponseTemplate) -> (MockServer, GitHubClient) {
    let server = MockServer::start().await;
    Mock::given(method(verb))
        .respond_with(template)
        .mount(&server)
        .await;
    let client = mock_client(&server.uri());
    (server, client)
}

async fn rest(op: &'static str, template: ResponseTemplate) -> Result<(), RequestError> {
    let (_server, client) = serve("GET", template).await;
    client.rest_get(op, PATH, &token(), None).await.map(|_| ())
}

async fn graphql(op: &'static str, template: ResponseTemplate) -> Result<(), RequestError> {
    let (_server, client) = serve("POST", template).await;
    client
        .graphql::<Counted>(op, QUERY, json!({}), &token())
        .await
        .map(|_| ())
}

async fn drive() {
    let message = json!({"message": "no access to canary-owner/canary-repo by canary-login"});

    let _ = rest(
        "PlantedForbidden",
        ResponseTemplate::new(403).set_body_json(&message),
    )
    .await;
    let _ = rest(
        "PlantedBadGateway",
        ResponseTemplate::new(502).set_body_json(&message),
    )
    .await;
    let _ = rest(
        "PlantedRateLimited",
        ResponseTemplate::new(403)
            .insert_header("x-ratelimit-resource", "canary-resource")
            .insert_header("x-ratelimit-remaining", "0")
            .insert_header(
                "x-ratelimit-reset",
                (Utc::now().timestamp() + 600).to_string().as_str(),
            )
            .set_body_json(&message),
    )
    .await;

    let _ = graphql(
        "PlantedGraphqlErrors",
        ResponseTemplate::new(200).set_body_json(json!({
            "data": null,
            "errors": [
                {"message": "Could not resolve canary-owner/canary-repo", "type": "NOT_FOUND"},
                {"message": "canary title", "path": ["canary-login"]},
            ],
        })),
    )
    .await;
    let _ = graphql(
        "PlantedGraphqlParse",
        ResponseTemplate::new(200)
            .set_body_json(json!({"data": {"viewer": {"total": "canary title"}}})),
    )
    .await;

    let (_server, client) = serve(
        "GET",
        ResponseTemplate::new(200).set_body_json(json!({"number": "canary title"})),
    )
    .await;
    let response = client
        .rest_get("PlantedRestParse", PATH, &token(), None)
        .await
        .expect("a 200 answer");
    let _ = response.json::<Issue>();

    // The sync loop records the class of a failed request, so a real failed request supplies it.
    let error = rest(
        "PlantedSyncSource",
        ResponseTemplate::new(502).set_body_json(&message),
    )
    .await
    .expect_err("a 502 answer");
    record(DiagEvent::SyncFailed {
        stage: "planted",
        kind: error.kind(),
        consecutive: 1,
    });
}

#[test]
fn should_keep_planted_github_names_out_of_the_log() {
    super::install_panic_hook();
    let lines = test_log::lines_during(|| {
        tokio::runtime::Runtime::new().unwrap().block_on(drive());
        let _ = std::panic::catch_unwind(|| panic!("canary-repo canary title"));
    });

    for expected in [
        "request.failed api=rest op=PlantedForbidden",
        "request.failed api=rest op=PlantedBadGateway",
        "request.failed api=graphql op=PlantedGraphqlErrors",
        "parse.failed op=PlantedGraphqlParse",
        "parse.failed op=PlantedRestParse",
        "rate_limit.hold",
        "sync.failed stage=planted",
        "crash at=",
    ] {
        assert!(
            lines.iter().any(|line| line.contains(expected)),
            "no `{expected}` line in {lines:#?}"
        );
    }
    assert!(
        lines.iter().all(|line| !line.contains("canary")),
        "{lines:#?}"
    );
}
