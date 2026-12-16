use std::path::PathBuf;

#[cfg(debug_assertions)]
use url::Url;

/// `identifier` in `tauri.conf.json`.
const APP_IDENTIFIER: &str = "com.forbetterorworse.gitthreads";
const DEFAULT_API_URL: &str = "https://api.github.com";
const DEFAULT_GRAPHQL_URL: &str = "https://api.github.com/graphql";
const DEFAULT_OAUTH_URL: &str = "https://github.com";
const CHANGELOG_FEED_URL: &str = "https://blog.github.com/changelog/feed/";
const BLOG_FEED_URL: &str = "https://blog.github.com/feed/";
const GITHUB_STATUS_URL: &str = "https://www.githubstatus.com/api/v2/summary.json";
/// Mock mode never reaches the live feeds, even without `GITTHREADS_CHANGELOG_URL` or
/// `GITTHREADS_BLOG_URL`.
#[cfg(debug_assertions)]
const MOCK_CHANGELOG_FEED_URL: &str = "http://127.0.0.1:4010/changelog/feed/";
#[cfg(debug_assertions)]
const MOCK_BLOG_FEED_URL: &str = "http://127.0.0.1:4010/blog/feed/";
#[cfg(debug_assertions)]
const MOCK_GITHUB_STATUS_URL: &str = "http://127.0.0.1:4010/github-status/summary.json";
/// The registered OAuth App's `client_id`. Public by design: the device flow sends it in the
/// clear, and it ships in the binary. The app has no client secret.
const OAUTH_CLIENT_ID: &str = "Ov23liLracz0Zli8AKuG";
#[cfg(debug_assertions)]
const MOCK_OAUTH_CLIENT_ID: &str = "mock-client-id";
const KEYCHAIN_SERVICE: &str = "com.forbetterorworse.gitthreads";
const ACCOUNTS_DIR_NAME: &str = "accounts";
const ACTIVE_ACCOUNT_FILE_NAME: &str = "active-account";
#[cfg(debug_assertions)]
const MOCK_ACCOUNTS_DIR_NAME: &str = "accounts-mock";
#[cfg(debug_assertions)]
const MOCK_ACTIVE_ACCOUNT_FILE_NAME: &str = "active-account-mock";

