//! Keeps an OAuth access token fresh. Every unit of work asks `fresh_access_token` for the token to
//! send, and calls `refresh_after_unauthorized` once when GitHub answers `401`. A `401` that no
//! refresh can fix sets the session to `tokenInvalid`, which shows the sign-in screen.
//!
//! GitHub rotates both tokens on every refresh and the old pair stops working at once, so two
//! refreshes in flight would sign the user out. One app-wide async mutex (`Auth::refresh_lock`)
//! guards every refresh; the credential is read again after taking it, and only a caller that
//! still sees the old token sends the request.
//!
//! Lock order: the session lock, then the refresh lock (`commit_sign_in` and `sign_out` take both
//! in that order). `Auth` therefore never touches the session while it holds the refresh lock: the
//! sign-in check runs before the lock, and marking the session `tokenInvalid` runs after it.
//!
//! The credential is read under the session's account id, which is read once per call before the
//! refresh lock, so a token is never used for another account.

use std::sync::Arc;

use jiff::{SignedDuration, Timestamp};
use reqwest::Client;
use reqwest::header::{ACCEPT, CONTENT_TYPE};
use secrecy::{ExposeSecret, SecretString};
use tauri::async_runtime::RwLock;
use tokio::sync::{Mutex, MutexGuard};

use super::credentials::{Credential, CredentialError, CredentialStore};
use super::device_flow::{ACCESS_TOKEN_PATH, Clock, TokenBody, build_http_client};
use super::token::has_real_token_shape;
use crate::config::Config;
use crate::diagnostics::event::ExpiryReason;
use crate::diagnostics::{self, DiagEvent};
use crate::dto::{AuthMethod, Session, SessionStatus};

/// An access token with less than this left is refreshed before use.
pub const REFRESH_WINDOW_SECS: i64 = 5 * 60;
const REFRESH_GRANT_TYPE: &str = "refresh_token";

/// Tells the UI the session changed: a Tauri event in the app, a recorder in tests.
pub type SessionNotifier = dyn Fn(&Session) + Send + Sync;

/// Messages are fixed strings: no token and no response body ever reaches them.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum AuthError {
    #[error("not signed in")]
    SignedOut,
    /// GitHub refused the refresh. The session is now `tokenInvalid`.
    #[error("GitHub no longer accepts this sign-in")]
    Rejected,
    /// A transport error or a `5xx` while refreshing. The session is kept.
    #[error("could not reach GitHub to renew the sign-in")]
    Network,
    #[error(transparent)]
    Storage(#[from] CredentialError),
}

/// What sends the token: the credential store, the OAuth client, and the single-flight lock.
/// One instance lives in `AppState` and every unit of work shares it.
pub struct Auth {
    credentials: Arc<dyn CredentialStore>,
    http: Client,
    oauth_url: String,
    client_id: String,
    mock_mode: bool,
    refresh_lock: Mutex<()>,
    session: Arc<RwLock<Session>>,
    notify: Arc<SessionNotifier>,
    clock: Arc<Clock>,
}

impl Auth {
    /// The OAuth client sends no default headers, so `Authorization` never reaches `oauth_url`.
    pub fn new(
        config: &Config,
        credentials: Arc<dyn CredentialStore>,
        session: Arc<RwLock<Session>>,
        notify: Arc<SessionNotifier>,
    ) -> Result<Self, AuthError> {
        let http = build_http_client(config).map_err(|_| AuthError::Network)?;
        Ok(Self {
            credentials,
            http,
            oauth_url: config.oauth_url.trim_end_matches('/').to_owned(),
            client_id: config.oauth_client_id.clone(),
            mock_mode: config.mock_mode,
            refresh_lock: Mutex::new(()),
            session,
            notify,
            clock: Arc::new(Timestamp::now),
        })
    }

    #[must_use]
    pub fn with_clock(mut self, clock: Arc<Clock>) -> Self {
        self.clock = clock;
        self
    }

    /// Held while sign-in or sign-out replaces the credential, so a refresh in flight cannot write
    /// the old account's rotated pair over it. Take the session lock first.
    pub async fn lock_credential(&self) -> MutexGuard<'_, ()> {
        self.refresh_lock.lock().await
    }

    fn now(&self) -> Timestamp {
        (self.clock)()
    }

    fn stored(&self, account_id: i64) -> Result<Credential, AuthError> {
        self.credentials
            .get(account_id)?
            .ok_or(AuthError::SignedOut)
    }

    /// The sign-in method stored for `account_id`, or `None` when signed out or the store cannot be
    /// read.
    pub fn auth_method(&self, account_id: i64) -> Option<AuthMethod> {
        self.stored(account_id)
            .ok()
            .map(|credential| credential.auth_method())
    }

    /// The account the session holds, signed in or with an expired sign-in. Never call this while
    /// holding `refresh_lock`.
    async fn session_account_id(&self) -> Result<i64, AuthError> {
        self.session
            .read()
            .await
            .account
            .as_ref()
            .map(|account| account.id)
            .ok_or(AuthError::SignedOut)
    }

    /// A refresh after the session went `tokenInvalid` would only spend another request on a
    /// refresh token GitHub already refused.
    async fn session_accepts_refresh(&self) -> bool {
        self.session.read().await.status == SessionStatus::SignedIn
    }
}

