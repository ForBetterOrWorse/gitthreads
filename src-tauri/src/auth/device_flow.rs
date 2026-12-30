//! GitHub's OAuth device flow: request a code, wait for the user to approve it in a browser, and
//! trade it for a token. Requests go to `Config::oauth_url` and never carry `Authorization`.
//! Response bodies are parsed and dropped: they are never logged and never put in an error.

use std::sync::Arc;
use std::time::Duration;

use jiff::{SignedDuration, Timestamp};
use reqwest::header::{ACCEPT, CONTENT_TYPE};
use reqwest::redirect::Policy;
use reqwest::{Client, Response};
use secrecy::SecretString;
use serde::Deserialize;
use tokio::sync::watch;

use super::credentials::Credential;
use super::token::check_scopes;
use crate::config::Config;
use crate::dto::{DeviceCode, DeviceSignInFailure};
use crate::sync::poller::Sleeper;
use crate::timestamp::rfc3339_secs;

const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
const USER_AGENT: &str = "GitThreads";
const DEVICE_CODE_PATH: &str = "/login/device/code";
pub(super) const ACCESS_TOKEN_PATH: &str = "/login/oauth/access_token";
/// Space-separated in the request. The token response lists the granted scopes comma-separated.
const SCOPE_PARAM: &str = "notifications read:org repo";
const PROJECT_SCOPE_PARAM: &str = "notifications read:org read:project repo";
const GRANT_TYPE: &str = "urn:ietf:params:oauth:grant-type:device_code";
const DEFAULT_EXPIRES_IN_SECS: i64 = 900;
const DEFAULT_INTERVAL_SECS: u64 = 5;
const MIN_INTERVAL: Duration = Duration::from_secs(1);
const SLOW_DOWN_STEP: Duration = Duration::from_secs(5);
/// A dropped connection or a `5xx` while waiting (a laptop waking from sleep, say) is retried.
const MAX_CONSECUTIVE_TRANSIENT_ERRORS: u32 = 3;

pub type Clock = dyn Fn() -> Timestamp + Send + Sync;

/// Why a device sign-in ended without a session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Failure {
    Denied,
    Expired,
    Disabled,
    /// A request could not reach GitHub.
    Offline,
    /// GitHub answered a request with a `5xx`.
    ServerError,
    /// GitHub granted scopes other than the ones requested.
    ScopeMismatch,
    Other,
}

impl Failure {
    pub fn into_dto(self) -> DeviceSignInFailure {
        match self {
            Self::Denied => DeviceSignInFailure::Denied,
            Self::Expired => DeviceSignInFailure::Expired,
            Self::Disabled => DeviceSignInFailure::Disabled,
            Self::Offline => DeviceSignInFailure::Offline,
            Self::ServerError => DeviceSignInFailure::ServerError,
            Self::ScopeMismatch => DeviceSignInFailure::ScopeMismatch,
            Self::Other => DeviceSignInFailure::Other,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Stop {
    Cancelled,
    Failed(Failure),
}

impl From<Failure> for Stop {
    fn from(failure: Failure) -> Self {
        Self::Failed(failure)
    }
}

/// A latching cancel signal. Clones share it.
#[derive(Debug, Clone)]
pub struct Cancel {
    flag: Arc<watch::Sender<bool>>,
}

impl Default for Cancel {
    fn default() -> Self {
        Self {
            flag: Arc::new(watch::channel(false).0),
        }
    }
}

impl Cancel {
    pub fn cancel(&self) {
        self.flag.send_replace(true);
    }

    pub fn is_cancelled(&self) -> bool {
        *self.flag.borrow()
    }

    async fn cancelled(&self) {
        let mut receiver = self.flag.subscribe();
        let _ = receiver.wait_for(|cancelled| *cancelled).await;
    }
}

/// The code to show the user plus the secret `device_code` that stays in Rust.
pub struct DeviceGrant {
    device_code: String,
    pub user_code: String,
    pub verification_uri: String,
    pub expires_at: Timestamp,
    pub interval: Duration,
}

impl std::fmt::Debug for DeviceGrant {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("DeviceGrant")
    }
}

impl DeviceGrant {
    pub fn to_dto(&self) -> DeviceCode {
        DeviceCode {
            user_code: self.user_code.clone(),
            verification_uri: self.verification_uri.clone(),
        }
    }
}

/// What a successful token response holds, before the scope check.
pub struct OAuthToken {
    access_token: SecretString,
    /// `None` when the response has no `scope` field, which is a malformed response, not a grant.
    scopes: Option<Vec<String>>,
    refresh_token: Option<SecretString>,
    expires_in: Option<i64>,
    refresh_token_expires_in: Option<i64>,
}

impl std::fmt::Debug for OAuthToken {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("OAuthToken")
    }
}

impl OAuthToken {
    /// Whether the grant holds the required scopes and nothing more, by the same rule as a token.
    fn check_grant(&self) -> Result<(), Failure> {
        let scopes = self.scopes.as_deref().ok_or(Failure::Other)?;
        check_scopes(scopes).map_err(|_| Failure::ScopeMismatch)
    }

