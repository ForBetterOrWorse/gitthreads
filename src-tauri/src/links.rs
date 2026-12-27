use url::Url;

use crate::dto::{CiRunOutcome, SubjectType};
use crate::error::AppError;

const GITHUB_PREFIX: &str = "https://github.com/";

pub fn validate_external_url(url: &str) -> Result<Url, AppError> {
    let parsed = Url::parse(url).map_err(|_| AppError::InvalidLink)?;
    match parsed.scheme() {
        "http" | "https" => Ok(parsed),
        _ => Err(AppError::InvalidLink),
    }
}

/// Whether an owner, repository name, or id is one plain path segment, so putting it in a request
/// path cannot reach another endpoint.
pub(crate) fn is_safe_segment(segment: &str) -> bool {
    !segment.is_empty()
        && segment != "."
        && segment != ".."
        && segment
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

/// `(owner, repo, kind, id)` from an API subject URL path `/repos/{o}/{r}/{kind}/{id}`.
fn parse_subject_path(subject_url: &str) -> Option<(String, String, String, String)> {
    let parsed = Url::parse(subject_url).ok()?;
    let segments: Vec<&str> = parsed.path_segments()?.collect();
    let [repos, owner, repo, kind, id] = segments.as_slice() else {
        return None;
    };
    if *repos != "repos"
        || ![owner, repo, kind, id]
            .into_iter()
            .all(|s| is_safe_segment(s))
    {
        return None;
    }
    Some((
        (*owner).to_owned(),
        (*repo).to_owned(),
        (*kind).to_owned(),
        (*id).to_owned(),
    ))
}

/// The id (last path segment) of an API subject URL `/repos/{o}/{r}/{kind}/{id}` whose `kind`
/// segment equals `kind`. Only the path is read, so the host is never used.
pub fn subject_id(subject_url: &str, kind: &str) -> Option<String> {
    let (_, _, found, id) = parse_subject_path(subject_url)?;
    (found == kind).then_some(id)
}

/// The github.com page for a thread, from stored fields only. A release, a security advisory,
/// or a deployment review request links to `subject_html_url` (stored when the app reads it from GitHub) when `is_github_url` accepts it,
/// else to the repo's list of them. A result that is not on `https://github.com/` is refused.
pub fn thread_html_url(
    repo_html_url: &str,
    subject_type: SubjectType,
    subject_url: Option<&str>,
    subject_number: Option<i64>,
    subject_html_url: Option<&str>,
) -> Result<String, AppError> {
    let repo = repo_html_url.trim_end_matches('/');
    let own_page = subject_html_url
        .filter(|stored| is_github_url(stored))
        .map(str::to_owned);
    let from_subject = || {
        let (owner, name, kind, id) = parse_subject_path(subject_url?)?;
        let page = match (subject_type, kind.as_str()) {
            (SubjectType::Issue, "issues") => "issues",
            (SubjectType::PullRequest, "pulls") => "pull",
            (SubjectType::Commit, "commits") => "commit",
            _ => return None,
        };
        Some(format!("{GITHUB_PREFIX}{owner}/{name}/{page}/{id}"))
    };
    let url = match subject_type {
        SubjectType::Issue | SubjectType::PullRequest | SubjectType::Commit => {
            let numbered = match (subject_type, subject_number) {
                (SubjectType::Issue, Some(n)) => Some(format!("{repo}/issues/{n}")),
                (SubjectType::PullRequest, Some(n)) => Some(format!("{repo}/pull/{n}")),
                _ => None,
            };
            from_subject()
                .or(numbered)
                .unwrap_or_else(|| repo.to_owned())
        }
        SubjectType::Release => own_page.unwrap_or_else(|| format!("{repo}/releases")),
        SubjectType::Discussion => match subject_number {
            Some(n) => format!("{repo}/discussions/{n}"),
            None => format!("{repo}/discussions"),
        },
        SubjectType::CheckSuite => format!("{repo}/actions"),
        // GitHub sends a WorkflowRun notification for a deployment waiting on review. It names no
        // run, so the page is the one the sync found, else the repo's waiting runs.
        SubjectType::WorkflowRun => {
            own_page.unwrap_or_else(|| format!("{repo}/actions?query=is%3Awaiting"))
        }
        SubjectType::RepositoryVulnerabilityAlert
        | SubjectType::RepositoryDependabotAlertsThread => format!("{repo}/security/dependabot"),
        SubjectType::RepositoryAdvisory => {
            own_page.unwrap_or_else(|| format!("{repo}/security/advisories"))
        }
        SubjectType::RepositoryInvitation | SubjectType::Other => repo.to_owned(),
    };
    require_github(url)
}

/// Whether `url` is an https link on github.com.
pub fn is_github_url(url: &str) -> bool {
    url.starts_with(GITHUB_PREFIX)
        && Url::parse(url).is_ok_and(|parsed| {
            parsed.scheme() == "https" && parsed.host_str() == Some("github.com")
        })
}

/// `url` when `is_github_url` accepts it, else `ForeignLink`. Every link built from stored
/// or third-party data passes through this or `is_github_url` before it reaches the webview.
pub fn require_github(url: String) -> Result<String, AppError> {
    if is_github_url(&url) {
        Ok(url)
    } else {
        Err(AppError::ForeignLink)
    }
}

/// One issue, pull request, or discussion, as a search query names it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ItemRef {
    pub owner: String,
    pub repo: String,
    pub number: i64,
    /// Whether the query is a discussion link, the one form that says so.
    pub is_discussion: bool,
}