/// Why a refresh was asked for.
enum Need<'a> {
    /// The access token is inside the refresh window.
    Expiring,
    /// GitHub answered `401` to this access token.
    Rejected(&'a SecretString),
}

/// What one refresh request produced.
enum Outcome {
    Token(Credential),
    Rejected {
        reason: ExpiryReason,
        status: Option<u16>,
    },
    Network,
}

fn parse_time(value: Option<&str>) -> Option<Timestamp> {
    value?.parse().ok()
}

/// An `OAuth` credential with a refresh token and less than `REFRESH_WINDOW_SECS` left. An unknown
/// or unreadable expiry waits for a `401` instead.
fn is_expiring(credential: &Credential, now: Timestamp) -> bool {
    match credential {
        Credential::OAuth {
            access_expires_at,
            refresh_token: Some(_),
            ..
        } => parse_time(access_expires_at.as_deref()).is_some_and(|expires_at| {
            expires_at - now < SignedDuration::from_secs(REFRESH_WINDOW_SECS)
        }),
        _ => false,
    }
}

fn refresh_token_of(credential: &Credential) -> Option<&SecretString> {
    match credential {
        Credential::OAuth {
            refresh_token: Some(token),
            ..
        } => Some(token),
        _ => None,
    }
}

/// The access token to send. `Pat`, and `OAuth` with time left or without a refresh token, return
/// the stored token. An `OAuth` token inside the refresh window is refreshed and saved first.
pub async fn fresh_access_token(auth: &Auth) -> Result<SecretString, AuthError> {
    let (account_id, credential) = stored_or_invalidate(auth).await?;
    if !is_expiring(&credential, auth.now()) {
        return Ok(credential.access_token().clone());
    }
    match refresh(auth, account_id, &Need::Expiring).await? {
        Some(token) => Ok(token),
        None => Ok(auth.stored(account_id)?.access_token().clone()),
    }
}

/// Called once after GitHub answers `401` to `rejected`. Returns the token to retry with: the one
/// that replaced `rejected` while the request ran (a new sign-in or another caller's refresh), or a
/// refreshed one. Returns `None` when there is nothing to refresh (`Pat`, or `OAuth` without a
/// refresh token). In that case the session is already `tokenInvalid`, so the sign-in screen shows,
/// and the caller keeps its usual `401` handling. Callers retry at most once per unit of work.
pub async fn refresh_after_unauthorized(
    auth: &Auth,
    rejected: &SecretString,
) -> Result<Option<SecretString>, AuthError> {
    let (account_id, credential) = stored_or_invalidate(auth).await?;
    if let Some(replacement) = replacement_for(&credential, rejected) {
        return Ok(Some(replacement));
    }
    if refresh_token_of(&credential).is_none() {
        invalidate_rejected_token(auth, rejected).await;
        return Ok(None);
    }
    refresh(auth, account_id, &Need::Rejected(rejected)).await
}

/// The stored access token when it is no longer the rejected one.
fn replacement_for(credential: &Credential, rejected: &SecretString) -> Option<SecretString> {
    let stored = credential.access_token();
    (stored.expose_secret() != rejected.expose_secret()).then(|| stored.clone())
}

/// Called when GitHub answers `401` to `rejected` and no refresh can help: there is nothing to
/// refresh, or the token a refresh just produced was refused too.
pub async fn invalidate_rejected_token(auth: &Auth, rejected: &SecretString) {
    invalidate_session(auth, ExpiryReason::TokenRefused, Some(401), |credential| {
        credential.access_token().expose_secret() == rejected.expose_secret()
    })
    .await;
}

/// The single-flight refresh. Returns the token to use, or `None` when the re-read credential has
/// nothing to refresh.
async fn refresh(
    auth: &Auth,
    account_id: i64,
    need: &Need<'_>,
) -> Result<Option<SecretString>, AuthError> {
    if !auth.session_accepts_refresh().await {
        return Err(AuthError::Rejected);
    }
    let guard = auth.refresh_lock.lock().await;
    // Another caller may have refreshed, signed out, or signed in while this one waited.
    let credential = auth.stored(account_id)?;
    let Some(refresh_token) = refresh_token_of(&credential) else {
        // A sign-in without a refresh token may have replaced the rejected one while this caller waited.
        return Ok(match need {
            Need::Rejected(rejected) => replacement_for(&credential, rejected),
            Need::Expiring => None,
        });
    };
    let still_needed = match need {
        Need::Expiring => is_expiring(&credential, auth.now()),
        Need::Rejected(rejected) => {
            credential.access_token().expose_secret() == rejected.expose_secret()
        }
    };
    if !still_needed {
        return Ok(Some(credential.access_token().clone()));
    }
    let refresh_token = refresh_token.clone();
    let refresh_expired = matches!(
        &credential,
        Credential::OAuth { refresh_expires_at, .. }
            if parse_time(refresh_expires_at.as_deref()).is_some_and(|at| at <= auth.now())
    );
    let outcome = if refresh_expired {
        Outcome::Rejected {
            reason: ExpiryReason::RefreshExpired,
            status: None,
        }
    } else {
        request_refresh(auth, &refresh_token).await
    };
    let (reason, status) = match outcome {
        Outcome::Token(fresh) => {
            // Saved before use: a token that is not stored would be lost with the old pair dead.
            auth.credentials.set(account_id, &fresh)?;
            return Ok(Some(fresh.access_token().clone()));
        }
        Outcome::Network => return Err(AuthError::Network),
        Outcome::Rejected { reason, status } => (reason, status),
    };
    drop(guard);
    invalidate_session(auth, reason, status, |credential| {
        refresh_token_of(credential)
            .is_some_and(|stored| stored.expose_secret() == refresh_token.expose_secret())
    })
    .await;
    Err(AuthError::Rejected)
}