    fn has_scope(&self, scope: &str) -> bool {
        self.scopes
            .as_ref()
            .is_some_and(|scopes| scopes.iter().any(|granted| granted == scope))
    }

    /// Turns relative lifetimes into absolute RFC 3339 expiries at receipt. Without a refresh
    /// token there is nothing to refresh, so the refresh fields and both expiries are `None`.
    pub fn into_credential(self, now: Timestamp) -> Credential {
        let expiry = |seconds: Option<i64>| {
            seconds.map(|seconds| rfc3339_secs(now + SignedDuration::from_secs(seconds)))
        };
        match self.refresh_token {
            Some(refresh_token) => Credential::OAuth {
                access_expires_at: expiry(self.expires_in),
                refresh_expires_at: expiry(self.refresh_token_expires_in),
                refresh_token: Some(refresh_token),
                access_token: self.access_token,
            },
            None => Credential::OAuth {
                access_token: self.access_token,
                access_expires_at: None,
                refresh_token: None,
                refresh_expires_at: None,
            },
        }
    }
}

/// The token response's `scope`: comma-separated on GitHub, tolerating spaces.
pub fn parse_scopes(raw: &str) -> Vec<String> {
    raw.split(|c: char| c == ',' || c.is_whitespace())
        .filter(|scope| !scope.is_empty())
        .map(str::to_owned)
        .collect()
}

/// No redirects, no default headers, and https only outside mock mode.
pub fn build_http_client(config: &Config) -> Result<Client, Failure> {
    Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .https_only(!config.mock_mode)
        .redirect(Policy::none())
        .user_agent(USER_AGENT)
        .build()
        .map_err(|_| Failure::Other)
}

#[derive(Debug, Deserialize)]
struct DeviceCodeBody {
    device_code: Option<String>,
    user_code: Option<String>,
    verification_uri: Option<String>,
    expires_in: Option<i64>,
    interval: Option<u64>,
    error: Option<String>,
}

/// A `/login/oauth/access_token` response: a token, or an `error` field. Shared with refresh.
#[derive(Debug, Deserialize)]
pub(super) struct TokenBody {
    #[serde(default, deserialize_with = "non_empty_secret")]
    access_token: Option<SecretString>,
    scope: Option<String>,
    #[serde(default, deserialize_with = "non_empty_secret")]
    refresh_token: Option<SecretString>,
    expires_in: Option<i64>,
    refresh_token_expires_in: Option<i64>,
    pub(super) error: Option<String>,
    interval: Option<u64>,
}

/// A token field read straight into a `SecretString`. An empty string counts as absent.
fn non_empty_secret<'de, D>(deserializer: D) -> Result<Option<SecretString>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = Option::<String>::deserialize(deserializer)?;
    Ok(value
        .filter(|token| !token.is_empty())
        .map(SecretString::from))
}

impl TokenBody {
    /// The token in a success body, or `None` when it has no access token.
    pub(super) fn into_token(self) -> Option<OAuthToken> {
        let access_token = self.access_token?;
        Some(OAuthToken {
            access_token,
            scopes: self.scope.as_deref().map(parse_scopes),
            refresh_token: self.refresh_token,
            expires_in: self.expires_in,
            refresh_token_expires_in: self.refresh_token_expires_in,
        })
    }
}

/// What one request produced: a parsed body, or a reason to retry or give up. `Transient` holds
/// the failure to report when the retries run out.
enum Reply<T> {
    Body(T),
    Transient(Failure),
    Unreadable,
}

