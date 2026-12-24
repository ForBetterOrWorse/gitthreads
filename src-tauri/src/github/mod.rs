pub mod api_path;
pub mod bots;
pub mod graphql;
pub mod head_branch;
pub mod limits;
pub mod notification;
pub mod rest;
pub mod teams;

use std::sync::Arc;
use std::time::Duration;

use jiff::Timestamp;
use reqwest::header::{ACCEPT, HeaderMap, HeaderValue};
use reqwest::redirect::Policy;
use reqwest::{Client, RequestBuilder};
use secrecy::{ExposeSecret, SecretString};
use serde::de::DeserializeOwned;
use url::Url;

use crate::actions::{Clock, SystemClock};
use crate::config::Config;
use crate::diagnostics::event::OfflineCause;
use api_path::ApiPath;
use limits::RequestError;

const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
/// Shorter than `REQUEST_TIMEOUT`, so a connection that never opened is told apart from a request
/// that got no answer.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_REDIRECTS: usize = 10;
pub const API_VERSION: &str = "2026-03-10";
const USER_AGENT: &str = "GitThreads";
pub(crate) const DEFAULT_ACCEPT: &str = "application/vnd.github+json";

#[derive(Clone)]
pub struct GitHubClient {
    http: Client,
    api_url: Url,
    graphql_url: Url,
    budget: Arc<graphql::GraphqlBudget>,
    gate: Arc<limits::RateLimitGate>,
    clock: Arc<dyn Clock>,
}

impl std::fmt::Debug for GitHubClient {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("GitHubClient")
            .field("api_url", &self.api_url)
            .field("graphql_url", &self.graphql_url)
            .finish_non_exhaustive()
    }
}

impl GitHubClient {
    pub fn new(config: &Config) -> Result<Self, RequestError> {
        let init_error = |message: &str| RequestError::Http {
            status: 0,
            message: message.to_owned(),
        };
        let api_url = Url::parse(&config.api_url).map_err(|_| init_error("invalid API URL"))?;
        let graphql_url =
            Url::parse(&config.graphql_url).map_err(|_| init_error("invalid GraphQL URL"))?;

        let mut headers = HeaderMap::new();
        headers.insert(ACCEPT, HeaderValue::from_static(DEFAULT_ACCEPT));
        headers.insert(
            "x-github-api-version",
            HeaderValue::from_static(API_VERSION),
        );

        let same_origin_only = Policy::custom(|attempt| {
            let same_origin = attempt
                .previous()
                .last()
                .is_some_and(|previous| previous.origin() == attempt.url().origin());
            if same_origin && attempt.previous().len() < MAX_REDIRECTS {
                attempt.follow()
            } else {
                attempt.stop()
            }
        });

        let http = Client::builder()
            .timeout(REQUEST_TIMEOUT)
            .connect_timeout(CONNECT_TIMEOUT)
            .https_only(!config.mock_mode)
            .redirect(same_origin_only)
            .user_agent(USER_AGENT)
            .default_headers(headers)
            .build()
            .map_err(|_| init_error("could not build the HTTP client"))?;

        Ok(Self {
            http,
            api_url,
            graphql_url,
            budget: Arc::default(),
            gate: Arc::default(),
            clock: Arc::new(SystemClock),
        })
    }

    /// Uses `clock` for classifying rate limits and for the rate-limit gate.
    #[cfg(test)]
    pub(crate) fn with_clock(mut self, clock: Arc<dyn Clock>) -> Self {
        self.clock = clock;
        self
    }

    /// Waits exactly the rate-limit time, so tests can compare times.
    #[cfg(test)]
    pub(crate) fn without_jitter(mut self) -> Self {
        fn none() -> f64 {
            0.0
        }
        self.gate = Arc::new(limits::RateLimitGate::with_random(none));
        self
    }

    /// Records GitHub's answer with the rate-limit gate. A rate limit comes back with the gate's
    /// time, which includes the backoff and jitter, so every caller waits for the same moment. Any
    /// other error is an answer that ends the API's hold.
    fn settle(
        &self,
        api: limits::Api,
        error: RequestError,
        headers: &reqwest::header::HeaderMap,
        now: Timestamp,
    ) -> RequestError {
        match error {
            RequestError::RateLimited { resume_at } => RequestError::RateLimited {
                resume_at: self.gate.note_rate_limit(api, resume_at, headers, now),
            },
            other => {
                self.gate.note_answer(api);
                other
            }
        }
    }

