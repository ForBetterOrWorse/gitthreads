use reqwest::header::{ACCEPT, HeaderMap, IF_NONE_MATCH};
use reqwest::{Method, StatusCode};
use secrecy::SecretString;
use serde::de::DeserializeOwned;

use super::limits::{Api, RequestError, classify};
use super::{GitHubClient, body_message, decode_text, read_response, record_failure};
use crate::diagnostics::event::Api as LoggedApi;

#[derive(Debug, Clone)]
pub struct RestResponse {
    /// The operation name the request was sent under.
    pub op: &'static str,
    pub status: u16,
    pub headers: HeaderMap,
    pub body: String,
}

impl RestResponse {
    pub fn json<T: DeserializeOwned>(&self) -> Result<T, RequestError> {
        decode_text(self.op, &self.body)
    }
}

#[derive(Default)]
struct Extras<'a> {
    if_none_match: Option<&'a str>,
    accept: Option<&'a str>,
    body: Option<serde_json::Value>,
}

impl GitHubClient {
    /// `if_none_match` is an ETag sent verbatim. A `304` comes back as `Ok`.
    pub async fn rest_get(
        &self,
        op: &'static str,
        path: &str,
        token: &SecretString,
        if_none_match: Option<&str>,
    ) -> Result<RestResponse, RequestError> {
        let extras = Extras {
            if_none_match,
            ..Extras::default()
        };
        self.rest(op, Method::GET, path, token, extras).await
    }

    pub async fn rest_get_accept(
        &self,
        op: &'static str,
        path: &str,
        token: &SecretString,
        accept: &str,
    ) -> Result<RestResponse, RequestError> {
        let extras = Extras {
            accept: Some(accept),
            ..Extras::default()
        };
        self.rest(op, Method::GET, path, token, extras).await
    }

    pub async fn rest_send(
        &self,
        op: &'static str,
        method: Method,
        path: &str,
        token: &SecretString,
        body: Option<serde_json::Value>,
    ) -> Result<RestResponse, RequestError> {
        let extras = Extras {
            body,
            ..Extras::default()
        };
        self.rest(op, method, path, token, extras).await
    }

    async fn rest(
        &self,
        op: &'static str,
        method: Method,
        path: &str,
        token: &SecretString,
        extras: Extras<'_>,
    ) -> Result<RestResponse, RequestError> {
        if let Some(resume_at) = self.gate.blocked_until(Api::Rest, self.clock.now()) {
            return Err(RequestError::RateLimited { resume_at });
        }
        let url = self.resolve(path)?;
        let mut request = self.authorize(self.http.request(method, url.clone()), &url, token)?;
        if let Some(etag) = extras.if_none_match {
            request = request.header(IF_NONE_MATCH, etag);
        }
        if let Some(accept) = extras.accept {
            request = request.header(ACCEPT, accept);
        }
        if let Some(body) = &extras.body {
            request = request.json(body);
        }

        let raw = read_response(request, op)
            .await
            .inspect_err(|error| record_failure(LoggedApi::Rest, op, error, None))?;
        let now = self.clock.now();
        if raw.status == StatusCode::NOT_MODIFIED.as_u16() {
            self.gate.note_answer(Api::Rest);
            return Ok(RestResponse {
                op,
                status: raw.status,
                headers: raw.headers,
                body: raw.body,
            });
        }
        let message = body_message(&raw.body);
        if let Some(error) = classify(raw.status, &raw.headers, now, &message) {
            let error = self.settle(Api::Rest, error, &raw.headers, now);
            record_failure(LoggedApi::Rest, op, &error, Some(raw.status));
            return Err(error);
        }
        self.gate.note_answer(Api::Rest);
        if (300..400).contains(&raw.status) {
            let error = RequestError::Http {
                status: raw.status,
                message: "unexpected redirect".to_owned(),
            };
            record_failure(LoggedApi::Rest, op, &error, Some(raw.status));
            return Err(error);
        }
        Ok(RestResponse {
            op,
            status: raw.status,
            headers: raw.headers,
            body: raw.body,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::github::test_support::mock_client;
    use chrono::Utc;
    use serde_json::json;
    use wiremock::matchers::{body_json, header, header_exists, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    const TOKEN: &str = "ghp_mock";

    #[tokio::test]
    async fn should_pass_a_304_through_as_ok() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .respond_with(ResponseTemplate::new(304).insert_header("etag", "\"abc\""))
            .mount(&server)
            .await;
        let client = mock_client(&server.uri());
        let response = client
            .rest_get(
                "Test",
                "/notifications",
                &SecretString::from(TOKEN),
                Some("\"abc\""),
            )
            .await
            .unwrap();
        assert_eq!(response.status, 304);
        assert!(response.body.is_empty());
    }

    #[tokio::test]
    async fn should_send_if_none_match_verbatim() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/notifications"))
            .and(header("if-none-match", "\"3f2a9c\""))
            .respond_with(ResponseTemplate::new(304))
            .expect(1)
            .mount(&server)
            .await;
        let client = mock_client(&server.uri());
        client
            .rest_get(
                "Test",
                "/notifications",
                &SecretString::from(TOKEN),
                Some("\"3f2a9c\""),
            )
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn should_send_the_standard_headers() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/user"))
            .and(header("authorization", "Bearer ghp_mock"))
            .and(header("x-github-api-version", crate::github::API_VERSION))
            .and(header("accept", "application/vnd.github+json"))
            .and(header("user-agent", "GitThreads"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"login": "mockuser"})))
            .expect(1)
            .mount(&server)
            .await;
        let client = mock_client(&server.uri());
        let response = client
            .rest_get("Test", "/user", &SecretString::from(TOKEN), None)
            .await
            .unwrap();
        let body: serde_json::Value = response.json().unwrap();
        assert_eq!(body["login"], "mockuser");
    }