pub struct DeviceFlow<'a> {
    pub http: &'a Client,
    pub config: &'a Config,
    pub sleeper: &'a dyn Sleeper,
    pub cancel: &'a Cancel,
    pub clock: &'a Clock,
}

impl DeviceFlow<'_> {
    fn endpoint(&self, path: &str) -> String {
        format!("{}{path}", self.config.oauth_url.trim_end_matches('/'))
    }

    async fn post<T: for<'de> Deserialize<'de>>(
        &self,
        path: &str,
        fields: &[(&str, &str)],
    ) -> Reply<T> {
        let body = url::form_urlencoded::Serializer::new(String::new())
            .extend_pairs(fields)
            .finish();
        let request = self
            .http
            .post(self.endpoint(path))
            .header(ACCEPT, "application/json")
            .header(CONTENT_TYPE, "application/x-www-form-urlencoded")
            .body(body);
        match request.send().await {
            Ok(response) => read_body(response).await,
            Err(_) => Reply::Transient(Failure::Offline),
        }
    }

    /// `POST /login/device/code`.
    pub async fn request_device_code(&self) -> Result<DeviceGrant, Failure> {
        self.request_device_code_with_scope(SCOPE_PARAM).await
    }

    /// `POST /login/device/code` with the optional project scope.
    pub async fn request_project_device_code(&self) -> Result<DeviceGrant, Failure> {
        self.request_device_code_with_scope(PROJECT_SCOPE_PARAM)
            .await
    }

    async fn request_device_code_with_scope(
        &self,
        scope: &'static str,
    ) -> Result<DeviceGrant, Failure> {
        let fields = [
            ("client_id", self.config.oauth_client_id.as_str()),
            ("scope", scope),
        ];
        let body: DeviceCodeBody = match self.post(DEVICE_CODE_PATH, &fields).await {
            Reply::Body(body) => body,
            Reply::Transient(failure) => return Err(failure),
            Reply::Unreadable => return Err(Failure::Other),
        };
        if let Some(error) = body.error {
            return Err(match error.as_str() {
                "device_flow_disabled" => Failure::Disabled,
                _ => Failure::Other,
            });
        }
        let (Some(device_code), Some(user_code), Some(verification_uri)) =
            (body.device_code, body.user_code, body.verification_uri)
        else {
            return Err(Failure::Other);
        };
        let expires_in = body.expires_in.unwrap_or(DEFAULT_EXPIRES_IN_SECS);
        Ok(DeviceGrant {
            device_code,
            user_code,
            verification_uri,
            expires_at: (self.clock)() + SignedDuration::from_secs(expires_in),
            interval: Duration::from_secs(body.interval.unwrap_or(DEFAULT_INTERVAL_SECS))
                .max(MIN_INTERVAL),
        })
    }

    async fn wait(&self, duration: Duration) -> Result<(), Stop> {
        tokio::select! {
            () = self.sleeper.sleep(duration) => Ok(()),
            () = self.cancel.cancelled() => Err(Stop::Cancelled),
        }
    }

    /// Polls `POST /login/oauth/access_token`, never faster than the interval, until the user
    /// approves, denies, or the code expires.
    pub async fn poll_for_token(&self, grant: &DeviceGrant) -> Result<OAuthToken, Stop> {
        let mut interval = grant.interval;
        let mut transient_errors = 0;
        loop {
            self.wait(interval).await?;
            if (self.clock)() >= grant.expires_at {
                return Err(Failure::Expired.into());
            }
            let fields = [
                ("client_id", self.config.oauth_client_id.as_str()),
                ("device_code", grant.device_code.as_str()),
                ("grant_type", GRANT_TYPE),
            ];
            let reply = tokio::select! {
                reply = self.post::<TokenBody>(ACCESS_TOKEN_PATH, &fields) => reply,
                () = self.cancel.cancelled() => return Err(Stop::Cancelled),
            };
            let body = match reply {
                Reply::Body(body) => body,
                Reply::Transient(failure) => {
                    transient_errors += 1;
                    if transient_errors > MAX_CONSECUTIVE_TRANSIENT_ERRORS {
                        return Err(failure.into());
                    }
                    continue;
                }
                Reply::Unreadable => return Err(Failure::Other.into()),
            };
            transient_errors = 0;
            if let Some(error) = body.error.as_deref() {
                match error {
                    "authorization_pending" => {}
                    "slow_down" => {
                        let next = body
                            .interval
                            .map_or(interval + SLOW_DOWN_STEP, Duration::from_secs);
                        interval = next.max(interval);
                    }
                    "expired_token" | "token_expired" => return Err(Failure::Expired.into()),
                    "access_denied" => return Err(Failure::Denied.into()),
                    "device_flow_disabled" => return Err(Failure::Disabled.into()),
                    _ => return Err(Failure::Other.into()),
                }
                continue;
            }
            return body.into_token().ok_or(Failure::Other.into());
        }
    }

    /// Polls, refuses a grant whose scopes differ from the requested ones, and builds the
    /// credential to store. A user who authorized the app before gets the scopes of that earlier
    /// authorization, and the `client_id` is public, so another tool can widen them. Revoking the
    /// app on GitHub clears them. The check keeps a token that cannot read notifications, or that
    /// can do more than the app uses, out of storage.
    pub async fn await_credential(&self, grant: &DeviceGrant) -> Result<Credential, Stop> {
        let token = self.poll_for_token(grant).await?;
        token.check_grant()?;
        Ok(token.into_credential((self.clock)()))
    }

    /// Like `await_credential`, but refuses a successful response without the requested optional
    /// scope before storing the credential.
    pub async fn await_project_credential(&self, grant: &DeviceGrant) -> Result<Credential, Stop> {
        let token = self.poll_for_token(grant).await?;
        token.check_grant()?;
        if !token.has_scope("read:project") {
            return Err(Failure::ScopeMismatch.into());
        }
        Ok(token.into_credential((self.clock)()))
    }
}