    /// Receives the latest rate-limit resume time across both APIs each time it changes.
    pub fn subscribe_rate_limit_hold(&self) -> tokio::sync::watch::Receiver<Option<Timestamp>> {
        self.gate.subscribe()
    }

    /// The latest rate-limit resume time across both APIs, while it is still in the future.
    pub fn rate_limit_hold(&self) -> Option<Timestamp> {
        self.gate.hold_at(self.clock.now())
    }

    fn api_base(&self) -> &str {
        self.api_url.as_str().trim_end_matches('/')
    }

    /// Reduces a URL taken from a GitHub response to its path and query on the configured API base.
    pub fn rebase_url(&self, url: &str) -> Result<String, RequestError> {
        let parsed = Url::parse(url).map_err(|_| RequestError::Http {
            status: 0,
            message: "invalid URL".to_owned(),
        })?;
        let mut rebased = self.api_base().to_owned();
        rebased.push_str(parsed.path());
        if let Some(query) = parsed.query() {
            rebased.push('?');
            rebased.push_str(query);
        }
        Ok(rebased)
    }

    /// Puts `path` on the API base.
    pub(crate) fn resolve(&self, path: &ApiPath) -> Result<Url, RequestError> {
        let full = format!("{}{}", self.api_base(), path.as_str());
        Url::parse(&full).map_err(|_| RequestError::Http {
            status: 0,
            message: "invalid URL".to_owned(),
        })
    }

    /// Attaches the token only when the URL's origin is the configured API or GraphQL origin.
    pub(crate) fn authorize(
        &self,
        request: RequestBuilder,
        url: &Url,
        token: &SecretString,
    ) -> Result<RequestBuilder, RequestError> {
        let origin = url.origin();
        if origin == self.api_url.origin() || origin == self.graphql_url.origin() {
            Ok(request.bearer_auth(token.expose_secret()))
        } else {
            Err(RequestError::Http {
                status: 0,
                message: "refusing to send credentials to an untrusted origin".to_owned(),
            })
        }
    }
}

/// The `rel="next"` target of a `Link` header, as GitHub sent it. Callers turn it into a path with `ApiPath::next_page`.
pub fn next_link(headers: &HeaderMap) -> Option<String> {
    let link = headers.get(reqwest::header::LINK)?.to_str().ok()?;
    link.split(',').find_map(|part| {
        let (target, params) = part.split_once(';')?;
        let is_next = params
            .split(';')
            .any(|param| param.trim() == "rel=\"next\"");
        let target = target.trim().strip_prefix('<')?.strip_suffix('>')?;
        is_next.then(|| target.to_owned())
    })
}

/// Records one failed request in the diagnostic log: which API and operation, the failure's class,
/// and the HTTP status when GitHub answered. A request that never left because of a rate-limit
/// hold, and an offline failure, are not recorded.
pub(crate) fn record_failure(
    api: crate::diagnostics::event::Api,
    op: &'static str,
    error: &RequestError,
    status: Option<u16>,
) {
    // A connection failure says nothing about GitHub or the app, and the sync that hit it
    // records the outage.
    let kind = error.kind();
    if kind == crate::diagnostics::event::FailureKind::Offline {
        return;
    }
    let (gql_type, line) = match error {
        RequestError::GraphQl {
            error_type, line, ..
        } => (Some(*error_type), *line),
        _ => (None, None),
    };
    crate::diagnostics::record(crate::diagnostics::DiagEvent::RequestFailed {
        api,
        op,
        kind,
        status,
        gql_type,
        line,
    });
}

/// Reads `text` as a `T`. A body that does not fit records `parse.failed` and fails as an
/// unexpected body.
pub(crate) fn decode_text<T: DeserializeOwned>(
    op: &'static str,
    text: &str,
) -> Result<T, RequestError> {
    serde_path_to_error::deserialize(&mut serde_json::Deserializer::from_str(text))
        .map_err(|error| parse_failed::<T>(op, &error))
}