    #[tokio::test]
    async fn should_override_accept_for_release_html() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(header("accept", "application/vnd.github.html+json"))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(json!({"body_html": "<p>x</p>"})),
            )
            .expect(1)
            .mount(&server)
            .await;
        let client = mock_client(&server.uri());
        client
            .rest_get_accept(
                "Test",
                "/repos/o/r/releases/1",
                &SecretString::from(TOKEN),
                "application/vnd.github.html+json",
            )
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn should_send_a_json_body_with_rest_send() {
        let server = MockServer::start().await;
        Mock::given(method("PATCH"))
            .and(path("/notifications/threads/1"))
            .and(body_json(json!({"read": true})))
            .and(header_exists("authorization"))
            .respond_with(ResponseTemplate::new(205))
            .expect(1)
            .mount(&server)
            .await;
        let client = mock_client(&server.uri());
        let response = client
            .rest_send(
                "Test",
                Method::PATCH,
                "/notifications/threads/1",
                &SecretString::from(TOKEN),
                Some(json!({"read": true})),
            )
            .await
            .unwrap();
        assert_eq!(response.status, 205);
    }

    #[tokio::test]
    async fn should_map_403_with_retry_after_to_rate_limited() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .respond_with(ResponseTemplate::new(403).insert_header("retry-after", "30"))
            .mount(&server)
            .await;
        let before = Utc::now();
        let error = client_get(&server).await.unwrap_err();
        let RequestError::RateLimited { resume_at } = error else {
            panic!("expected RateLimited, got {error:?}");
        };
        let wait = (resume_at - before).num_seconds();
        assert!((29..=31).contains(&wait), "wait was {wait}");
    }

    #[tokio::test]
    async fn should_map_403_with_remaining_zero_to_rate_limited_at_reset() {
        let server = MockServer::start().await;
        let reset = Utc::now().timestamp() + 600;
        Mock::given(method("GET"))
            .respond_with(
                ResponseTemplate::new(403)
                    .insert_header("x-ratelimit-remaining", "0")
                    .insert_header("x-ratelimit-reset", reset.to_string().as_str()),
            )
            .mount(&server)
            .await;
        let error = client_get(&server).await.unwrap_err();
        let RequestError::RateLimited { resume_at } = error else {
            panic!("expected RateLimited, got {error:?}");
        };
        assert_eq!(resume_at.timestamp(), reset);
    }

    #[tokio::test]
    async fn should_map_429_to_rate_limited() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .respond_with(ResponseTemplate::new(429))
            .mount(&server)
            .await;
        let error = client_get(&server).await.unwrap_err();
        assert!(matches!(error, RequestError::RateLimited { .. }));
    }

    #[tokio::test]
    async fn should_map_a_refused_connection_to_offline() {
        let port = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let client = mock_client(&format!("http://127.0.0.1:{port}"));
        assert_eq!(
            client
                .rest_get("Test", "/user", &SecretString::from(TOKEN), None)
                .await
                .unwrap_err(),
            RequestError::Offline
        );
    }

    #[tokio::test]
    async fn should_not_follow_a_redirect_to_another_origin() {
        let origin = MockServer::start().await;
        let other = MockServer::start().await;
        Mock::given(method("GET"))
            .respond_with(ResponseTemplate::new(200))
            .mount(&other)
            .await;
        Mock::given(method("GET"))
            .and(path("/user"))
            .respond_with(
                ResponseTemplate::new(302)
                    .insert_header("location", format!("{}/stolen", other.uri()).as_str()),
            )
            .mount(&origin)
            .await;
        let client = mock_client(&origin.uri());
        let error = client
            .rest_get("Test", "/user", &SecretString::from(TOKEN), None)
            .await
            .unwrap_err();
        assert!(matches!(error, RequestError::Http { status: 302, .. }));
        assert!(other.received_requests().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn should_follow_a_same_origin_redirect_with_the_token() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/old"))
            .respond_with(ResponseTemplate::new(301).insert_header("location", "/new"))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/new"))
            .and(header("authorization", "Bearer ghp_mock"))
            .respond_with(ResponseTemplate::new(200))
            .expect(1)
            .mount(&server)
            .await;
        let client = mock_client(&server.uri());
        let response = client
            .rest_get("Test", "/old", &SecretString::from(TOKEN), None)
            .await
            .unwrap();
        assert_eq!(response.status, 200);
    }

    #[tokio::test]
    async fn should_rebase_a_full_url_before_sending() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/repos/o/r/pulls/1"))
            .respond_with(ResponseTemplate::new(200))
            .expect(1)
            .mount(&server)
            .await;
        let client = mock_client(&server.uri());
        client
            .rest_get(
                "Test",
                "https://api.github.com/repos/o/r/pulls/1",
                &SecretString::from(TOKEN),
                None,
            )
            .await
            .unwrap();
    }

    #[test]
    fn should_record_the_field_path_of_a_rest_parse_failure_and_never_the_value() {
        #[derive(serde::Deserialize, Debug)]
        struct Items {
            #[allow(dead_code)]
            items: Vec<Item>,
        }
        #[derive(serde::Deserialize, Debug)]
        struct Item {
            #[allow(dead_code)]
            id: u64,
        }
        let lines = crate::diagnostics::test_log::lines_during(|| {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                let server = MockServer::start().await;
                Mock::given(method("GET"))
                    .respond_with(
                        ResponseTemplate::new(200)
                            .set_body_json(json!({"items": [{"id": 1}, {"id": "canary-repo"}]})),
                    )
                    .mount(&server)
                    .await;
                let response = mock_client(&server.uri())
                    .rest_get("RestParseProbe", "/x", &SecretString::from(TOKEN), None)
                    .await
                    .unwrap();
                let _ = response.json::<Items>();
            });
        });
        let line = lines
            .iter()
            .find(|line| line.contains("op=RestParseProbe"))
            .expect("a parse.failed line");
        assert!(
            line.starts_with("ERROR parse.failed op=RestParseProbe type=")
                && line.ends_with(" path=items[1].id"),
            "{line}"
        );
        assert!(lines.iter().all(|line| !line.contains("canary")));
    }

    #[test]
    fn should_not_record_an_offline_request_failure() {
        let port = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let lines = crate::diagnostics::test_log::lines_during(|| {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                let _ = mock_client(&format!("http://127.0.0.1:{port}"))
                    .rest_get("OfflineProbe", "/user", &SecretString::from(TOKEN), None)
                    .await;
            });
        });
        assert!(lines.iter().all(|line| !line.contains("op=OfflineProbe")));
    }

    #[test]
    fn should_record_a_failed_rest_request_without_github_text() {
        let lines = crate::diagnostics::test_log::lines_during(|| {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                let server = MockServer::start().await;
                Mock::given(method("GET"))
                    .respond_with(
                        ResponseTemplate::new(403)
                            .set_body_json(json!({"message": "no access to canary-repo"})),
                    )
                    .mount(&server)
                    .await;
                let _ = mock_client(&server.uri())
                    .rest_get(
                        "LoggedFailure",
                        "/repos/o/canary-repo",
                        &SecretString::from(TOKEN),
                        None,
                    )
                    .await;
            });
        });
        assert!(lines.contains(
            &"WARN request.failed api=rest op=LoggedFailure kind=forbidden status=403".to_owned()
        ));
        assert!(lines.iter().all(|line| !line.contains("canary")));
    }

    async fn client_get(server: &MockServer) -> Result<RestResponse, RequestError> {
        mock_client(&server.uri())
            .rest_get("Test", "/notifications", &SecretString::from(TOKEN), None)
            .await
    }
}