impl ItemRef {
    /// `owner/repo#123`.
    pub fn label(&self) -> String {
        format!("{}/{}#{}", self.owner, self.repo, self.number)
    }

    /// The item's GitHub page. GitHub redirects an `issues` page to the pull request of that
    /// number.
    pub fn url(&self) -> Result<String, AppError> {
        let page = if self.is_discussion {
            "discussions"
        } else {
            "issues"
        };
        require_github(format!(
            "{GITHUB_PREFIX}{}/{}/{page}/{}",
            self.owner, self.repo, self.number
        ))
    }
}

/// An issue or pull request number written in digits only.
pub(crate) fn parse_number(digits: &str) -> Option<i64> {
    digits
        .bytes()
        .all(|b| b.is_ascii_digit())
        .then(|| digits.parse().ok())
        .flatten()
}

/// The item `query` names, as `owner/repo#123` or as its github.com link with any suffix, query,
/// or fragment. `None` for anything else, which is searched as text.
pub fn parse_item(query: &str) -> Option<ItemRef> {
    if query.contains(char::is_whitespace) {
        return None;
    }
    let item = |owner: &str, repo: &str, number: &str, is_discussion| {
        if !is_safe_segment(owner) || !is_safe_segment(repo) {
            return None;
        }
        Some(ItemRef {
            owner: owner.to_owned(),
            repo: repo.to_owned(),
            number: parse_number(number)?,
            is_discussion,
        })
    };
    if is_github_url(query) {
        let url = Url::parse(query).ok()?;
        let mut segments = url.path_segments()?;
        let (owner, repo) = (segments.next()?, segments.next()?);
        let (kind, number) = (segments.next()?, segments.next()?);
        return matches!(kind, "issues" | "pull" | "discussions")
            .then(|| item(owner, repo, number, kind == "discussions"))
            .flatten();
    }
    let (repo_full_name, number) = query.split_once('#')?;
    let (owner, repo) = repo_full_name.split_once('/')?;
    item(owner, repo, number, false)
}

/// GitHub's search of issues and pull requests for `text`.
pub fn issue_search_url(text: &str) -> Result<String, AppError> {
    let mut url =
        Url::parse(&format!("{GITHUB_PREFIX}search")).map_err(|_| AppError::ForeignLink)?;
    url.query_pairs_mut()
        .append_pair("q", text)
        .append_pair("type", "issues");
    require_github(url.into())
}

/// The repo's Actions page filtered to `branch` and `outcome`. GitHub's run search takes the run
/// conclusion as its `is:` filter. Used when a CI notification cannot be tied to one run.
pub fn runs_url(
    repo_html_url: &str,
    branch: &str,
    outcome: CiRunOutcome,
) -> Result<String, AppError> {
    let mut url = Url::parse(&format!("{}/actions", repo_html_url.trim_end_matches('/')))
        .map_err(|_| AppError::ForeignLink)?;
    url.query_pairs_mut().append_pair(
        "query",
        &format!("branch:{branch} is:{}", outcome.github_value()),
    );
    require_github(url.into())
}

const FRAGMENT_PREFIXES: [&str; 4] = [
    "issuecomment-",
    "pullrequestreview-",
    "discussion_r",
    "discussioncomment-",
];