/// Reads a JSON value as a `T`, like `decode_text`.
pub(crate) fn decode_value<T: DeserializeOwned>(
    op: &'static str,
    value: serde_json::Value,
) -> Result<T, RequestError> {
    serde_path_to_error::deserialize(value).map_err(|error| parse_failed::<T>(op, &error))
}

/// Records where a decode failed: the type, and the field names down to the value that did not
/// fit, never the value. A syntax error has no path.
fn parse_failed<T>(
    op: &'static str,
    error: &serde_path_to_error::Error<serde_json::Error>,
) -> RequestError {
    use crate::diagnostics::validated::{FieldPath, Segment};
    use serde_path_to_error::Segment as Step;

    let path = if error.inner().classify() == serde_json::error::Category::Data {
        error
            .path()
            .iter()
            .map(|step| match step {
                Step::Seq { index } => Some(Segment::Index(*index)),
                Step::Map { key } => Some(Segment::Key(key)),
                Step::Enum { variant } => Some(Segment::Variant(variant)),
                Step::Unknown => None,
            })
            .collect::<Option<Vec<_>>>()
            .filter(|segments| !segments.is_empty())
            .and_then(FieldPath::new)
    } else {
        None
    };
    crate::diagnostics::record(crate::diagnostics::DiagEvent::ParseFailed {
        op,
        type_name: std::any::type_name::<T>(),
        path,
    });
    RequestError::Http {
        status: 200,
        message: "unexpected response body".to_owned(),
    }
}

/// `reading_body` says whether the response had begun to arrive, which the error doesn't.
fn transport_error(error: &reqwest::Error, reading_body: bool) -> RequestError {
    if error.is_connect() || error.is_timeout() {
        RequestError::Offline(offline_cause(error, reading_body))
    } else {
        RequestError::Http {
            status: 0,
            message: "request failed".to_owned(),
        }
    }
}

/// The order matters: a failed name lookup is also a connect error.
fn offline_cause(error: &reqwest::Error, reading_body: bool) -> OfflineCause {
    if error.is_dns() {
        OfflineCause::Dns
    } else if error.is_connect() && error.is_timeout() {
        OfflineCause::ConnectTimeout
    } else if error.is_connect() {
        OfflineCause::Connect
    } else if reading_body {
        OfflineCause::BodyTimeout
    } else {
        OfflineCause::Timeout
    }
}

pub(crate) struct RawResponse {
    pub status: u16,
    pub headers: HeaderMap,
    pub body: String,
}

/// Sends the request and reads the whole response. Every GitHub call goes through here, so debug builds log each one.
pub(crate) async fn read_response(
    request: RequestBuilder,
    operation: &'static str,
) -> Result<RawResponse, RequestError> {
    let (client, built) = request.build_split();
    let built = built.map_err(|e| transport_error(&e, false))?;
    #[cfg(debug_assertions)]
    let (method, path) = (built.method().to_string(), built.url().path().to_owned());
    let sent = client.execute(built).await;
    #[cfg(debug_assertions)]
    crate::diagnostics::debug_line(format_args!(
        "{}",
        request_log_line(
            &method,
            &path,
            Some(operation),
            match &sent {
                Ok(response) => RequestOutcome::Response {
                    status: response.status().as_u16(),
                    headers: response.headers(),
                },
                Err(_) => RequestOutcome::Error,
            },
        )
    ));
    #[cfg(not(debug_assertions))]
    let _ = operation;
    let response = sent.map_err(|e| transport_error(&e, false))?;
    let status = response.status().as_u16();
    let headers = response.headers().clone();
    let body = response
        .text()
        .await
        .map_err(|e| transport_error(&e, true))?;
    Ok(RawResponse {
        status,
        headers,
        body,
    })
}

#[cfg(debug_assertions)]
pub(crate) enum RequestOutcome<'a> {
    Response { status: u16, headers: &'a HeaderMap },
    Error,
}