/// `POST {oauth_url}/login/oauth/access_token` with `grant_type=refresh_token`. A device-flow app
/// needs no client secret.
async fn request_refresh(auth: &Auth, refresh_token: &SecretString) -> Outcome {
    let body = url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs([
            ("client_id", auth.client_id.as_str()),
            ("grant_type", REFRESH_GRANT_TYPE),
            ("refresh_token", refresh_token.expose_secret()),
        ])
        .finish();
    let sent = auth
        .http
        .post(format!("{}{ACCESS_TOKEN_PATH}", auth.oauth_url))
        .header(ACCEPT, "application/json")
        .header(CONTENT_TYPE, "application/x-www-form-urlencoded")
        .body(body)
        .send()
        .await;
    let Ok(response) = sent else {
        return Outcome::Network;
    };
    let status = response.status();
    if status.is_server_error() || status.as_u16() == 429 {
        return Outcome::Network;
    }
    let refused = Outcome::Rejected {
        reason: ExpiryReason::RefreshRefused,
        status: Some(status.as_u16()),
    };
    if status.is_client_error() {
        return refused;
    }
    let Ok(bytes) = response.bytes().await else {
        return Outcome::Network;
    };
    // A `200` that is not a token response is noise from something in between, not a refusal.
    let Ok(parsed) = serde_json::from_slice::<TokenBody>(&bytes) else {
        return Outcome::Network;
    };
    // GitHub answers `bad_refresh_token` and other refusals with `200` and an `error` field.
    if parsed.error.is_some() {
        return refused;
    }
    let Some(token) = parsed.into_token() else {
        return Outcome::Network;
    };
    let fresh = token.into_credential(auth.now());
    if auth.mock_mode && has_mock_unsafe_token(&fresh) {
        return refused;
    }
    Outcome::Token(fresh)
}

/// Mock mode never stores a real-shaped token, whatever the server sends.
fn has_mock_unsafe_token(credential: &Credential) -> bool {
    has_real_token_shape(credential.access_token().expose_secret())
        || refresh_token_of(credential)
            .is_some_and(|token| has_real_token_shape(token.expose_secret()))
}

/// Shows the sign-in screen with the inbox kept, as the poller does on a `401`. Skipped when a new
/// sign-in replaced the refused credential in the meantime, which `is_refused` checks.
async fn invalidate_session(
    auth: &Auth,
    reason: ExpiryReason,
    status: Option<u16>,
    is_refused: impl Fn(&Credential) -> bool,
) {
    invalidate_session_if(auth, reason, status, |stored| {
        stored.is_some_and(&is_refused)
    })
    .await;
}

/// Shows the sign-in screen when the credential store has no entry while the session is signed in,
/// for example after the entry was deleted outside the app. `sign_out` holds the session lock while
/// it deletes the credential and marks the session signed out, so this never fires during a sign-out.
async fn invalidate_lost_credential(auth: &Auth) {
    invalidate_session_if(auth, ExpiryReason::CredentialMissing, None, |stored| {
        stored.is_none()
    })
    .await;
}

/// The session's account id and the credential stored for it, or `SignedOut`. A missing credential
/// while signed in shows the sign-in screen first. Never call this while holding `refresh_lock`.
async fn stored_or_invalidate(auth: &Auth) -> Result<(i64, Credential), AuthError> {
    let account_id = auth.session_account_id().await?;
    let stored = auth.stored(account_id);
    if matches!(stored, Err(AuthError::SignedOut)) {
        invalidate_lost_credential(auth).await;
    }
    Ok((account_id, stored?))
}

/// Sets the session to `tokenInvalid` when it is signed in and `should` accepts what the store holds
/// now. A store that cannot be read leaves the session alone.
async fn invalidate_session_if(
    auth: &Auth,
    reason: ExpiryReason,
    status: Option<u16>,
    should: impl FnOnce(Option<&Credential>) -> bool,
) {
    let mut session = auth.session.write().await;
    if session.status != SessionStatus::SignedIn {
        return;
    }
    let account_id = session
        .account
        .as_ref()
        .expect("a signed-in session has an account")
        .id;
    let Ok(stored) = auth.credentials.get(account_id) else {
        return;
    };
    if !should(stored.as_ref()) {
        return;
    }
    session.status = SessionStatus::TokenInvalid;
    diagnostics::record(DiagEvent::SessionExpired { reason, status });
    let invalid = session.clone();
    drop(session);
    (auth.notify)(&invalid);
}

