use jiff::Timestamp;
use reqwest::header::HeaderMap;
use secrecy::{ExposeSecret, SecretString};
use serde::Deserialize;

use crate::config::Config;
use crate::dto::{Account, SignInError};
use crate::github::GitHubClient;
use crate::github::api_path::ApiPath;
use crate::github::limits::RequestError;
use crate::timestamp::rfc3339_secs;

const CLASSIC_PREFIX: &str = "ghp_";
const OAUTH_ACCESS_PREFIX: &str = "gho_";
const OAUTH_REFRESH_PREFIX: &str = "ghr_";
const CLASSIC_BODY_LEN: usize = 36;
const FINE_GRAINED_PREFIX: &str = "github_pat_";
const FINE_GRAINED_MIN_BODY_LEN: usize = 22;
const SCOPES_HEADER: &str = "x-oauth-scopes";
const EXPIRY_HEADER: &str = "github-authentication-token-expiration";

/// The only scopes a token may carry. A classic token can do whatever its scopes allow, and
/// anything beyond what the app uses is risk to the user with no benefit, so it is refused.
const ALLOWED_SCOPES: [&str; 4] = ["notifications", "read:org", "read:project", "repo"];

/// Each required scope and the allowed scopes that satisfy it. `repo` also reads notifications.
const REQUIRED_SCOPES: [(&str, &[&str]); 3] = [
    ("notifications", &["notifications", "repo"]),
    ("read:org", &["read:org"]),
    ("repo", &["repo"]),
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TokenInfo {
    pub account: Account,
    pub token_expires_at: Option<String>,
    pub granted_scopes: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct UserBody {
    id: i64,
    login: String,
    avatar_url: String,
}

/// The token without the whitespace a paste adds around it.
pub fn trimmed(token: &SecretString) -> SecretString {
    SecretString::from(token.expose_secret().trim())
}

pub async fn validate_token(
    client: &GitHubClient,
    config: &Config,
    token: &SecretString,
) -> Result<TokenInfo, SignInError> {
    let info = inspect_token(client, config, token).await?;
    check_scopes(&info.granted_scopes)?;
    Ok(info)
}

/// Reads the account and its scopes without applying the sign-in allowlist. Settings uses this to
/// distinguish a missing read-only scope from the broader `project` scope.
pub async fn inspect_token(
    client: &GitHubClient,
    config: &Config,
    token: &SecretString,
) -> Result<TokenInfo, SignInError> {
    let token = trimmed(token);
    let token_text = token.expose_secret();
    if config.mock_mode && has_real_token_shape(token_text) {
        return Err(SignInError::Invalid);
    }
    if token_text.starts_with(FINE_GRAINED_PREFIX) {
        return Err(SignInError::NotClassic);
    }

    let response = client
        .rest_get("Viewer", &ApiPath::fixed("/user"), &token, None)
        .await
        .map_err(sign_in_error)?;
    let granted_scopes = granted_scopes(&response.headers)?;
    let user: UserBody = response.json().map_err(sign_in_error)?;
    Ok(TokenInfo {
        account: Account {
            id: user.id,
            login: user.login,
            avatar_url: user.avatar_url,
        },
        token_expires_at: token_expires_at(&response.headers),
        granted_scopes,
    })
}

/// `ghp_` or `gho_` plus 36 alphanumerics, `ghr_` plus 36 or more alphanumerics, or `github_pat_` plus 22 or more characters.
pub fn has_real_token_shape(token: &str) -> bool {
    for prefix in [CLASSIC_PREFIX, OAUTH_ACCESS_PREFIX] {
        if let Some(body) = token.strip_prefix(prefix) {
            return body.len() == CLASSIC_BODY_LEN
                && body.chars().all(|c| c.is_ascii_alphanumeric());
        }
    }
    if let Some(body) = token.strip_prefix(OAUTH_REFRESH_PREFIX) {
        return body.len() >= CLASSIC_BODY_LEN && body.chars().all(|c| c.is_ascii_alphanumeric());
    }
    if let Some(body) = token.strip_prefix(FINE_GRAINED_PREFIX) {
        return body.len() >= FINE_GRAINED_MIN_BODY_LEN
            && body.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    }
    false
}

fn sign_in_error(error: RequestError) -> SignInError {
    match error {
        RequestError::Unauthorized => SignInError::Invalid,
        RequestError::Offline(_) => SignInError::Offline,
        RequestError::RateLimited { resume_at } => SignInError::RateLimited {
            resume_at: rfc3339_secs(resume_at),
        },
        RequestError::NotFound
        | RequestError::Forbidden(_)
        | RequestError::Http { .. }
        | RequestError::GraphQl { .. } => SignInError::ServerError,
    }
}

fn granted_scopes(headers: &HeaderMap) -> Result<Vec<String>, SignInError> {
    let header = headers.get(SCOPES_HEADER).ok_or(SignInError::NotClassic)?;
    Ok(header
        .to_str()
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|scope| !scope.is_empty())
        .map(str::to_owned)
        .collect())
}

/// Refuses scopes outside `ALLOWED_SCOPES` first, then reports missing ones, each list sorted.
/// Extra scopes come first because GitHub's token page checks a parent scope's children with it:
/// a token with `admin:org` shows only `admin:org`, so asking for `read:org` first would send the
/// user to add a scope the token already holds.
pub(crate) fn check_scopes(granted: &[String]) -> Result<(), SignInError> {
    let mut extra: Vec<String> = granted
        .iter()
        .filter(|scope| !ALLOWED_SCOPES.contains(&scope.as_str()))
        .cloned()
        .collect();
    if !extra.is_empty() {
        extra.sort();
        extra.dedup();
        return Err(SignInError::ExtraScopes { extra });
    }
    let mut missing: Vec<String> = REQUIRED_SCOPES
        .iter()
        .filter(|(_, satisfied_by)| {
            !satisfied_by
                .iter()
                .any(|scope| granted.iter().any(|g| g == scope))
        })
        .map(|(required, _)| (*required).to_owned())
        .collect();
    if !missing.is_empty() {
        missing.sort();
        return Err(SignInError::MissingScopes { missing });
    }
    Ok(())
}

/// `2026-11-23 07:00:00 UTC` becomes `2026-11-23T07:00:00Z`. Absent or unreadable gives `None`.
pub(crate) fn token_expires_at(headers: &HeaderMap) -> Option<String> {
    let raw = headers.get(EXPIRY_HEADER)?.to_str().ok()?.trim();
    let with_offset = raw.replace(" UTC", " +0000");
    let expires_at = Timestamp::strptime("%Y-%m-%d %H:%M:%S %z", with_offset).ok()?;
    Some(rfc3339_secs(expires_at))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::github::test_support::{mock_client, mock_config};
    use serde_json::json;
    use wiremock::matchers::{any, header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    fn user_body() -> serde_json::Value {
        json!({"id": 42, "login": "mockuser", "avatar_url": "https://avatars/42"})
    }

    async fn server_with(response: ResponseTemplate) -> MockServer {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/user"))
            .respond_with(response)
            .mount(&server)
            .await;
        server
    }

    fn user_response(scopes: Option<&str>, expiry: Option<&str>) -> ResponseTemplate {
        let mut response = ResponseTemplate::new(200).set_body_json(user_body());
        if let Some(scopes) = scopes {
            response = response.insert_header("x-oauth-scopes", scopes);
        }
        if let Some(expiry) = expiry {
            response = response.insert_header("github-authentication-token-expiration", expiry);
        }
        response
    }

    async fn validate(server: &MockServer, token: &str) -> Result<TokenInfo, SignInError> {
        let config = mock_config(&server.uri());
        validate_token(
            &mock_client(&server.uri()),
            &config,
            &SecretString::from(token),
        )
        .await
    }

    #[tokio::test]
    async fn should_return_the_account_and_expiry_for_a_valid_token() {
        let server = server_with(user_response(
            Some("notifications, read:org, repo"),
            Some("2026-11-23 07:00:00 UTC"),
        ))
        .await;
        let info = validate(&server, "ghp_mock").await.unwrap();
        assert_eq!(
            info,
            TokenInfo {
                account: Account {
                    id: 42,
                    login: "mockuser".to_owned(),
                    avatar_url: "https://avatars/42".to_owned(),
                },
                token_expires_at: Some("2026-11-23T07:00:00Z".to_owned()),
                granted_scopes: vec![
                    "notifications".to_owned(),
                    "read:org".to_owned(),
                    "repo".to_owned(),
                ],
            }
        );
    }

    #[tokio::test]
    async fn should_report_no_expiry_when_the_header_is_absent() {
        let server = server_with(user_response(Some("notifications, read:org, repo"), None)).await;
        let info = validate(&server, "ghp_no_expiry").await.unwrap();
        assert_eq!(info.token_expires_at, None);
    }

    #[tokio::test]
    async fn should_trim_the_token_before_sending_it() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/user"))
            .and(header("authorization", "Bearer ghp_mock"))
            .respond_with(user_response(Some("repo, read:org"), None))
            .expect(1)
            .mount(&server)
            .await;
        validate(&server, "  ghp_mock\n").await.unwrap();
    }

    #[tokio::test]
    async fn should_map_401_to_invalid() {
        let server = server_with(ResponseTemplate::new(401)).await;
        assert_eq!(
            validate(&server, "ghp_invalid").await,
            Err(SignInError::Invalid)
        );
    }

    #[tokio::test]
    async fn should_refuse_a_fine_grained_token_without_a_request() {
        let server = MockServer::start().await;
        Mock::given(any())
            .respond_with(ResponseTemplate::new(200))
            .expect(0)
            .mount(&server)
            .await;
        assert_eq!(
            validate(&server, "github_pat_mock").await,
            Err(SignInError::NotClassic)
        );
    }

    #[test]
    fn should_read_the_token_expiry_in_utc_or_with_an_offset() {
        for (raw, expected) in [
            ("2026-11-23 07:00:00 UTC", Some("2026-11-23T07:00:00Z")),
            ("2026-11-23 07:00:00 -0800", Some("2026-11-23T15:00:00Z")),
            ("2026-11-23 07:00:00", None),
        ] {
            let mut headers = HeaderMap::new();
            headers.insert(EXPIRY_HEADER, raw.parse().unwrap());
            assert_eq!(token_expires_at(&headers).as_deref(), expected, "{raw}");
        }
    }

    #[tokio::test]
    async fn should_map_a_missing_scopes_header_to_not_classic() {
        let server = server_with(user_response(None, Some("2026-11-23 07:00:00 UTC"))).await;
        assert_eq!(
            validate(&server, "ghp_mock").await,
            Err(SignInError::NotClassic)
        );
    }

    #[tokio::test]
    async fn should_list_missing_scopes_sorted() {
        let server = server_with(user_response(Some("notifications"), None)).await;
        assert_eq!(
            validate(&server, "ghp_mock").await,
            Err(SignInError::MissingScopes {
                missing: vec!["read:org".to_owned(), "repo".to_owned()]
            })
        );
    }

    #[tokio::test]
    async fn should_treat_an_empty_scopes_header_as_missing_every_scope() {
        let server = server_with(user_response(Some(""), None)).await;
        assert_eq!(
            validate(&server, "ghp_mock").await,
            Err(SignInError::MissingScopes {
                missing: vec![
                    "notifications".to_owned(),
                    "read:org".to_owned(),
                    "repo".to_owned()
                ]
            })
        );
    }

    #[tokio::test]
    async fn should_accept_read_project_as_an_optional_scope() {
        let server = server_with(user_response(
            Some("notifications, read:org, read:project, repo"),
            None,
        ))
        .await;
        assert!(validate(&server, "ghp_mock").await.is_ok());
    }

    #[test]
    fn should_still_require_the_base_scopes_alongside_read_project() {
        let granted: Vec<String> = ["read:org", "read:project"].map(str::to_owned).to_vec();
        assert_eq!(
            check_scopes(&granted),
            Err(SignInError::MissingScopes {
                missing: vec!["notifications".to_owned(), "repo".to_owned()]
            })
        );
    }

    #[tokio::test]
    async fn should_accept_repo_in_place_of_notifications() {
        let server = server_with(user_response(Some("repo, read:org"), None)).await;
        assert!(validate(&server, "ghp_mock").await.is_ok());
    }

    #[test]
    fn should_refuse_scopes_the_app_does_not_use() {
        for (granted, extra) in [
            // `project` holds `read:project` but can also change projects.
            ("notifications, read:org, repo, project", vec!["project"]),
            // A parent of an allowed scope is still more than the app uses.
            ("notifications, admin:org, repo", vec!["admin:org"]),
            (
                "notifications, read:org, write:org, repo",
                vec!["write:org"],
            ),
            (
                "notifications, read:org, repo, workflow, delete_repo",
                vec!["delete_repo", "workflow"],
            ),
            // Extra scopes win over missing ones: `admin:org` stands in for `read:org` here.
            ("admin:org, repo", vec!["admin:org"]),
        ] {
            let granted: Vec<String> = granted.split(", ").map(str::to_owned).collect();
            assert_eq!(
                check_scopes(&granted),
                Err(SignInError::ExtraScopes {
                    extra: extra.into_iter().map(str::to_owned).collect()
                }),
                "{granted:?}"
            );
        }
    }

    #[tokio::test]
    async fn should_refuse_a_token_with_extra_scopes() {
        let server = server_with(user_response(
            Some("notifications, read:org, repo, user"),
            None,
        ))
        .await;
        assert_eq!(
            validate(&server, "ghp_mock").await,
            Err(SignInError::ExtraScopes {
                extra: vec!["user".to_owned()]
            })
        );
    }

    #[tokio::test]
    async fn should_map_a_refused_connection_to_offline() {
        let port = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let uri = format!("http://127.0.0.1:{port}");
        let error = validate_token(
            &mock_client(&uri),
            &mock_config(&uri),
            &SecretString::from("ghp_mock"),
        )
        .await
        .unwrap_err();
        assert_eq!(error, SignInError::Offline);
    }

    #[tokio::test]
    async fn should_map_a_rate_limit_to_rate_limited_with_its_reset_time() {
        let server = server_with(
            ResponseTemplate::new(403)
                .insert_header("x-ratelimit-remaining", "0")
                .insert_header("x-ratelimit-reset", "4102444800"),
        )
        .await;
        let Err(SignInError::RateLimited { resume_at }) = validate(&server, "ghp_mock").await
        else {
            panic!("expected RateLimited");
        };
        // The gate may push the time later than GitHub's reset, never earlier.
        let resume_at = resume_at.parse::<Timestamp>().unwrap();
        assert!(resume_at.as_second() >= 4_102_444_800);
    }

    #[tokio::test]
    async fn should_map_a_server_error_and_unexpected_answers_to_server_error() {
        for status in [500, 503, 404, 418] {
            let server = server_with(
                ResponseTemplate::new(status).set_body_json(json!({"message": "secret detail"})),
            )
            .await;
            assert_eq!(
                validate(&server, "ghp_mock").await,
                Err(SignInError::ServerError),
                "{status}"
            );
        }
    }

    #[tokio::test]
    async fn should_refuse_real_shaped_tokens_in_mock_mode_without_a_request() {
        let server = MockServer::start().await;
        Mock::given(any())
            .respond_with(user_response(Some("notifications, read:org, repo"), None))
            .expect(0)
            .mount(&server)
            .await;
        let classic = format!("ghp_{}", "a".repeat(36));
        let fine_grained = format!("github_pat_{}", "a".repeat(22));
        assert_eq!(validate(&server, &classic).await, Err(SignInError::Invalid));
        assert_eq!(
            validate(&server, &fine_grained).await,
            Err(SignInError::Invalid)
        );
    }

    #[test]
    fn should_recognize_real_token_shapes() {
        assert!(has_real_token_shape(&format!("ghp_{}", "a".repeat(36))));
        assert!(has_real_token_shape(&format!(
            "github_pat_{}_{}",
            "a".repeat(11),
            "b".repeat(20)
        )));
        assert!(!has_real_token_shape(&format!("ghp_{}", "a".repeat(35))));
        assert!(!has_real_token_shape(&format!("ghp_{}", "a".repeat(37))));
        assert!(!has_real_token_shape(&format!(
            "github_pat_{}",
            "a".repeat(21)
        )));
        for fixture in [
            "ghp_mock",
            "ghp_no_expiry",
            "ghp_missing_repo",
            "ghp_expiring",
            "ghp_invalid",
            "github_pat_mock",
        ] {
            assert!(!has_real_token_shape(fixture), "{fixture}");
        }
    }

    #[test]
    fn should_recognize_real_oauth_token_shapes() {
        assert!(has_real_token_shape(&format!("gho_{}", "a".repeat(36))));
        assert!(!has_real_token_shape(&format!("gho_{}", "a".repeat(35))));
        assert!(!has_real_token_shape(&format!("gho_{}", "a".repeat(37))));
        assert!(has_real_token_shape(&format!("ghr_{}", "a".repeat(36))));
        assert!(has_real_token_shape(&format!("ghr_{}", "a".repeat(76))));
        assert!(!has_real_token_shape(&format!("ghr_{}", "a".repeat(35))));
        for fixture in ["gho_mock", "ghr_mock"] {
            assert!(!has_real_token_shape(fixture), "{fixture}");
        }
    }

    #[test]
    fn should_parse_an_expiry_with_a_numeric_offset() {
        let mut headers = HeaderMap::new();
        headers.insert(EXPIRY_HEADER, "2026-11-23 07:00:00 -0800".parse().unwrap());
        assert_eq!(
            token_expires_at(&headers).as_deref(),
            Some("2026-11-23T15:00:00Z")
        );
    }
}