/// The debug stderr line for one finished request. It carries the method, the URL path (no host, no query), the GraphQL
/// operation name, the status, and the two rate-limit headers. It never carries the token, other headers, or the body.
#[cfg(debug_assertions)]
pub(crate) fn request_log_line(
    method: &str,
    path: &str,
    operation: Option<&str>,
    outcome: RequestOutcome<'_>,
) -> String {
    let path = path.split(['?', '#']).next().unwrap_or_default();
    let operation = operation.map_or(String::new(), |name| format!(" ({name})"));
    match outcome {
        RequestOutcome::Error => format!("gitthreads: request {method} {path}{operation} -> error"),
        RequestOutcome::Response { status, headers } => {
            let header = |name: &str| {
                headers
                    .get(name)
                    .and_then(|value| value.to_str().ok())
                    .unwrap_or("-")
            };
            format!(
                "gitthreads: request {method} {path}{operation} -> {status} remaining={} resource={}",
                header("x-ratelimit-remaining"),
                header("x-ratelimit-resource"),
            )
        }
    }
}

pub(crate) fn body_message(body: &str) -> String {
    serde_json::from_str::<serde_json::Value>(body)
        .ok()
        .and_then(|value| value.get("message")?.as_str().map(str::to_owned))
        .unwrap_or_default()
}

#[cfg(test)]
pub(crate) mod test_support {
    use super::graphql::{LinkedPullRequest, StateFacts, ThreadAuthor};
    use super::*;
    use crate::dto::SubjectState;

    /// The user's own open pull request, as the lookup of a CI notification's commit answers it.
    pub fn linked_pull_request(number: i64, title: &str) -> LinkedPullRequest {
        LinkedPullRequest {
            number,
            title: title.to_owned(),
            facts: StateFacts {
                is_author: true,
                bot: None,
                author: Some(ThreadAuthor {
                    login: "mockuser".to_owned(),
                    avatar_url: "https://avatars.githubusercontent.com/u/1?v=4".to_owned(),
                    association: None,
                }),
                can_write_base: true,
                state: Some(SubjectState::Open),
                close_reason: None,
                is_draft: false,
                head_branch_exists: None,
                head_branch_deletable: None,
                head_oid: None,
                labels: None,
            },
        }
    }

    /// A head branch that can be deleted: it points at the pull request's head commit, which the
    /// pull request from `set_head_branch` also names, and no rule protects it.
    pub fn head_ref_json() -> serde_json::Value {
        serde_json::json!({
            "id": "REF_1", "name": "feature", "target": {"oid": "abc"},
            "refUpdateRule": null, "rules": {"nodes": []}
        })
    }

    /// `head_ref_json` with a ruleset that forbids deleting the branch.
    pub fn protected_head_ref_json() -> serde_json::Value {
        let mut head_ref = head_ref_json();
        head_ref["rules"] = serde_json::json!({"nodes": [{"type": "DELETION"}]});
        head_ref
    }

    /// Sets the head branch fields a pull request answer carries on `pull_request`, with
    /// `head_ref` as the branch (`null` once the branch is deleted).
    pub fn set_head_branch(pull_request: &mut serde_json::Value, head_ref: serde_json::Value) {
        pull_request["headRefOid"] = serde_json::json!("abc");
        pull_request["headRef"] = head_ref;
        pull_request["headRepository"] =
            serde_json::json!({"viewerPermission": "WRITE", "defaultBranchRef": {"name": "main"}});
    }

    pub fn mock_config(uri: &str) -> Config {
        Config {
            api_url: uri.to_owned(),
            graphql_url: format!("{uri}/graphql"),
            oauth_url: uri.to_owned(),
            oauth_client_id: "mock-client-id".to_owned(),
            mock_mode: true,
            keychain_service: "test".to_owned(),
            accounts_dir_name: "accounts".to_owned(),
            active_account_file_name: "active-account".to_owned(),
            update_endpoint: crate::config::UpdateEndpoint::Off,
            changelog_feed_url: format!("{uri}/changelog/feed/"),
            blog_feed_url: format!("{uri}/blog/feed/"),
            github_status_url: format!("{uri}/github-status/summary.json"),
        }
    }

    pub fn mock_client(uri: &str) -> GitHubClient {
        GitHubClient::new(&mock_config(uri))
            .unwrap()
            .without_jitter()
    }

    /// The `kN` numbers of an `ActivityBatch` or `StateBatch` request, in alias order.
    pub fn batch_numbers(request: &wiremock::Request) -> Vec<i64> {
        let body: serde_json::Value = serde_json::from_slice(&request.body).unwrap();
        (0..)
            .map_while(|index| body["variables"][format!("k{index}")].as_i64())
            .collect()
    }