#[cfg(test)]
pub mod test_support {
    use super::*;
    use crate::dto::{Account, AuthMethod};
    use crate::github::test_support::mock_config;
    use crate::timestamp::rfc3339_secs;

    /// The account of `signed_in_session`. Test credentials are stored under it.
    pub const ACCOUNT_ID: i64 = 1;

    pub fn signed_in_session() -> Session {
        Session {
            status: SessionStatus::SignedIn,
            account: Some(Account {
                id: ACCOUNT_ID,
                login: "octo".to_owned(),
                avatar_url: "https://a/1".to_owned(),
            }),
            auth_method: Some(AuthMethod::Pat),
            token_expires_at: None,
            mock_mode: true,
        }
    }

    /// An `Auth` whose OAuth URL is `oauth_url`, with a signed-in session and a silent notifier.
    pub fn auth_at(oauth_url: &str, credentials: Arc<dyn CredentialStore>) -> Auth {
        Auth::new(
            &mock_config(oauth_url),
            credentials,
            Arc::new(RwLock::new(signed_in_session())),
            Arc::new(|_: &Session| {}),
        )
        .unwrap()
    }

    /// `gho_old` / `ghr_old` with `access_left_secs` of access-token life left, by the real clock.
    pub fn oauth_expiring_in(access_left_secs: i64) -> Credential {
        let at = |secs: i64| rfc3339_secs(Timestamp::now() + SignedDuration::from_secs(secs));
        Credential::OAuth {
            access_token: "gho_old".into(),
            access_expires_at: Some(at(access_left_secs)),
            refresh_token: Some("ghr_old".into()),
            refresh_expires_at: Some(at(15_897_600)),
        }
    }

    /// A refresh answer that rotates the pair to `gho_new` / `ghr_new`.
    pub fn rotated_pair_reply() -> serde_json::Value {
        serde_json::json!({
            "access_token": "gho_new", "token_type": "bearer", "refresh_token": "ghr_new",
            "expires_in": 28_800, "refresh_token_expires_in": 15_897_600,
        })
    }

    pub async fn session_status(auth: &Auth) -> SessionStatus {
        auth.session.read().await.status
    }