/// Where the app looks for new versions.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UpdateEndpoint {
    /// Never looks. Debug builds, so an unbundled dev binary is never replaced.
    Off,
    /// The endpoint in `tauri.conf.json`.
    Release,
    /// Mock mode in a debug build: this loopback URL replaces the configured endpoint.
    Loopback(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Config {
    pub api_url: String,
    pub graphql_url: String,
    /// Base URL for the device flow (`/login/device/code`, `/login/oauth/access_token`).
    /// `Authorization` is never sent here.
    pub oauth_url: String,
    pub oauth_client_id: String,
    pub mock_mode: bool,
    pub keychain_service: String,
    /// Directory under the app data directory that holds one folder per account.
    pub accounts_dir_name: String,
    /// File under the app data directory that names the signed-in account.
    pub active_account_file_name: String,
    pub update_endpoint: UpdateEndpoint,
    /// GitHub's changelog RSS feed. Fetched without `Authorization`.
    pub changelog_feed_url: String,
    /// GitHub's blog RSS feed. Fetched without `Authorization`.
    pub blog_feed_url: String,
    /// GitHub's public status summary. Fetched without `Authorization`.
    pub github_status_url: String,
}

impl Config {
    fn live() -> Self {
        Self {
            api_url: DEFAULT_API_URL.to_owned(),
            graphql_url: DEFAULT_GRAPHQL_URL.to_owned(),
            oauth_url: DEFAULT_OAUTH_URL.to_owned(),
            oauth_client_id: OAUTH_CLIENT_ID.to_owned(),
            mock_mode: false,
            keychain_service: KEYCHAIN_SERVICE.to_owned(),
            accounts_dir_name: ACCOUNTS_DIR_NAME.to_owned(),
            active_account_file_name: ACTIVE_ACCOUNT_FILE_NAME.to_owned(),
            update_endpoint: if cfg!(debug_assertions) {
                UpdateEndpoint::Off
            } else {
                UpdateEndpoint::Release
            },
            changelog_feed_url: CHANGELOG_FEED_URL.to_owned(),
            blog_feed_url: BLOG_FEED_URL.to_owned(),
            github_status_url: GITHUB_STATUS_URL.to_owned(),
        }
    }

    pub fn from_env() -> Self {
        Self::from_vars(|name| std::env::var(name).ok())
    }

    /// Debug builds read the mock overrides. Release builds ignore `get` entirely.
    #[cfg(debug_assertions)]
    pub fn from_vars(get: impl Fn(&str) -> Option<String>) -> Self {
        let mut config = Self::live();
        if get("GITTHREADS_MOCK").as_deref() != Some("1") {
            return config;
        }
        config.mock_mode = true;
        config.accounts_dir_name = MOCK_ACCOUNTS_DIR_NAME.to_owned();
        config.active_account_file_name = MOCK_ACTIVE_ACCOUNT_FILE_NAME.to_owned();
        config.oauth_client_id = MOCK_OAUTH_CLIENT_ID.to_owned();
        config.changelog_feed_url = get("GITTHREADS_CHANGELOG_URL")
            .filter(|url| is_loopback(url))
            .unwrap_or_else(|| MOCK_CHANGELOG_FEED_URL.to_owned());
        config.blog_feed_url = get("GITTHREADS_BLOG_URL")
            .filter(|url| is_loopback(url))
            .unwrap_or_else(|| MOCK_BLOG_FEED_URL.to_owned());
        config.github_status_url = get("GITTHREADS_STATUS_URL")
            .filter(|url| is_loopback(url))
            .unwrap_or_else(|| MOCK_GITHUB_STATUS_URL.to_owned());
        if let Some(url) = get("GITTHREADS_API_URL").filter(|url| is_loopback(url)) {
            config.api_url = url;
        }
        if let Some(url) = get("GITTHREADS_GRAPHQL_URL").filter(|url| is_loopback(url)) {
            config.graphql_url = url;
        }
        if let Some(url) = get("GITTHREADS_OAUTH_URL").filter(|url| is_loopback(url)) {
            config.oauth_url = url;
        }
        if let Some(url) = get("GITTHREADS_UPDATE_URL").filter(|url| is_loopback(url)) {
            config.update_endpoint = UpdateEndpoint::Loopback(url);
        }
        config
    }

    #[cfg(not(debug_assertions))]
    pub fn from_vars(_get: impl Fn(&str) -> Option<String>) -> Self {
        Self::live()
    }
}

/// The app data directory for a process started without Tauri (`--mcp`). It matches Tauri's
/// `app_data_dir()`.
pub fn standalone_data_dir() -> Option<PathBuf> {
    Some(dirs::data_dir()?.join(APP_IDENTIFIER))
}

#[cfg(debug_assertions)]
fn is_loopback(raw: &str) -> bool {
    Url::parse(raw).is_ok_and(|url| {
        matches!(url.scheme(), "http" | "https")
            && matches!(url.host_str(), Some("127.0.0.1" | "localhost"))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vars<'a>(pairs: &'a [(&'a str, &'a str)]) -> impl Fn(&str) -> Option<String> + 'a {
        move |name| {
            pairs
                .iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| (*value).to_owned())
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn should_resolve_the_standalone_dir_like_tauri_app_data_dir() {
        let dir = standalone_data_dir().unwrap();
        assert!(dir.ends_with("Application Support/com.forbetterorworse.gitthreads"));
    }

    #[test]
    fn should_match_the_identifier_in_tauri_conf() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(conf["identifier"], APP_IDENTIFIER);
    }

    #[cfg(debug_assertions)]
    #[test]
    fn should_keep_defaults_when_override_is_set_without_mock_flag() {
        let config = Config::from_vars(vars(&[
            ("GITTHREADS_API_URL", "http://127.0.0.1:4010"),
            ("GITTHREADS_GRAPHQL_URL", "http://127.0.0.1:4010/graphql"),
            ("GITTHREADS_OAUTH_URL", "http://127.0.0.1:4010"),
        ]));
        assert_eq!(config, Config::live());
    }

    #[cfg(debug_assertions)]
    #[test]
    fn should_keep_defaults_when_mock_flag_is_not_one() {
        let config = Config::from_vars(vars(&[
            ("GITTHREADS_MOCK", "true"),
            ("GITTHREADS_API_URL", "http://127.0.0.1:4010"),
        ]));
        assert_eq!(config, Config::live());
    }

    #[cfg(debug_assertions)]
    #[test]
    fn should_keep_default_urls_for_non_loopback_hosts() {
        let config = Config::from_vars(vars(&[
            ("GITTHREADS_MOCK", "1"),
            ("GITTHREADS_API_URL", "https://evil.example.com"),
            (
                "GITTHREADS_GRAPHQL_URL",
                "http://127.0.0.1.evil.example.com/graphql",
            ),
            (
                "GITTHREADS_OAUTH_URL",
                "https://github.com.evil.example.com",
            ),
        ]));
        assert!(config.mock_mode);
        assert_eq!(config.api_url, "https://api.github.com");
        assert_eq!(config.graphql_url, "https://api.github.com/graphql");
        assert_eq!(config.oauth_url, "https://github.com");
    }

    #[cfg(debug_assertions)]
    #[test]
    fn should_reject_loopback_lookalikes_and_unparseable_urls() {
        let config = Config::from_vars(vars(&[
            ("GITTHREADS_MOCK", "1"),
            ("GITTHREADS_API_URL", "http://127.0.0.1@evil.example.com"),
            ("GITTHREADS_GRAPHQL_URL", "not a url"),
        ]));
        assert_eq!(config.api_url, "https://api.github.com");
        assert_eq!(config.graphql_url, "https://api.github.com/graphql");
    }

    #[cfg(debug_assertions)]
    #[test]
    fn should_apply_loopback_overrides_in_mock_mode() {
        let config = Config::from_vars(vars(&[
            ("GITTHREADS_MOCK", "1"),
            ("GITTHREADS_API_URL", "http://127.0.0.1:4010"),
            ("GITTHREADS_GRAPHQL_URL", "http://localhost:4010/graphql"),
            ("GITTHREADS_OAUTH_URL", "http://127.0.0.1:4010"),
        ]));
        assert!(config.mock_mode);
        assert_eq!(config.api_url, "http://127.0.0.1:4010");
        assert_eq!(config.graphql_url, "http://localhost:4010/graphql");
        assert_eq!(config.oauth_url, "http://127.0.0.1:4010");
        assert_eq!(config.oauth_client_id, "mock-client-id");
        assert_eq!(config.accounts_dir_name, "accounts-mock");
        assert_eq!(config.active_account_file_name, "active-account-mock");
    }

    #[cfg(debug_assertions)]
    #[test]
    fn should_not_check_for_versions_in_debug_builds_by_default() {
        assert_eq!(
            Config::from_vars(vars(&[])).update_endpoint,
            UpdateEndpoint::Off
        );
        assert_eq!(
            Config::from_vars(vars(&[("GITTHREADS_MOCK", "1")])).update_endpoint,
            UpdateEndpoint::Off
        );
    }

    #[cfg(debug_assertions)]
    #[test]
    fn should_ignore_the_update_url_without_mock_mode() {
        let config = Config::from_vars(vars(&[(
            "GITTHREADS_UPDATE_URL",
            "http://127.0.0.1:4010/updates/latest.json",
        )]));
        assert_eq!(config.update_endpoint, UpdateEndpoint::Off);
    }

    #[cfg(debug_assertions)]
    #[test]
    fn should_ignore_a_non_loopback_update_url() {
        let config = Config::from_vars(vars(&[
            ("GITTHREADS_MOCK", "1"),
            (
                "GITTHREADS_UPDATE_URL",
                "https://evil.example.com/latest.json",
            ),
        ]));
        assert_eq!(config.update_endpoint, UpdateEndpoint::Off);
    }

    #[cfg(debug_assertions)]
    #[test]
    fn should_use_a_loopback_update_url_in_mock_mode() {
        let config = Config::from_vars(vars(&[
            ("GITTHREADS_MOCK", "1"),
            (
                "GITTHREADS_UPDATE_URL",
                "http://127.0.0.1:4010/updates/latest.json",
            ),
        ]));
        assert_eq!(
            config.update_endpoint,
            UpdateEndpoint::Loopback("http://127.0.0.1:4010/updates/latest.json".to_owned())
        );
    }

    #[cfg(debug_assertions)]
    #[test]
    fn should_pick_the_changelog_feed_url_by_mode_and_override() {
        let live = "https://blog.github.com/changelog/feed/";
        let mock = "http://127.0.0.1:4010/changelog/feed/";
        // (vars, expected feed URL)
        let cases: &[(&[(&str, &str)], &str)] = &[
            (&[], live),
            (
                &[("GITTHREADS_CHANGELOG_URL", "http://127.0.0.1:5000/feed/")],
                live,
            ),
            (&[("GITTHREADS_MOCK", "1")], mock),
            (
                &[
                    ("GITTHREADS_MOCK", "1"),
                    ("GITTHREADS_CHANGELOG_URL", "http://localhost:5000/feed/"),
                ],
                "http://localhost:5000/feed/",
            ),
            (
                &[
                    ("GITTHREADS_MOCK", "1"),
                    ("GITTHREADS_CHANGELOG_URL", "https://evil.example.com/feed/"),
                ],
                mock,
            ),
        ];
        for (pairs, expected) in cases {
            assert_eq!(
                Config::from_vars(vars(pairs)).changelog_feed_url,
                *expected,
                "{pairs:?}"
            );
        }
    }

    #[cfg(debug_assertions)]
    #[test]
    fn should_pick_the_blog_feed_url_by_mode_and_override() {
        let live = "https://blog.github.com/feed/";
        let mock = "http://127.0.0.1:4010/blog/feed/";
        // (vars, expected feed URL)
        let cases: &[(&[(&str, &str)], &str)] = &[
            (&[], live),
            (
                &[("GITTHREADS_BLOG_URL", "http://127.0.0.1:5000/feed/")],
                live,
            ),
            (&[("GITTHREADS_MOCK", "1")], mock),
            (
                &[
                    ("GITTHREADS_MOCK", "1"),
                    ("GITTHREADS_BLOG_URL", "http://localhost:5000/feed/"),
                ],
                "http://localhost:5000/feed/",
            ),
            (
                &[
                    ("GITTHREADS_MOCK", "1"),
                    ("GITTHREADS_BLOG_URL", "https://evil.example.com/feed/"),
                ],
                mock,
            ),
        ];
        for (pairs, expected) in cases {
            assert_eq!(
                Config::from_vars(vars(pairs)).blog_feed_url,
                *expected,
                "{pairs:?}"
            );
        }
    }

    #[cfg(debug_assertions)]
    #[test]
    fn should_pick_the_github_status_url_by_mode_and_override() {
        let live = "https://www.githubstatus.com/api/v2/summary.json";
        let mock = "http://127.0.0.1:4010/github-status/summary.json";
        // (vars, expected status URL)
        let cases: &[(&[(&str, &str)], &str)] = &[
            (&[], live),
            (
                &[(
                    "GITTHREADS_STATUS_URL",
                    "http://127.0.0.1:5000/summary.json",
                )],
                live,
            ),
            (&[("GITTHREADS_MOCK", "1")], mock),
            (
                &[
                    ("GITTHREADS_MOCK", "1"),
                    (
                        "GITTHREADS_STATUS_URL",
                        "http://localhost:5000/summary.json",
                    ),
                ],
                "http://localhost:5000/summary.json",
            ),
            (
                &[
                    ("GITTHREADS_MOCK", "1"),
                    (
                        "GITTHREADS_STATUS_URL",
                        "https://evil.example.com/summary.json",
                    ),
                ],
                mock,
            ),
        ];
        for (pairs, expected) in cases {
            assert_eq!(
                Config::from_vars(vars(pairs)).github_status_url,
                *expected,
                "{pairs:?}"
            );
        }
    }

    #[cfg(not(debug_assertions))]
    #[test]
    fn should_ignore_overrides_in_release_builds() {
        let config = Config::from_vars(vars(&[
            ("GITTHREADS_MOCK", "1"),
            ("GITTHREADS_API_URL", "http://127.0.0.1:4010"),
            ("GITTHREADS_GRAPHQL_URL", "http://127.0.0.1:4010/graphql"),
            ("GITTHREADS_OAUTH_URL", "http://127.0.0.1:4010"),
            (
                "GITTHREADS_UPDATE_URL",
                "http://127.0.0.1:4010/updates/latest.json",
            ),
            (
                "GITTHREADS_CHANGELOG_URL",
                "http://127.0.0.1:4010/changelog/feed/",
            ),
            ("GITTHREADS_BLOG_URL", "http://127.0.0.1:4010/blog/feed/"),
            (
                "GITTHREADS_STATUS_URL",
                "http://127.0.0.1:4010/github-status/summary.json",
            ),
        ]));
        assert_eq!(config.update_endpoint, UpdateEndpoint::Release);
        assert_eq!(
            config.changelog_feed_url,
            "https://blog.github.com/changelog/feed/"
        );
        assert_eq!(config.blog_feed_url, "https://blog.github.com/feed/");
        assert_eq!(
            config.github_status_url,
            "https://www.githubstatus.com/api/v2/summary.json"
        );
        assert_eq!(config.api_url, "https://api.github.com");
        assert_eq!(config.graphql_url, "https://api.github.com/graphql");
        assert_eq!(config.oauth_url, "https://github.com");
        assert_eq!(config.oauth_client_id, "Ov23liLracz0Zli8AKuG");
        assert!(!config.mock_mode);
        assert_eq!(config.accounts_dir_name, "accounts");
        assert_eq!(config.active_account_file_name, "active-account");
        assert_eq!(config.keychain_service, "com.forbetterorworse.gitthreads");
        assert_eq!(config, Config::live());
    }
}