    /// What one alias of a batch answer holds.
    pub enum AliasAnswer {
        /// The alias value, such as `{"issueOrPullRequest": {...}}`.
        Value(serde_json::Value),
        /// A null alias with an error of this `type` under the alias path.
        Error(&'static str),
    }

    /// Answers each `ActivityBatch` or `StateBatch` alias `tN` with what `answer` gives for its number `kN`.
    pub struct BatchResponder<F> {
        pub answer: F,
        pub remaining: i64,
    }

    impl<F> wiremock::Respond for BatchResponder<F>
    where
        F: Fn(i64) -> AliasAnswer + Send + Sync,
    {
        fn respond(&self, request: &wiremock::Request) -> wiremock::ResponseTemplate {
            let mut data = serde_json::Map::new();
            data.insert(
                "rateLimit".to_owned(),
                serde_json::json!({"cost": 1, "remaining": self.remaining}),
            );
            let mut errors = Vec::new();
            for (index, number) in batch_numbers(request).into_iter().enumerate() {
                let alias = format!("t{index}");
                match (self.answer)(number) {
                    AliasAnswer::Value(value) => {
                        data.insert(alias, value);
                    }
                    AliasAnswer::Error(kind) => {
                        errors.push(serde_json::json!({
                            "type": kind, "message": format!("{kind} {number}"), "path": [alias]
                        }));
                        data.insert(alias, serde_json::Value::Null);
                    }
                }
            }
            let mut body = serde_json::json!({ "data": data });
            if !errors.is_empty() {
                body["errors"] = serde_json::Value::Array(errors);
            }
            wiremock::ResponseTemplate::new(200).set_body_json(body)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::*;
    use super::*;
    use serde_json::json;

    fn source_files(dir: &std::path::Path, out: &mut Vec<(String, String)>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                source_files(&path, out);
            } else if path.extension().is_some_and(|extension| extension == "rs") {
                out.push((
                    path.display().to_string(),
                    std::fs::read_to_string(&path).unwrap(),
                ));
            }
        }
    }

    /// A parse failure logs the field names down to the value that did not fit. Those names are
    /// ours only while no response type is keyed by data (a map from repository name to value) and
    /// no field holds an open-ended `Value` that a decode could fail inside. A `Value` accepts any
    /// JSON, so the two allowed ones cannot fail: `Envelope::data` is decoded later by type, and
    /// `GraphQlError::path` is a list of keys and indexes.
    #[test]
    fn should_hold_no_data_keyed_maps_in_github_responses() {
        let maps = regex::Regex::new(r"\b(HashMap|BTreeMap)<String").unwrap();
        let value = regex::Regex::new(r"\bValue\b").unwrap();
        let declaration = regex::Regex::new(r"^(pub(\([a-z]+\))? )?(struct|enum) ").unwrap();
        let test_module =
            regex::Regex::new(r"\n#\[cfg\(test\)\]\n(pub(\([a-z]+\))? )?mod ").unwrap();
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = Vec::new();
        source_files(&root.join("github"), &mut files);
        source_files(&root.join("conversation"), &mut files);
        assert!(!files.is_empty(), "no source files found");
        for (file, source) in files {
            // Test modules build their own fixtures. A `#[cfg(test)]` on a single item is not one.
            let code = test_module.split(&source).next().unwrap_or_default();
            let mut deserialized = false;
            let mut inside: Option<String> = None;
            for line in code.lines() {
                let trimmed = line.trim();
                if trimmed.starts_with("#[derive(") {
                    deserialized |= trimmed.contains("Deserialize");
                } else if inside.is_none() && declaration.is_match(trimmed) {
                    if deserialized && trimmed.ends_with('{') {
                        inside = trimmed.split_whitespace().find_map(|word| {
                            word.chars()
                                .next()
                                .filter(|c| c.is_uppercase())
                                .map(|_| word.trim_end_matches('{').to_owned())
                        });
                    }
                    deserialized = false;
                } else if let Some(name) = &inside {
                    if line == "}" {
                        inside = None;
                    } else if maps.is_match(trimmed) {
                        panic!("{file}: `{name}` is deserialized and is keyed by data: {trimmed}");
                    } else if !matches!(name.as_str(), "Envelope" | "GraphQlError")
                        && value.is_match(trimmed)
                    {
                        panic!("{file}: `{name}` is deserialized and holds a `Value`: {trimmed}");
                    }
                } else if !trimmed.starts_with("#[") {
                    deserialized = false;
                }
            }
        }
    }

