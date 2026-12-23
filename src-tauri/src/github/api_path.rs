use url::form_urlencoded;

use super::GitHubClient;
use super::limits::RequestError;
use crate::dto::validate_bot_login;
use crate::links::is_safe_segment;

/// The path and query of one REST request. Only the constructors here build it, so a value put
/// into one is a plain path segment or percent-encoded in the query. A next page's path and query
/// come whole from GitHub's address.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct ApiPath(String);

impl ApiPath {
    /// A path written in the code, with no values in it.
    pub fn fixed(path: &'static str) -> Self {
        assert!(path.starts_with('/'), "an API path starts with a slash");
        Self(path.to_owned())
    }

    /// Fills each `{}` in `template` with the next of `values`. Refuses a value that is not one
    /// plain path segment.
    pub fn with_segments(template: &'static str, values: &[&str]) -> Result<Self, RequestError> {
        if !values.iter().all(|value| is_safe_segment(value)) {
            return Err(refused());
        }
        let mut parts = template.split("{}");
        assert_eq!(
            parts.clone().count(),
            values.len() + 1,
            "one value for each {{}} in {template}"
        );
        let mut path = parts.next().unwrap_or_default().to_owned();
        assert!(path.starts_with('/'), "an API path starts with a slash");
        for (value, part) in values.iter().zip(parts) {
            path.push_str(value);
            path.push_str(part);
        }
        Ok(Self(path))
    }

    /// Adds a percent-encoded query to a path that has none.
    pub fn with_query(self, pairs: &[(&'static str, &str)]) -> Self {
        let query = form_urlencoded::Serializer::new(String::new())
            .extend_pairs(pairs)
            .finish();
        Self(format!("{}?{query}", self.0))
    }

    /// The account of the bot with this login. GitHub names it `login[bot]`, and the brackets
    /// are not allowed in a segment.
    pub fn bot_account(login: &str) -> Result<Self, RequestError> {
        let login = validate_bot_login(login).map_err(|_| refused())?;
        Ok(Self(format!("/users/{login}%5Bbot%5D")))
    }

    /// The page a `Link` header names, moved to the configured API base.
    pub fn next_page(client: &GitHubClient, link: &str) -> Result<Self, RequestError> {
        let rebased = client.rebase_url(link)?;
        let path = rebased
            .strip_prefix(client.api_base())
            .expect("a rebased URL starts with the API base");
        Ok(Self(path.to_owned()))
    }

    pub(super) fn as_str(&self) -> &str {
        &self.0
    }
}

fn refused() -> RequestError {
    RequestError::Http {
        status: 0,
        message: "invalid request path".to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn should_build_a_path_only_from_safe_values() {
        let repo = |name: &str| ApiPath::with_segments("/repos/{}/{}/releases", &["o", name]);
        let cases = [
            (repo("my-repo_1.js"), Some("/repos/o/my-repo_1.js/releases")),
            (
                repo("r").map(|path| path.with_query(&[("branch", "fix/a b&c=d#e%f?..")])),
                Some("/repos/o/r/releases?branch=fix%2Fa+b%26c%3Dd%23e%25f%3F.."),
            ),
            (
                ApiPath::bot_account("dependabot"),
                Some("/users/dependabot%5Bbot%5D"),
            ),
            (repo(".."), None),
            (repo("."), None),
            (repo(""), None),
            (repo("a/b"), None),
            (repo("a?b"), None),
            (repo("a#b"), None),
            (repo("%2e%2e"), None),
            (ApiPath::bot_account("a/b"), None),
        ];
        for (built, expected) in cases {
            assert_eq!(
                built.as_ref().ok().map(ApiPath::as_str),
                expected,
                "{built:?}"
            );
        }
    }
}