/// The anchor of a comment URL from GitHub (`#issuecomment-123`, `#pullrequestreview-123`,
/// `#discussion_r123`, `#discussioncomment-123`), without the `#`. Any other fragment, or none,
/// gives `None`, so a stored fragment always has a known shape.
pub fn event_fragment(url: &str) -> Option<String> {
    let parsed = Url::parse(url).ok()?;
    let fragment = parsed.fragment()?;
    FRAGMENT_PREFIXES
        .iter()
        .filter_map(|prefix| fragment.strip_prefix(prefix))
        .any(|digits| !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()))
        .then(|| fragment.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn should_encode_the_branch_in_the_runs_url() {
        let cases = [
            (
                "feat/login-form",
                "https://github.com/o/r/actions?query=branch%3Afeat%2Flogin-form+is%3Afailure",
            ),
            (
                "fix/a&b#c%d",
                "https://github.com/o/r/actions?query=branch%3Afix%2Fa%26b%23c%25d+is%3Afailure",
            ),
        ];
        for (branch, expected) in cases {
            let url = runs_url("https://github.com/o/r", branch, CiRunOutcome::Failure).unwrap();
            assert_eq!(url, expected);
            assert_eq!(require_github(url.clone()).unwrap(), url);
        }
    }

    #[test]
    fn should_filter_the_runs_url_by_outcome() {
        let cases = [
            (CiRunOutcome::Success, "branch%3Amain+is%3Asuccess"),
            (CiRunOutcome::Failure, "branch%3Amain+is%3Afailure"),
            (CiRunOutcome::Cancelled, "branch%3Amain+is%3Acancelled"),
            (CiRunOutcome::Skipped, "branch%3Amain+is%3Askipped"),
            (
                CiRunOutcome::StartupFailure,
                "branch%3Amain+is%3Astartup_failure",
            ),
        ];
        for (outcome, query) in cases {
            assert_eq!(
                runs_url("https://github.com/o/r", "main", outcome).unwrap(),
                format!("https://github.com/o/r/actions?query={query}"),
                "{outcome:?}"
            );
        }
    }

    #[test]
    fn should_refuse_a_runs_url_off_github() {
        for repo in ["https://evil.example/o/r", "http://github.com/o/r"] {
            assert!(
                matches!(
                    runs_url(repo, "main", CiRunOutcome::Failure),
                    Err(AppError::ForeignLink)
                ),
                "{repo}"
            );
        }
    }

    #[test]
    fn should_accept_the_four_comment_fragment_shapes() {
        for fragment in [
            "issuecomment-987",
            "pullrequestreview-12",
            "discussion_r345",
            "discussioncomment-6789",
        ] {
            let url = format!("https://github.com/o/r/issues/7#{fragment}");
            assert_eq!(event_fragment(&url), Some(fragment.to_owned()), "{url}");
        }
    }

    #[test]
    fn should_reject_urls_without_a_known_fragment() {
        for url in [
            "https://github.com/o/r/issues/7",
            "https://github.com/o/r/issues/7#",
            "https://github.com/o/r/issues/7#issuecomment-",
            "https://github.com/o/r/issues/7#top",
            "https://github.com/o/r/issues/7#issuecomment-1x",
            "https://github.com/o/r/issues/7#discussion_r",
            "not a url#issuecomment-1",
        ] {
            assert_eq!(event_fragment(url), None, "{url}");
        }
    }

    #[test]
    fn should_refuse_non_http_schemes() {
        for url in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,x",
            "gitthreads://x",
        ] {
            assert!(validate_external_url(url).is_err(), "{url} was accepted");
        }
    }

    #[test]
    fn should_accept_https_url() {
        let url = "https://github.com/settings/tokens/new?scopes=notifications,read:org,repo&description=GitThreads";
        assert_eq!(validate_external_url(url).unwrap().as_str(), url);
        assert!(validate_external_url("http://example.com").is_ok());
    }

    const REPO: &str = "https://github.com/o/r";
    const API: &str = "https://api.github.com/repos/o/r";

    #[test]
    fn should_map_each_subject_type_to_its_github_page() {
        let cases: [(SubjectType, Option<String>, Option<i64>, &str); 19] = [
            (
                SubjectType::Issue,
                Some(format!("{API}/issues/12")),
                Some(12),
                "https://github.com/o/r/issues/12",
            ),
            (
                SubjectType::PullRequest,
                Some(format!("{API}/pulls/7")),
                Some(7),
                "https://github.com/o/r/pull/7",
            ),
            (
                SubjectType::Commit,
                Some(format!("{API}/commits/abc123")),
                None,
                "https://github.com/o/r/commit/abc123",
            ),
            (
                SubjectType::Issue,
                None,
                Some(5),
                "https://github.com/o/r/issues/5",
            ),
            (SubjectType::PullRequest, None, None, REPO),
            (
                SubjectType::Issue,
                Some(format!("{API}/issues/../../x")),
                None,
                REPO,
            ),
            (
                SubjectType::Release,
                Some(format!("{API}/releases/9")),
                None,
                "https://github.com/o/r/releases",
            ),
            (
                SubjectType::Discussion,
                None,
                Some(3),
                "https://github.com/o/r/discussions/3",
            ),
            (
                SubjectType::Discussion,
                None,
                None,
                "https://github.com/o/r/discussions",
            ),
            (
                SubjectType::CheckSuite,
                None,
                None,
                "https://github.com/o/r/actions",
            ),
            (
                SubjectType::WorkflowRun,
                None,
                None,
                "https://github.com/o/r/actions?query=is%3Awaiting",
            ),
            (
                SubjectType::RepositoryVulnerabilityAlert,
                None,
                None,
                "https://github.com/o/r/security/dependabot",
            ),
            (
                SubjectType::RepositoryDependabotAlertsThread,
                None,
                None,
                "https://github.com/o/r/security/dependabot",
            ),
            (
                SubjectType::RepositoryAdvisory,
                None,
                None,
                "https://github.com/o/r/security/advisories",
            ),
            (SubjectType::RepositoryInvitation, None, None, REPO),
            (SubjectType::Other, None, None, REPO),
            (SubjectType::Issue, Some("not a url".to_owned()), None, REPO),
            (
                SubjectType::Issue,
                Some(format!("{API}/pulls/7")),
                None,
                REPO,
            ),
            (
                SubjectType::Commit,
                Some(format!("{API}/commits/abc?x=1")),
                None,
                "https://github.com/o/r/commit/abc",
            ),
        ];
        for (kind, subject_url, number, expected) in cases {
            let url = thread_html_url(REPO, kind, subject_url.as_deref(), number, None).unwrap();
            assert_eq!(url, expected, "{kind:?} {subject_url:?}");
        }
    }

    #[test]
    fn should_link_a_release_to_its_stored_url_when_it_is_on_github() {
        let cases: [(Option<&str>, &str); 5] = [
            (
                Some("https://github.com/o/r/releases/tag/v1.0"),
                "https://github.com/o/r/releases/tag/v1.0",
            ),
            (None, "https://github.com/o/r/releases"),
            (Some(""), "https://github.com/o/r/releases"),
            (
                Some("https://evil.example/o/r/releases/tag/v1"),
                "https://github.com/o/r/releases",
            ),
            (
                Some("http://github.com/o/r/releases/tag/v1"),
                "https://github.com/o/r/releases",
            ),
        ];
        for (stored, expected) in cases {
            let url = thread_html_url(
                REPO,
                SubjectType::Release,
                Some(&format!("{API}/releases/9")),
                None,
                stored,
            )
            .unwrap();
            assert_eq!(url, expected, "{stored:?}");
        }
    }

    #[test]
    fn should_link_a_notification_that_names_no_page_to_its_stored_one() {
        let cases = [
            (
                SubjectType::RepositoryAdvisory,
                "https://github.com/o/r/security/advisories/GHSA-xc3f-9p2m-q7wr",
            ),
            (
                SubjectType::WorkflowRun,
                "https://github.com/o/r/actions/runs/7",
            ),
        ];
        for (kind, page) in cases {
            assert_eq!(
                thread_html_url(REPO, kind, None, None, Some(page)).unwrap(),
                page
            );
        }
    }

    #[test]
    fn should_read_the_id_of_a_subject_url_by_kind() {
        assert_eq!(
            subject_id(&format!("{API}/commits/abc123"), "commits").as_deref(),
            Some("abc123")
        );
        assert_eq!(subject_id(&format!("{API}/releases/9"), "commits"), None);
        assert_eq!(subject_id("not a url", "commits"), None);
    }

    #[test]
    fn should_refuse_a_result_outside_github() {
        for repo in [
            "https://evil.example/o/r",
            "http://github.com/o/r",
            "https://github.com.evil.example/o/r",
            "https://github.com@evil.example/o/r",
            "javascript:alert(1)",
        ] {
            for kind in [
                SubjectType::Other,
                SubjectType::Release,
                SubjectType::Discussion,
            ] {
                assert!(
                    matches!(
                        thread_html_url(repo, kind, None, Some(1), None),
                        Err(AppError::ForeignLink)
                    ),
                    "{repo} {kind:?}"
                );
            }
        }
    }
}