    /// Answers one request with headers that promise a body, then sends none. The connection stays
    /// open until the returned handle is dropped.
    fn stalled_body_server() -> (
        std::net::SocketAddr,
        std::thread::JoinHandle<std::net::TcpStream>,
    ) {
        use std::io::{Read, Write};

        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let _ = stream.read(&mut [0; 4096]).unwrap();
            stream
                .write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 10\r\n\r\n")
                .unwrap();
            stream
        });
        (addr, server)
    }

    #[tokio::test]
    async fn should_name_the_cause_of_an_offline_failure() {
        let builder = || Client::builder().no_proxy();
        let short = Duration::from_secs(2);
        let closed = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap();
        // Never accepts: the system completes the TCP handshake, and then nothing answers.
        let silent = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let silent_addr = silent.local_addr().unwrap();
        let (stalled_addr, _stalled) = stalled_body_server();
        let cases = [
            (
                builder(),
                "http://gitthreads.invalid/".to_owned(),
                OfflineCause::Dns,
            ),
            // The TLS handshake is part of connecting.
            (
                builder().connect_timeout(short),
                format!("https://{silent_addr}/"),
                OfflineCause::ConnectTimeout,
            ),
            (
                builder(),
                format!("http://{closed}/"),
                OfflineCause::Connect,
            ),
            (
                builder().timeout(short),
                format!("http://{stalled_addr}/"),
                OfflineCause::BodyTimeout,
            ),
            (
                builder().timeout(short),
                format!("http://{silent_addr}/"),
                OfflineCause::Timeout,
            ),
        ];
        for (client, url, cause) in cases {
            let request = client.build().unwrap().get(&url);
            let error = read_response(request, "Test").await.err();
            assert_eq!(error, Some(RequestError::Offline(cause)), "{url}");
        }
    }

    #[test]
    fn should_rebase_a_foreign_host_url_onto_the_configured_base() {
        let client = mock_client("http://127.0.0.1:4010");
        let rebased = client
            .rebase_url("https://evil.example.com/repositories/1/pulls/2?page=3&per_page=50")
            .unwrap();
        assert_eq!(
            rebased,
            "http://127.0.0.1:4010/repositories/1/pulls/2?page=3&per_page=50"
        );
    }

    #[test]
    fn should_rebase_without_a_query() {
        let client = mock_client("http://127.0.0.1:4010/");
        assert_eq!(
            client
                .rebase_url("https://api.github.com/repos/o/r/pulls/1")
                .unwrap(),
            "http://127.0.0.1:4010/repos/o/r/pulls/1"
        );
    }

    #[test]
    fn should_reject_an_unparseable_url_when_rebasing() {
        let client = mock_client("http://127.0.0.1:4010");
        assert!(client.rebase_url("not a url").is_err());
    }

    #[test]
    fn should_refuse_credentials_for_an_untrusted_origin() {
        let client = mock_client("http://127.0.0.1:4010");
        let url = Url::parse("http://127.0.0.1:4011/x").unwrap();
        let request = client.http.get(url.clone());
        assert!(
            client
                .authorize(request, &url, &SecretString::from("ghp_mock"))
                .is_err()
        );
    }

    #[test]
    fn should_find_the_next_link_among_other_relations() {
        let mut headers = HeaderMap::new();
        headers.insert(
            reqwest::header::LINK,
            HeaderValue::from_static(
                "<https://api.github.com/user/teams?page=1>; rel=\"prev\", \
                 <https://api.github.com/user/teams?page=3>; rel=\"next\", \
                 <https://api.github.com/user/teams?page=5>; rel=\"last\"",
            ),
        );
        assert_eq!(
            next_link(&headers).as_deref(),
            Some("https://api.github.com/user/teams?page=3")
        );
    }

    #[test]
    fn should_return_no_next_link_on_the_last_page() {
        let mut headers = HeaderMap::new();
        assert_eq!(next_link(&headers), None);
        headers.insert(
            reqwest::header::LINK,
            HeaderValue::from_static("<https://api.github.com/user/teams?page=1>; rel=\"prev\""),
        );
        assert_eq!(next_link(&headers), None);
    }

    #[cfg(debug_assertions)]
    fn headers(pairs: &[(&'static str, &'static str)]) -> HeaderMap {
        let mut map = HeaderMap::new();
        for (name, value) in pairs {
            map.insert(*name, HeaderValue::from_static(value));
        }
        map
    }

    #[cfg(debug_assertions)]
    #[test]
    fn should_log_a_200_with_rate_limit_headers() {
        let h = headers(&[
            ("x-ratelimit-remaining", "4987"),
            ("x-ratelimit-resource", "core"),
        ]);
        let line = request_log_line(
            "GET",
            "/notifications",
            None,
            RequestOutcome::Response {
                status: 200,
                headers: &h,
            },
        );
        assert_eq!(
            line,
            "gitthreads: request GET /notifications -> 200 remaining=4987 resource=core"
        );
    }

    #[cfg(debug_assertions)]
    #[test]
    fn should_log_a_graphql_operation_name() {
        let h = headers(&[
            ("x-ratelimit-remaining", "4990"),
            ("x-ratelimit-resource", "graphql"),
        ]);
        let line = request_log_line(
            "POST",
            "/graphql",
            Some("IssueConversation"),
            RequestOutcome::Response {
                status: 200,
                headers: &h,
            },
        );
        assert_eq!(
            line,
            "gitthreads: request POST /graphql (IssueConversation) -> 200 remaining=4990 resource=graphql"
        );
    }

    #[cfg(debug_assertions)]
    #[test]
    fn should_drop_the_query_string_from_the_path() {
        let h = HeaderMap::new();
        let line = request_log_line(
            "GET",
            "/notifications?all=true&per_page=50",
            None,
            RequestOutcome::Response {
                status: 200,
                headers: &h,
            },
        );
        assert!(line.contains(" /notifications -> 200"));
        assert!(!line.contains('?'));
    }

    #[tokio::test]
    async fn should_not_send_a_request_while_a_rate_limit_is_in_force() {
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::any())
            .respond_with(wiremock::ResponseTemplate::new(429).insert_header("retry-after", "600"))
            .expect(1)
            .mount(&server)
            .await;
        let client = mock_client(&server.uri());
        let token = SecretString::from("ghp_mock");

        let first = client
            .rest_get("Test", &ApiPath::fixed("/user"), &token, None)
            .await
            .unwrap_err();
        let RequestError::RateLimited { resume_at } = first else {
            panic!("expected a rate limit, got {first:?}");
        };
        let second = client
            .rest_get("Test", &ApiPath::fixed("/user"), &token, None)
            .await
            .unwrap_err();
        assert_eq!(second, RequestError::RateLimited { resume_at });
        let graphql = client
            .graphql::<serde_json::Value>("Op", "query Op { viewer { login } }", json!({}), &token)
            .await
            .unwrap_err();
        assert_eq!(graphql, RequestError::RateLimited { resume_at });
    }

    #[tokio::test]
    async fn should_not_block_rest_for_a_graphql_primary_limit() {
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::path("/graphql"))
            .respond_with(wiremock::ResponseTemplate::new(200).set_body_json(json!({
                "data": null,
                "errors": [{"type": "RATE_LIMITED", "message": "API rate limit exceeded"}]
            })))
            .expect(1)
            .mount(&server)
            .await;
        wiremock::Mock::given(wiremock::matchers::path("/user"))
            .respond_with(wiremock::ResponseTemplate::new(200).set_body_json(json!({})))
            .expect(1)
            .mount(&server)
            .await;
        let client = mock_client(&server.uri());
        let token = SecretString::from("ghp_mock");

        let graphql = || {
            client.graphql::<serde_json::Value>(
                "Op",
                "query Op { viewer { login } }",
                json!({}),
                &token,
            )
        };
        assert!(matches!(
            graphql().await,
            Err(RequestError::RateLimited { .. })
        ));
        assert!(matches!(
            graphql().await,
            Err(RequestError::RateLimited { .. })
        ));
        client
            .rest_get("Test", &ApiPath::fixed("/user"), &token, None)
            .await
            .unwrap();
    }
}
