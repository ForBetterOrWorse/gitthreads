//! GitHub's news feeds over HTTP. This client sends no credentials and follows redirects only
//! between GitHub's own blog hosts.

use std::future::Future;
use std::pin::Pin;
use std::time::Duration;

use reqwest::redirect::{Attempt, Policy};
use reqwest::{Client, StatusCode};
use url::Url;

use super::Source;
use crate::config::Config;

const TIMEOUT: Duration = Duration::from_secs(20);
const MAX_BODY_BYTES: usize = 2 * 1024 * 1024;
const MAX_REDIRECTS: usize = 3;
const REDIRECT_HOSTS: [&str; 2] = ["blog.github.com", "github.blog"];

/// Why a page could not be read. It never carries a response body.
#[derive(Debug, thiserror::Error)]
pub enum FetchError {
    #[error("the server answered {0}")]
    Status(StatusCode),
    #[error("the request failed ({0})")]
    Network(&'static str),
    #[error("the response was larger than {MAX_BODY_BYTES} bytes")]
    TooLarge,
    #[error("the response was not text")]
    NotText,
}

#[derive(Debug, thiserror::Error)]
pub enum BuildError {
    #[error("a news feed URL is not valid: {0}")]
    Url(#[from] url::ParseError),
    #[error("could not build the news client: {0}")]
    Client(#[from] reqwest::Error),
}

pub type PageFuture<'a> =
    Pin<Box<dyn Future<Output = Result<Option<String>, FetchError>> + Send + 'a>>;

/// Pages of the feed. `None` means the page is past the end of the feed.
pub trait PageSource: Send + Sync {
    fn page(&self, n: u32) -> PageFuture<'_>;
}

/// One page source per feed.
#[derive(Clone)]
pub struct Feeds<S> {
    pub changelog: S,
    pub blog: S,
}

impl<S> Feeds<S> {
    pub fn each(&self) -> [(Source, &S); 2] {
        [
            (Source::Changelog, &self.changelog),
            (Source::Blog, &self.blog),
        ]
    }
}

#[derive(Clone)]
pub struct FeedClient {
    client: Client,
    feed_url: Url,
}

impl FeedClient {
    pub fn feeds(config: &Config) -> Result<Feeds<Self>, BuildError> {
        let client = Client::builder()
            .https_only(!config.mock_mode)
            .timeout(TIMEOUT)
            .user_agent("GitThreads")
            .redirect(Policy::custom(follow_policy))
            .build()?;
        Ok(Feeds {
            changelog: Self {
                client: client.clone(),
                feed_url: Url::parse(&config.changelog_feed_url)?,
            },
            blog: Self {
                client,
                feed_url: Url::parse(&config.blog_feed_url)?,
            },
        })
    }

    async fn fetch(&self, n: u32) -> Result<Option<String>, FetchError> {
        let mut response = self
            .client
            .get(page_url(&self.feed_url, n))
            .send()
            .await
            .map_err(|error| FetchError::Network(error_kind(&error)))?;
        let status = response.status();
        if n > 1 && status == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        if !status.is_success() {
            return Err(FetchError::Status(status));
        }
        let mut body = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|error| FetchError::Network(error_kind(&error)))?
        {
            if body.len() + chunk.len() > MAX_BODY_BYTES {
                return Err(FetchError::TooLarge);
            }
            body.extend_from_slice(&chunk);
        }
        String::from_utf8(body)
            .map(Some)
            .map_err(|_| FetchError::NotText)
    }
}

impl PageSource for FeedClient {
    fn page(&self, n: u32) -> PageFuture<'_> {
        Box::pin(self.fetch(n))
    }
}

/// Page 1 is the feed URL as configured. Later pages add `paged=n`.
fn page_url(feed_url: &Url, n: u32) -> Url {
    let mut url = feed_url.clone();
    if n > 1 {
        url.query_pairs_mut().append_pair("paged", &n.to_string());
    }
    url
}

fn error_kind(error: &reqwest::Error) -> &'static str {
    if error.is_timeout() {
        "timeout"
    } else if error.is_connect() {
        "connect"
    } else if error.is_redirect() {
        "redirect"
    } else if error.is_body() || error.is_decode() {
        "body"
    } else {
        "other"
    }
}

fn follow_policy(attempt: Attempt) -> reqwest::redirect::Action {
    if attempt.previous().len() < MAX_REDIRECTS && may_follow(attempt.url()) {
        attempt.follow()
    } else {
        attempt.stop()
    }
}

fn may_follow(target: &Url) -> bool {
    target.scheme() == "https"
        && target
            .host_str()
            .is_some_and(|host| REDIRECT_HOSTS.contains(&host))
}

#[cfg(test)]
mod tests {
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    use super::*;
    use crate::github::test_support::mock_config;

    /// Fetches page 1 of the changelog feed from a server that gives `response`.
    async fn fetch_from(
        server: &MockServer,
        response: ResponseTemplate,
    ) -> Result<Option<String>, FetchError> {
        Mock::given(method("GET"))
            .and(path("/changelog/feed/"))
            .respond_with(response)
            .mount(server)
            .await;
        let feeds = FeedClient::feeds(&mock_config(&server.uri())).unwrap();
        feeds.changelog.fetch(1).await
    }

    #[tokio::test]
    async fn should_report_a_redirect_to_another_host_without_following_it() {
        let server = MockServer::start().await;
        let elsewhere = MockServer::start().await;
        Mock::given(method("GET"))
            .respond_with(ResponseTemplate::new(200).set_body_string("<rss/>"))
            .expect(0)
            .mount(&elsewhere)
            .await;

        let result = fetch_from(
            &server,
            ResponseTemplate::new(302).insert_header("Location", elsewhere.uri().as_str()),
        )
        .await;

        assert!(
            matches!(result, Err(FetchError::Status(StatusCode::FOUND))),
            "{result:?}"
        );
    }

    #[tokio::test]
    async fn should_read_a_body_up_to_two_megabytes_and_refuse_a_larger_one() {
        let cases = [(MAX_BODY_BYTES, true), (MAX_BODY_BYTES + 1, false)];
        for (size, accepted) in cases {
            let server = MockServer::start().await;

            let result = fetch_from(
                &server,
                ResponseTemplate::new(200).set_body_string("a".repeat(size)),
            )
            .await;

            if accepted {
                assert_eq!(result.unwrap().unwrap().len(), size);
            } else {
                assert!(matches!(result, Err(FetchError::TooLarge)), "{result:?}");
            }
        }
    }

    #[test]
    fn should_follow_redirects_only_to_github_blog_hosts_over_https() {
        let cases = [
            ("https://blog.github.com/changelog/feed/", true),
            ("https://github.blog/changelog/feed/", true),
            ("http://github.blog/changelog/feed/", false),
            ("https://evil.example/changelog/feed/", false),
            ("https://blog.github.com.evil.example/", false),
            ("https://evilgithub.blog/", false),
            ("https://github.blog.evil.example/", false),
            ("https://user@evil.example/@github.blog", false),
        ];
        for (url, expected) in cases {
            assert_eq!(may_follow(&Url::parse(url).unwrap()), expected, "{url}");
        }
    }

    #[test]
    fn should_add_the_page_number_only_after_page_one() {
        let feed = Url::parse("https://github.blog/changelog/feed/").unwrap();
        assert_eq!(page_url(&feed, 1), feed);
        assert_eq!(
            page_url(&feed, 3).as_str(),
            "https://github.blog/changelog/feed/?paged=3"
        );
    }
}