/// GitHub answers device-flow errors with `200` and an `error` field, so the body is read for any
/// status below `500`.
async fn read_body<T: for<'de> Deserialize<'de>>(response: Response) -> Reply<T> {
    if response.status().is_server_error() {
        return Reply::Transient(Failure::ServerError);
    }
    match response.bytes().await {
        Ok(bytes) => serde_json::from_slice(&bytes).map_or(Reply::Unreadable, Reply::Body),
        Err(_) => Reply::Transient(Failure::Offline),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;
    use crate::github::test_support::mock_config;
    use crate::sync::poller::SleepFuture;
    use serde_json::json;
    use wiremock::matchers::{body_string_contains, header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    #[derive(Default)]
    struct RecordingSleeper {
        waits: Mutex<Vec<Duration>>,
    }

    impl RecordingSleeper {
        fn waits(&self) -> Vec<u64> {
            self.waits
                .lock()
                .unwrap()
                .iter()
                .map(Duration::as_secs)
                .collect()
        }
    }

    impl Sleeper for RecordingSleeper {
        fn sleep(&self, duration: Duration) -> SleepFuture {
            self.waits.lock().unwrap().push(duration);
            Box::pin(std::future::ready(()))
        }
    }

    struct NeverSleeper;

    impl Sleeper for NeverSleeper {
        fn sleep(&self, _: Duration) -> SleepFuture {
            Box::pin(std::future::pending())
        }
    }

    fn fixed_now() -> Timestamp {
        "2026-11-17T12:00:00Z".parse::<Timestamp>().unwrap()
    }

    struct Harness {
        config: Config,
        http: Client,
        cancel: Cancel,
        clock: Box<Clock>,
    }

    impl Harness {
        fn new(server: &MockServer) -> Self {
            let config = mock_config(&server.uri());
            Self {
                http: build_http_client(&config).unwrap(),
                config,
                cancel: Cancel::default(),
                clock: Box::new(fixed_now),
            }
        }

        fn flow<'a>(&'a self, sleeper: &'a dyn Sleeper) -> DeviceFlow<'a> {
            DeviceFlow {
                http: &self.http,
                config: &self.config,
                sleeper,
                cancel: &self.cancel,
                clock: self.clock.as_ref(),
            }
        }
    }

    fn grant(interval: u64) -> DeviceGrant {
        DeviceGrant {
            device_code: "dc_secret".to_owned(),
            user_code: "WDJB-MJHT".to_owned(),
            verification_uri: "https://github.com/login/device".to_owned(),
            expires_at: fixed_now() + SignedDuration::from_secs(900),
            interval: Duration::from_secs(interval),
        }
    }

    fn reply(body: serde_json::Value) -> ResponseTemplate {
        ResponseTemplate::new(200).set_body_json(body)
    }

    fn token_reply(scope: &str) -> ResponseTemplate {
        reply(json!({
            "access_token": "gho_mock",
            "token_type": "bearer",
            "scope": scope,
            "refresh_token": "ghr_mock",
            "expires_in": 28800,
            "refresh_token_expires_in": 15_897_600,
        }))
    }

    async fn mount_token(server: &MockServer, responses: Vec<ResponseTemplate>) {
        for response in responses {
            Mock::given(method("POST"))
                .and(path(ACCESS_TOKEN_PATH))
                .respond_with(response)
                .up_to_n_times(1)
                .mount(server)
                .await;
        }
    }

    async fn poll_with(
        responses: Vec<ResponseTemplate>,
    ) -> (Result<OAuthToken, Stop>, Vec<u64>, MockServer) {
        let server = MockServer::start().await;
        mount_token(&server, responses).await;
        let harness = Harness::new(&server);
        let sleeper = RecordingSleeper::default();
        let result = harness.flow(&sleeper).poll_for_token(&grant(5)).await;
        (result, sleeper.waits(), server)
    }

    async fn failure_for(error: serde_json::Value) -> Failure {
        match poll_with(vec![reply(error)]).await.0 {
            Err(Stop::Failed(failure)) => failure,
            other => panic!("expected a failure, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn should_request_a_device_code_with_client_id_scope_and_json_accept() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path(DEVICE_CODE_PATH))
            .and(header("accept", "application/json"))
            .and(body_string_contains("client_id=mock-client-id"))
            .and(body_string_contains("scope=notifications+read%3Aorg+repo"))
            .respond_with(reply(json!({
                "device_code": "dc_secret",
                "user_code": "WDJB-MJHT",
                "verification_uri": "https://github.com/login/device",
                "expires_in": 600,
                "interval": 7,
            })))
            .expect(1)
            .mount(&server)
            .await;
        let harness = Harness::new(&server);

        let grant = harness
            .flow(&RecordingSleeper::default())
            .request_device_code()
            .await
            .unwrap();

        assert_eq!(grant.user_code, "WDJB-MJHT");
        assert_eq!(grant.interval, Duration::from_secs(7));
        assert_eq!(
            grant.to_dto(),
            DeviceCode {
                user_code: "WDJB-MJHT".to_owned(),
                verification_uri: "https://github.com/login/device".to_owned(),
            }
        );
        assert_eq!(
            grant.expires_at,
            fixed_now() + SignedDuration::from_secs(600)
        );
    }

    #[tokio::test]
    async fn should_request_a_device_code_with_the_project_scope() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path(DEVICE_CODE_PATH))
            .and(header("accept", "application/json"))
            .and(body_string_contains("client_id=mock-client-id"))
            .and(body_string_contains(
                "scope=notifications+read%3Aorg+read%3Aproject+repo",
            ))
            .respond_with(reply(json!({
                "device_code": "dc_secret",
                "user_code": "WDJB-MJHT",
                "verification_uri": "https://github.com/login/device",
                "expires_in": 600,
                "interval": 7,
            })))
            .expect(1)
            .mount(&server)
            .await;
        let harness = Harness::new(&server);

        let grant = harness
            .flow(&RecordingSleeper::default())
            .request_project_device_code()
            .await
            .unwrap();

        assert_eq!(grant.user_code, "WDJB-MJHT");
    }

    #[tokio::test]
    async fn should_default_the_expiry_and_interval_when_the_response_omits_them() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path(DEVICE_CODE_PATH))
            .respond_with(reply(json!({
                "device_code": "dc",
                "user_code": "AAAA-BBBB",
                "verification_uri": "https://github.com/login/device",
            })))
            .mount(&server)
            .await;
        let harness = Harness::new(&server);

        let grant = harness
            .flow(&RecordingSleeper::default())
            .request_device_code()
            .await
            .unwrap();

        assert_eq!(grant.interval, Duration::from_secs(5));
        assert_eq!(
            grant.expires_at,
            fixed_now() + SignedDuration::from_secs(900)
        );
    }

    #[tokio::test]
    async fn should_map_device_code_errors() {
        for (response, expected) in [
            (
                reply(json!({"error": "device_flow_disabled"})),
                Failure::Disabled,
            ),
            (
                reply(json!({"error": "incorrect_client_credentials"})),
                Failure::Other,
            ),
            (ResponseTemplate::new(503), Failure::ServerError),
            (reply(json!({"unexpected": true})), Failure::Other),
        ] {
            let server = MockServer::start().await;
            Mock::given(method("POST"))
                .and(path(DEVICE_CODE_PATH))
                .respond_with(response)
                .mount(&server)
                .await;
            let harness = Harness::new(&server);

            let result = harness
                .flow(&RecordingSleeper::default())
                .request_device_code()
                .await;

            assert_eq!(result.unwrap_err(), expected);
        }
    }

    #[tokio::test]
    async fn should_report_offline_when_the_device_code_request_cannot_connect() {
        let port = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let mut config = mock_config("http://unused");
        config.oauth_url = format!("http://127.0.0.1:{port}");
        let harness = Harness {
            http: build_http_client(&config).unwrap(),
            config,
            cancel: Cancel::default(),
            clock: Box::new(fixed_now),
        };

        let result = harness
            .flow(&RecordingSleeper::default())
            .request_device_code()
            .await;

        assert_eq!(result.unwrap_err(), Failure::Offline);
    }

    #[tokio::test]
    async fn should_keep_polling_on_authorization_pending_and_wait_the_interval_each_time() {
        let (result, waits, server) = poll_with(vec![
            reply(json!({"error": "authorization_pending"})),
            reply(json!({"error": "authorization_pending"})),
            token_reply("notifications,read:org,repo"),
        ])
        .await;

        assert!(result.is_ok());
        assert_eq!(waits, [5, 5, 5]);
        assert_eq!(server.received_requests().await.unwrap().len(), 3);
    }

    #[tokio::test]
    async fn should_poll_with_the_device_code_and_grant_type_and_never_send_authorization() {
        let (_, _, server) = poll_with(vec![token_reply("repo,read:org")]).await;

        let requests = server.received_requests().await.unwrap();
        let body = String::from_utf8(requests[0].body.clone()).unwrap();

        assert!(body.contains("client_id=mock-client-id"));
        assert!(body.contains("device_code=dc_secret"));
        assert!(body.contains("grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code"));
        assert!(requests[0].headers.get("authorization").is_none());
        assert_eq!(
            requests[0].headers.get("accept").unwrap().to_str().unwrap(),
            "application/json"
        );
    }

    #[tokio::test]
    async fn should_adjust_the_poll_interval_on_slow_down() {
        let cases = [
            (
                "uses the interval from the response",
                vec![
                    reply(json!({"error": "slow_down", "interval": 10})),
                    reply(json!({"error": "authorization_pending"})),
                    token_reply("notifications,read:org,repo"),
                ],
                vec![5, 10, 10],
            ),
            (
                "adds five seconds when no interval is sent and keeps it after",
                vec![
                    reply(json!({"error": "slow_down"})),
                    reply(json!({"error": "slow_down"})),
                    token_reply("notifications,read:org,repo"),
                ],
                vec![5, 10, 15],
            ),
            (
                "does not lower the interval for a smaller one",
                vec![
                    reply(json!({"error": "slow_down", "interval": 2})),
                    token_reply("notifications,read:org,repo"),
                ],
                vec![5, 5],
            ),
        ];
        for (name, responses, expected_waits) in cases {
            let (result, waits, _) = poll_with(responses).await;
            assert!(result.is_ok(), "case {name}");
            assert_eq!(waits, expected_waits, "case {name}");
        }
    }

    #[tokio::test]
    async fn should_map_each_poll_error_to_its_failure() {
        let cases = [
            (
                "expired_token",
                json!({"error": "expired_token"}),
                Failure::Expired,
            ),
            (
                "token_expired",
                json!({"error": "token_expired"}),
                Failure::Expired,
            ),
            (
                "access_denied",
                json!({"error": "access_denied"}),
                Failure::Denied,
            ),
            (
                "device_flow_disabled",
                json!({"error": "device_flow_disabled"}),
                Failure::Disabled,
            ),
            (
                "incorrect_client_credentials",
                json!({"error": "incorrect_client_credentials"}),
                Failure::Other,
            ),
            (
                "incorrect_device_code",
                json!({"error": "incorrect_device_code"}),
                Failure::Other,
            ),
            (
                "unsupported_grant_type",
                json!({"error": "unsupported_grant_type"}),
                Failure::Other,
            ),
            (
                "something_new",
                json!({"error": "something_new"}),
                Failure::Other,
            ),
            (
                "a success body with no access token",
                json!({"token_type": "bearer"}),
                Failure::Other,
            ),
        ];
        for (name, body, expected) in cases {
            assert_eq!(failure_for(body).await, expected, "case {name}");
        }
    }

    #[tokio::test]
    async fn should_fail_with_other_when_the_body_is_not_json() {
        let (result, _, _) =
            poll_with(vec![ResponseTemplate::new(200).set_body_string("<html>")]).await;
        assert_eq!(result.unwrap_err(), Stop::Failed(Failure::Other));
    }

    #[tokio::test]
    async fn should_retry_a_server_error_and_then_succeed() {
        let (result, waits, _) = poll_with(vec![
            ResponseTemplate::new(502),
            token_reply("notifications,read:org,repo"),
        ])
        .await;

        assert!(result.is_ok());
        assert_eq!(waits, [5, 5]);
    }

    #[tokio::test]
    async fn should_give_up_with_server_error_after_repeated_server_errors() {
        let (result, waits, _) = poll_with(vec![
            ResponseTemplate::new(500),
            ResponseTemplate::new(500),
            ResponseTemplate::new(500),
            ResponseTemplate::new(500),
        ])
        .await;

        assert_eq!(result.unwrap_err(), Stop::Failed(Failure::ServerError));
        assert_eq!(waits.len(), 4);
    }

    #[tokio::test]
    async fn should_expire_without_polling_once_the_code_has_expired() {
        let server = MockServer::start().await;
        let harness = Harness::new(&server);
        let mut expired = grant(5);
        expired.expires_at = fixed_now();

        let result = harness
            .flow(&RecordingSleeper::default())
            .poll_for_token(&expired)
            .await;

        assert_eq!(result.unwrap_err(), Stop::Failed(Failure::Expired));
        assert!(server.received_requests().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn should_stop_polling_when_cancelled_during_the_wait() {
        let server = MockServer::start().await;
        let harness = Harness::new(&server);
        let grant = grant(5);
        let flow = harness.flow(&NeverSleeper);

        let (result, ()) = tokio::join!(flow.poll_for_token(&grant), async {
            tokio::task::yield_now().await;
            harness.cancel.cancel();
        });

        assert_eq!(result.unwrap_err(), Stop::Cancelled);
        assert!(server.received_requests().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn should_stop_polling_when_cancelled_during_a_request() {
        let server = MockServer::start().await;
        mount_token(
            &server,
            vec![
                reply(json!({"error": "authorization_pending"})).set_delay(Duration::from_secs(30)),
            ],
        )
        .await;
        let harness = Harness::new(&server);
        let grant = grant(5);
        let sleeper = RecordingSleeper::default();
        let flow = harness.flow(&sleeper);

        let (result, ()) = tokio::join!(flow.poll_for_token(&grant), async {
            tokio::time::sleep(Duration::from_millis(100)).await;
            harness.cancel.cancel();
        });

        assert_eq!(result.unwrap_err(), Stop::Cancelled);
        assert_eq!(sleeper.waits(), [5]);
    }

    #[tokio::test]
    async fn should_not_poll_at_all_when_already_cancelled() {
        let server = MockServer::start().await;
        let harness = Harness::new(&server);
        harness.cancel.cancel();

        let result = harness.flow(&NeverSleeper).poll_for_token(&grant(5)).await;

        assert_eq!(result.unwrap_err(), Stop::Cancelled);
        assert!(server.received_requests().await.unwrap().is_empty());
    }

    #[test]
    fn should_parse_comma_separated_scopes_and_tolerate_spaces() {
        assert_eq!(
            parse_scopes("notifications,read:org,repo"),
            ["notifications", "read:org", "repo"]
        );
        assert_eq!(
            parse_scopes("notifications, read:org repo,"),
            ["notifications", "read:org", "repo"]
        );
        assert!(parse_scopes("").is_empty());
    }

    #[tokio::test]
    async fn should_refuse_a_grant_missing_a_scope_or_holding_an_extra_one_as_a_scope_mismatch() {
        for scope in ["notifications", "notifications,read:org,repo,admin:org"] {
            let server = MockServer::start().await;
            mount_token(&server, vec![token_reply(scope)]).await;
            let harness = Harness::new(&server);

            let result = harness
                .flow(&RecordingSleeper::default())
                .await_credential(&grant(5))
                .await;

            assert_eq!(
                result.unwrap_err(),
                Stop::Failed(Failure::ScopeMismatch),
                "{scope}"
            );
        }
    }

    #[tokio::test]
    async fn should_accept_only_a_project_device_grant_with_the_project_scope() {
        for (scope, accepted) in [
            ("notifications,read:org,read:project,repo", true),
            ("notifications,read:org,repo", false),
        ] {
            let server = MockServer::start().await;
            mount_token(&server, vec![token_reply(scope)]).await;
            let harness = Harness::new(&server);

            let result = harness
                .flow(&RecordingSleeper::default())
                .await_project_credential(&grant(5))
                .await;

            if accepted {
                let credential = result.unwrap();
                assert_eq!(credential.exposed_access_token(), "gho_mock");
            } else {
                assert_eq!(
                    result.unwrap_err(),
                    Stop::Failed(Failure::ScopeMismatch),
                    "{scope}"
                );
            }
        }
    }

    #[tokio::test]
    async fn should_refuse_a_token_response_with_no_scope_field() {
        let server = MockServer::start().await;
        mount_token(
            &server,
            vec![reply(
                json!({"access_token": "gho_mock", "token_type": "bearer"}),
            )],
        )
        .await;
        let harness = Harness::new(&server);

        let result = harness
            .flow(&RecordingSleeper::default())
            .await_credential(&grant(5))
            .await;

        assert_eq!(result.unwrap_err(), Stop::Failed(Failure::Other));
    }

    #[tokio::test]
    async fn should_store_an_oauth_credential_with_absolute_expiries() {
        let server = MockServer::start().await;
        mount_token(&server, vec![token_reply("notifications,read:org,repo")]).await;
        let harness = Harness::new(&server);

        let credential = harness
            .flow(&RecordingSleeper::default())
            .await_credential(&grant(5))
            .await
            .unwrap();

        assert_eq!(credential.exposed_access_token(), "gho_mock");
        assert_eq!(credential.exposed_refresh_token(), Some("ghr_mock"));
        let Credential::OAuth {
            access_expires_at,
            refresh_expires_at,
            ..
        } = credential
        else {
            panic!("expected an OAuth credential");
        };
        assert_eq!(access_expires_at.as_deref(), Some("2026-11-17T20:00:00Z"));
        assert_eq!(refresh_expires_at.as_deref(), Some("2027-05-20T12:00:00Z"));
    }

    #[tokio::test]
    async fn should_store_no_refresh_data_and_no_expiries_without_a_refresh_token() {
        let server = MockServer::start().await;
        mount_token(
            &server,
            vec![reply(json!({
                "access_token": "gho_mock",
                "scope": "notifications,read:org,repo",
                "expires_in": 28800,
            }))],
        )
        .await;
        let harness = Harness::new(&server);

        let credential = harness
            .flow(&RecordingSleeper::default())
            .await_credential(&grant(5))
            .await
            .unwrap();

        assert_eq!(credential.exposed_access_token(), "gho_mock");
        assert_eq!(credential.exposed_refresh_token(), None);
        let Credential::OAuth {
            access_expires_at,
            refresh_expires_at,
            ..
        } = credential
        else {
            panic!("expected an OAuth credential");
        };
        assert_eq!((access_expires_at, refresh_expires_at), (None, None));
    }

    #[test]
    fn should_keep_the_device_code_and_tokens_out_of_debug_output() {
        let grant = grant(5);
        let token = OAuthToken {
            access_token: "gho_secret".into(),
            scopes: None,
            refresh_token: None,
            expires_in: None,
            refresh_token_expires_in: None,
        };
        let printed = format!("{grant:?} {token:?} {:?}", Stop::Cancelled);
        assert!(!printed.contains("dc_secret"));
        assert!(!printed.contains("gho_secret"));
        assert!(!format!("{:?}", grant.to_dto()).contains("dc_secret"));
    }
}