    /// An `Auth` for tests that never refresh: the OAuth URL refuses connections.
    pub fn auth(credentials: Arc<dyn CredentialStore>) -> Auth {
        auth_at("http://127.0.0.1:1", credentials)
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex as StdMutex;
    use std::time::Duration;

    use serde_json::json;
    use tokio::task::JoinHandle;
    use wiremock::matchers::{body_string_contains, header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    use super::test_support::{ACCOUNT_ID, signed_in_session};
    use super::*;
    use crate::auth::credentials::FileStore;
    use crate::diagnostics::test_log::lines_on_this_thread;
    use crate::github::test_support::mock_config;
    use crate::timestamp::rfc3339_secs;

    /// `Credential` has no `PartialEq`; a test compares its parts.
    #[derive(Debug, PartialEq)]
    struct Parts {
        access: String,
        access_expires_at: Option<String>,
        refresh: Option<String>,
        refresh_expires_at: Option<String>,
    }

    fn parts(credential: &Credential) -> Parts {
        match credential {
            Credential::Pat { token } => Parts {
                access: token.expose_secret().to_owned(),
                access_expires_at: None,
                refresh: None,
                refresh_expires_at: None,
            },
            Credential::OAuth {
                access_token,
                access_expires_at,
                refresh_token,
                refresh_expires_at,
            } => Parts {
                access: access_token.expose_secret().to_owned(),
                access_expires_at: access_expires_at.clone(),
                refresh: refresh_token
                    .as_ref()
                    .map(|token| token.expose_secret().to_owned()),
                refresh_expires_at: refresh_expires_at.clone(),
            },
        }
    }

    fn stored(
        result: Result<Option<Credential>, CredentialError>,
    ) -> Result<Option<Parts>, CredentialError> {
        result.map(|credential| credential.as_ref().map(parts))
    }

    fn tok(result: Result<SecretString, AuthError>) -> Result<String, AuthError> {
        result.map(|token| token.expose_secret().to_owned())
    }

    fn tok_opt(
        result: Result<Option<SecretString>, AuthError>,
    ) -> Result<Option<String>, AuthError> {
        result.map(|token| token.map(|token| token.expose_secret().to_owned()))
    }

    fn now() -> Timestamp {
        "2026-11-17T12:00:00Z".parse::<Timestamp>().unwrap()
    }

    fn at(offset_secs: i64) -> String {
        rfc3339_secs(now() + SignedDuration::from_secs(offset_secs))
    }

    fn oauth(access_left_secs: i64) -> Credential {
        Credential::OAuth {
            access_token: "gho_old".into(),
            access_expires_at: Some(at(access_left_secs)),
            refresh_token: Some("ghr_old".into()),
            refresh_expires_at: Some(at(15_897_600)),
        }
    }

    fn rotated() -> Credential {
        Credential::OAuth {
            access_token: "gho_new".into(),
            access_expires_at: Some(at(28_800)),
            refresh_token: Some("ghr_new".into()),
            refresh_expires_at: Some(at(15_897_600)),
        }
    }

    fn token_reply() -> ResponseTemplate {
        ResponseTemplate::new(200).set_body_json(json!({
            "access_token": "gho_new",
            "token_type": "bearer",
            "scope": "notifications,read:org,repo",
            "refresh_token": "ghr_new",
            "expires_in": 28_800,
            "refresh_token_expires_in": 15_897_600,
        }))
    }

    /// A store whose writes always fail.
    struct ReadOnlyStore(Credential);

    impl CredentialStore for ReadOnlyStore {
        fn get(&self, _: i64) -> Result<Option<Credential>, CredentialError> {
            Ok(Some(self.0.clone()))
        }
        fn set(&self, _: i64, _: &Credential) -> Result<(), CredentialError> {
            Err(CredentialError::Write)
        }
        fn delete(&self, _: i64) -> Result<(), CredentialError> {
            Ok(())
        }
    }

    struct Harness {
        _dir: tempfile::TempDir,
        server: MockServer,
        store: Arc<FileStore>,
        session: Arc<RwLock<Session>>,
        notified: Arc<StdMutex<Vec<Session>>>,
        auth: Arc<Auth>,
    }

    impl Harness {
        async fn new(credential: Credential) -> Self {
            let server = MockServer::start().await;
            let dir = tempfile::tempdir().unwrap();
            let store = Arc::new(FileStore::in_dir(dir.path()));
            store.set(ACCOUNT_ID, &credential).unwrap();
            let session = Arc::new(RwLock::new(signed_in_session()));
            let notified = Arc::new(StdMutex::new(Vec::new()));
            let sink = Arc::clone(&notified);
            let auth = Auth::new(
                &mock_config(&server.uri()),
                Arc::clone(&store) as Arc<dyn CredentialStore>,
                Arc::clone(&session),
                Arc::new(move |session: &Session| sink.lock().unwrap().push(session.clone())),
            )
            .unwrap()
            .with_clock(Arc::new(now));
            Self {
                _dir: dir,
                server,
                store,
                session,
                notified,
                auth: Arc::new(auth),
            }
        }

        async fn mount(&self, response: ResponseTemplate) {
            Mock::given(method("POST"))
                .and(path(ACCESS_TOKEN_PATH))
                .respond_with(response)
                .mount(&self.server)
                .await;
        }

        async fn refresh_requests(&self) -> usize {
            self.server.received_requests().await.unwrap().len()
        }

        async fn status(&self) -> SessionStatus {
            self.session.read().await.status
        }

        /// Spawns `fresh_access_token` and returns once its refresh request is in flight.
        async fn start_refresh(&self) -> JoinHandle<Result<SecretString, AuthError>> {
            let auth = Arc::clone(&self.auth);
            let refresh = tokio::spawn(async move { fresh_access_token(&auth).await });
            within_timeout(async {
                while self.refresh_requests().await == 0 {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await;
            refresh
        }

        /// Changes the stored credential under the locks sign-in and sign-out take, in their order.
        async fn replace_credential(&self, replacement: Option<&Credential>) {
            let _session = self.session.write().await;
            let _credential = within_timeout(self.auth.lock_credential()).await;
            match replacement {
                Some(credential) => self.store.set(ACCOUNT_ID, credential).unwrap(),
                None => self.store.delete(ACCOUNT_ID).unwrap(),
            }
        }
    }

    /// Fails the test instead of hanging it when `wait` never ends.
    async fn within_timeout<F: IntoFuture>(wait: F) -> F::Output {
        tokio::time::timeout(Duration::from_secs(3), wait)
            .await
            .expect("timed out")
    }

    #[tokio::test]
    async fn should_not_refresh_while_more_than_5_minutes_remain() {
        let h = Harness::new(oauth(REFRESH_WINDOW_SECS + 1)).await;
        h.mount(token_reply()).await;

        assert_eq!(
            fresh_access_token(&h.auth).await.unwrap().expose_secret(),
            "gho_old"
        );

        assert_eq!(h.refresh_requests().await, 0);
        assert_eq!(
            stored(h.store.get(ACCOUNT_ID)),
            Ok(Some(parts(&oauth(REFRESH_WINDOW_SECS + 1))))
        );
    }

    #[tokio::test]
    async fn should_refresh_inside_the_window_and_store_the_rotated_pair_first() {
        for (name, left_secs) in [
            ("inside the window", REFRESH_WINDOW_SECS - 1),
            ("already expired", -60),
        ] {
            let h = Harness::new(oauth(left_secs)).await;
            Mock::given(method("POST"))
                .and(path(ACCESS_TOKEN_PATH))
                .and(header("accept", "application/json"))
                .and(body_string_contains("client_id=mock-client-id"))
                .and(body_string_contains("grant_type=refresh_token"))
                .and(body_string_contains("refresh_token=ghr_old"))
                .respond_with(token_reply())
                .expect(1)
                .mount(&h.server)
                .await;

            assert_eq!(
                fresh_access_token(&h.auth).await.unwrap().expose_secret(),
                "gho_new",
                "case {name}"
            );

            assert_eq!(
                stored(h.store.get(ACCOUNT_ID)),
                Ok(Some(parts(&rotated()))),
                "case {name}"
            );
            let requests = h.server.received_requests().await.unwrap();
            assert!(
                requests[0].headers.get("authorization").is_none(),
                "case {name}"
            );
            let body = String::from_utf8_lossy(&requests[0].body);
            assert!(!body.contains("client_secret"), "case {name}");
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn should_send_one_refresh_request_for_two_concurrent_callers() {
        let h = Harness::new(oauth(60)).await;
        Mock::given(method("POST"))
            .and(path(ACCESS_TOKEN_PATH))
            .respond_with(token_reply().set_delay(Duration::from_millis(300)))
            .expect(1)
            .mount(&h.server)
            .await;

        let first = tokio::spawn({
            let auth = Arc::clone(&h.auth);
            async move { fresh_access_token(&auth).await }
        });
        let second = tokio::spawn({
            let auth = Arc::clone(&h.auth);
            async move { fresh_access_token(&auth).await }
        });
        let (first, second) = (first.await.unwrap(), second.await.unwrap());

        assert_eq!(tok(first), Ok("gho_new".to_owned()));
        assert_eq!(tok(second), Ok("gho_new".to_owned()));
        assert_eq!(h.refresh_requests().await, 1);
        assert_eq!(stored(h.store.get(ACCOUNT_ID)), Ok(Some(parts(&rotated()))));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn should_keep_an_in_flight_successful_refresh_out_of_the_way_of_sign_out_and_sign_in() {
        for (name, replacement) in [
            ("sign out", None),
            ("new sign in", Some(Credential::pat("ghp_mock"))),
        ] {
            let h = Harness::new(oauth(60)).await;
            h.mount(token_reply().set_delay(Duration::from_millis(300)))
                .await;
            let refresh = h.start_refresh().await;

            h.replace_credential(replacement.as_ref()).await;

            assert_eq!(
                tok(within_timeout(refresh).await.unwrap()),
                Ok("gho_new".to_owned()),
                "case {name}"
            );
            assert_eq!(
                stored(h.store.get(ACCOUNT_ID)),
                Ok(replacement.as_ref().map(parts)),
                "case {name}"
            );
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn should_not_deadlock_when_a_refused_refresh_meets_a_new_sign_in() {
        let h = Harness::new(oauth(60)).await;
        h.mount(
            ResponseTemplate::new(200)
                .set_body_json(json!({"error": "bad_refresh_token"}))
                .set_delay(Duration::from_millis(300)),
        )
        .await;
        let refresh = h.start_refresh().await;
        let replacement = Credential::pat("ghp_mock");

        h.replace_credential(Some(&replacement)).await;

        assert_eq!(
            tok(within_timeout(refresh).await.unwrap()),
            Err(AuthError::Rejected)
        );
        assert_eq!(h.status().await, SessionStatus::SignedIn);
        assert!(h.notified.lock().unwrap().is_empty());
        assert_eq!(
            stored(h.store.get(ACCOUNT_ID)),
            Ok(Some(parts(&replacement)))
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn should_send_one_refresh_request_for_two_callers_rejected_with_the_same_token() {
        let h = Harness::new(oauth(28_000)).await;
        Mock::given(method("POST"))
            .and(path(ACCESS_TOKEN_PATH))
            .respond_with(token_reply().set_delay(Duration::from_millis(300)))
            .expect(1)
            .mount(&h.server)
            .await;

        let calls: Vec<_> = (0..2)
            .map(|_| {
                let auth = Arc::clone(&h.auth);
                tokio::spawn(async move {
                    refresh_after_unauthorized(&auth, &SecretString::from("gho_old")).await
                })
            })
            .collect();
        for call in calls {
            assert_eq!(tok_opt(call.await.unwrap()), Ok(Some("gho_new".to_owned())));
        }

        assert_eq!(h.refresh_requests().await, 1);
    }

    #[tokio::test]
    async fn should_reject_a_rotated_refresh_token_and_set_token_invalid() {
        let h = Harness::new(oauth(60)).await;
        h.mount(ResponseTemplate::new(200).set_body_json(json!({
            "error": "bad_refresh_token",
            "error_description": "The refresh token passed is incorrect or expired.",
        })))
        .await;

        let error = fresh_access_token(&h.auth).await.unwrap_err();

        assert_eq!(error, AuthError::Rejected);
        assert_eq!(h.status().await, SessionStatus::TokenInvalid);
        let notified = h.notified.lock().unwrap().clone();
        assert_eq!(notified.len(), 1);
        assert_eq!(notified[0].status, SessionStatus::TokenInvalid);
        assert_eq!(notified[0].account, signed_in_session().account);
        assert_eq!(stored(h.store.get(ACCOUNT_ID)), Ok(Some(parts(&oauth(60)))));

        let again = fresh_access_token(&h.auth).await;

        assert_eq!(tok(again), Err(AuthError::Rejected));
        assert_eq!(h.refresh_requests().await, 1);
    }

    #[tokio::test]
    async fn should_reject_a_4xx_refresh_answer_without_reading_the_body() {
        let h = Harness::new(oauth(60)).await;
        h.mount(ResponseTemplate::new(400).set_body_string("not json, gho_secret"))
            .await;

        let error = fresh_access_token(&h.auth).await.unwrap_err();

        assert_eq!(error, AuthError::Rejected);
        assert!(!error.to_string().contains("secret"));
        assert_eq!(h.status().await, SessionStatus::TokenInvalid);
    }

    #[tokio::test]
    async fn should_reject_an_expired_refresh_token_without_a_request() {
        let h = Harness::new(Credential::OAuth {
            access_token: "gho_old".into(),
            access_expires_at: Some(at(60)),
            refresh_token: Some("ghr_old".into()),
            refresh_expires_at: Some(at(-1)),
        })
        .await;
        h.mount(token_reply()).await;

        assert_eq!(
            tok(fresh_access_token(&h.auth).await),
            Err(AuthError::Rejected)
        );
        assert_eq!(h.refresh_requests().await, 0);
        assert_eq!(h.status().await, SessionStatus::TokenInvalid);
    }

    #[tokio::test]
    async fn should_treat_a_server_error_or_noise_as_a_network_failure_and_keep_the_session() {
        for response in [
            ResponseTemplate::new(502),
            ResponseTemplate::new(429),
            ResponseTemplate::new(200).set_body_string("<html>captive portal</html>"),
        ] {
            let h = Harness::new(oauth(60)).await;
            h.mount(response).await;

            assert_eq!(
                tok(fresh_access_token(&h.auth).await),
                Err(AuthError::Network)
            );
            assert_eq!(h.status().await, SessionStatus::SignedIn);
            assert_eq!(stored(h.store.get(ACCOUNT_ID)), Ok(Some(parts(&oauth(60)))));
        }
    }

    #[tokio::test]
    async fn should_treat_an_unreachable_oauth_url_as_a_network_failure() {
        let dir = tempfile::tempdir().unwrap();
        let store = Arc::new(FileStore::in_dir(dir.path()));
        store.set(ACCOUNT_ID, &oauth(60)).unwrap();
        let auth = test_support::auth(store).with_clock(Arc::new(now));

        assert_eq!(
            tok(fresh_access_token(&auth).await),
            Err(AuthError::Network)
        );
    }

    #[tokio::test]
    async fn should_return_a_storage_error_and_no_token_when_the_write_fails() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path(ACCESS_TOKEN_PATH))
            .respond_with(token_reply())
            .mount(&server)
            .await;
        let auth = test_support::auth_at(&server.uri(), Arc::new(ReadOnlyStore(oauth(60))))
            .with_clock(Arc::new(now));

        let result = fresh_access_token(&auth).await;

        assert_eq!(tok(result), Err(AuthError::Storage(CredentialError::Write)));
    }

    #[tokio::test]
    async fn should_never_refresh_a_credential_without_a_refresh_token_and_set_token_invalid_after_a_401()
     {
        let oauth_without_refresh_token = Credential::OAuth {
            access_token: "gho_mock".into(),
            access_expires_at: None,
            refresh_token: None,
            refresh_expires_at: None,
        };
        for (name, credential, token) in [
            ("PAT", Credential::pat("ghp_mock"), "ghp_mock"),
            (
                "OAuth without a refresh token",
                oauth_without_refresh_token,
                "gho_mock",
            ),
        ] {
            let h = Harness::new(credential.clone()).await;
            h.mount(token_reply()).await;

            assert_eq!(
                fresh_access_token(&h.auth).await.unwrap().expose_secret(),
                token,
                "case {name}"
            );
            assert_eq!(
                tok_opt(refresh_after_unauthorized(&h.auth, &SecretString::from(token)).await),
                Ok(None),
                "case {name}"
            );
            assert_eq!(h.refresh_requests().await, 0, "case {name}");
            assert_eq!(h.status().await, SessionStatus::TokenInvalid, "case {name}");
            let notified = h.notified.lock().unwrap().clone();
            assert_eq!(notified.len(), 1, "case {name}");
            assert_eq!(
                notified[0].status,
                SessionStatus::TokenInvalid,
                "case {name}"
            );
            assert_eq!(
                stored(h.store.get(ACCOUNT_ID)),
                Ok(Some(parts(&credential))),
                "case {name}"
            );
        }
    }

    #[tokio::test]
    async fn should_retry_with_the_new_token_and_keep_the_session_after_a_401_when_a_new_sign_in_replaced_the_token()
     {
        let h = Harness::new(Credential::pat("ghp_mock_new")).await;

        assert_eq!(
            tok_opt(refresh_after_unauthorized(&h.auth, &SecretString::from("ghp_mock")).await),
            Ok(Some("ghp_mock_new".to_owned()))
        );
        assert_eq!(h.refresh_requests().await, 0);
        assert_eq!(h.status().await, SessionStatus::SignedIn);
        assert!(h.notified.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn should_set_token_invalid_when_a_freshly_refreshed_token_is_refused() {
        let h = Harness::new(rotated()).await;

        invalidate_rejected_token(&h.auth, &SecretString::from("gho_new")).await;

        assert_eq!(h.status().await, SessionStatus::TokenInvalid);
        assert_eq!(h.notified.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn should_refresh_after_a_401_even_with_time_left() {
        let h = Harness::new(oauth(28_000)).await;
        h.mount(token_reply()).await;

        assert_eq!(
            tok_opt(refresh_after_unauthorized(&h.auth, &SecretString::from("gho_old")).await),
            Ok(Some("gho_new".to_owned()))
        );
        assert_eq!(stored(h.store.get(ACCOUNT_ID)), Ok(Some(parts(&rotated()))));
    }

    #[tokio::test]
    async fn should_use_the_stored_token_after_a_401_when_another_caller_already_refreshed() {
        let h = Harness::new(rotated()).await;
        h.mount(token_reply()).await;

        assert_eq!(
            tok_opt(refresh_after_unauthorized(&h.auth, &SecretString::from("gho_old")).await),
            Ok(Some("gho_new".to_owned()))
        );
        assert_eq!(h.refresh_requests().await, 0);
    }

    #[tokio::test]
    async fn should_report_signed_out_and_show_the_sign_in_screen_when_no_credential_is_stored() {
        let h = Harness::new(oauth(60)).await;
        h.store.delete(ACCOUNT_ID).unwrap();

        assert_eq!(
            tok(fresh_access_token(&h.auth).await),
            Err(AuthError::SignedOut)
        );
        assert_eq!(h.status().await, SessionStatus::TokenInvalid);
        let notified = h.notified.lock().unwrap().clone();
        assert_eq!(notified.len(), 1);
        assert_eq!(notified[0].status, SessionStatus::TokenInvalid);
    }

    #[tokio::test]
    async fn should_leave_a_signed_out_session_alone_when_no_credential_is_stored() {
        let h = Harness::new(oauth(60)).await;
        h.store.delete(ACCOUNT_ID).unwrap();
        h.session.write().await.status = SessionStatus::SignedOut;

        assert_eq!(
            tok(fresh_access_token(&h.auth).await),
            Err(AuthError::SignedOut)
        );
        assert_eq!(h.status().await, SessionStatus::SignedOut);
        assert!(h.notified.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn should_refuse_a_real_shaped_token_from_the_refresh_in_mock_mode() {
        let h = Harness::new(oauth(60)).await;
        h.mount(ResponseTemplate::new(200).set_body_json(json!({
            "access_token": format!("gho_{}", "a".repeat(36)),
            "refresh_token": "ghr_new",
            "expires_in": 28_800,
        })))
        .await;

        assert_eq!(
            tok(fresh_access_token(&h.auth).await),
            Err(AuthError::Rejected)
        );
        assert_eq!(stored(h.store.get(ACCOUNT_ID)), Ok(Some(parts(&oauth(60)))));
    }

    #[test]
    fn should_record_one_expiry_with_the_status_and_no_response_text_for_a_refused_refresh() {
        let refusal = json!({
            "error": "canary_error",
            "error_description": "canary description",
        });
        for (response, status) in [
            (
                ResponseTemplate::new(200).set_body_json(refusal.clone()),
                200,
            ),
            (ResponseTemplate::new(418).set_body_json(refusal), 418),
        ] {
            // One thread runs the whole case, so the capture holds only its own lines.
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap();
            let lines = lines_on_this_thread(|| {
                runtime.block_on(async {
                    let h = Harness::new(oauth(60)).await;
                    h.mount(response).await;
                    for _ in 0..2 {
                        assert_eq!(
                            tok(fresh_access_token(&h.auth).await),
                            Err(AuthError::Rejected)
                        );
                    }
                });
            });
            assert_eq!(
                lines,
                [format!(
                    "WARN session.expired reason=refresh_refused status={status}"
                )]
            );
        }
    }

    #[tokio::test]
    async fn should_not_mark_a_newer_sign_in_invalid() {
        let h = Harness::new(oauth(60)).await;
        h.mount(ResponseTemplate::new(200).set_body_json(json!({"error": "bad_refresh_token"})))
            .await;
        // A new sign-in stores a different credential before the refused refresh is reported.
        h.store
            .set(ACCOUNT_ID, &Credential::pat("ghp_mock"))
            .unwrap();
        invalidate_session(
            &h.auth,
            ExpiryReason::RefreshRefused,
            Some(200),
            |credential| {
                refresh_token_of(credential).map(|token| token.expose_secret()) == Some("ghr_old")
            },
        )
        .await;

        assert_eq!(h.status().await, SessionStatus::SignedIn);
        assert!(h.notified.lock().unwrap().is_empty());
    }
}
