//! The status summary over HTTP. This client sends no credentials and follows no redirects.

use std::future::Future;
use std::pin::Pin;
use std::time::Duration;

use reqwest::redirect::Policy;
use reqwest::{Client, StatusCode};
use url::Url;

use crate::config::Config;

const TIMEOUT: Duration = Duration::from_secs(20);
const MAX_BODY_BYTES: usize = 1024 * 1024;

/// Why the summary could not be read. It never carries a response body.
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
    #[error("the status URL is not valid: {0}")]
    Url(#[from] url::ParseError),
    #[error("could not build the status client: {0}")]
    Client(#[from] reqwest::Error),
}

pub type SummaryFuture<'a> = Pin<Box<dyn Future<Output = Result<String, FetchError>> + Send + 'a>>;

/// Where the loop gets the summary body.
pub trait StatusSource: Send + Sync {
    fn summary(&self) -> SummaryFuture<'_>;
}

impl StatusSource for StatusClient {
    fn summary(&self) -> SummaryFuture<'_> {
        Box::pin(self.fetch())
    }
}

#[derive(Clone)]
pub struct StatusClient {
    client: Client,
    url: Url,
}

impl StatusClient {
    pub fn new(config: &Config, url: &str) -> Result<Self, BuildError> {
        let client = Client::builder()
            .https_only(!config.mock_mode)
            .timeout(TIMEOUT)
            .user_agent("GitThreads")
            .redirect(Policy::none())
            .build()?;
        Ok(Self {
            client,
            url: Url::parse(url)?,
        })
    }

    /// The summary body as text. A non-2xx answer is an error.
    pub async fn fetch(&self) -> Result<String, FetchError> {
        let mut response = self
            .client
            .get(self.url.clone())
            .send()
            .await
            .map_err(|error| FetchError::Network(error_kind(&error)))?;
        let status = response.status();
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
        String::from_utf8(body).map_err(|_| FetchError::NotText)
    }
}

fn error_kind(error: &reqwest::Error) -> &'static str {
    if error.is_timeout() {
        "timeout"
    } else if error.is_connect() {
        "connect"
    } else if error.is_body() || error.is_decode() {
        "body"
    } else {
        "other"
    }
}

#[cfg(test)]
mod tests {
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    use super::*;
    use crate::github::test_support::mock_config;

    async fn client_for(server: &MockServer) -> StatusClient {
        StatusClient::new(
            &mock_config(&server.uri()),
            &format!("{}/summary.json", server.uri()),
        )
        .unwrap()
    }

    async fn answer(server: &MockServer, response: ResponseTemplate) {
        Mock::given(method("GET"))
            .and(path("/summary.json"))
            .respond_with(response)
            .mount(server)
            .await;
    }

    #[tokio::test]
    async fn should_report_a_redirect_or_an_error_status_without_following_it() {
        for status in [302, 404, 503] {
            let server = MockServer::start().await;
            let elsewhere = format!("{}/elsewhere.json", server.uri());
            answer(
                &server,
                ResponseTemplate::new(status).insert_header("Location", elsewhere.as_str()),
            )
            .await;
            Mock::given(method("GET"))
                .and(path("/elsewhere.json"))
                .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
                .expect(0)
                .mount(&server)
                .await;

            let result = client_for(&server).await.fetch().await;

            assert!(
                matches!(result, Err(FetchError::Status(code)) if code.as_u16() == status),
                "{status}: {result:?}"
            );
        }
    }

    #[tokio::test]
    async fn should_read_a_body_up_to_one_megabyte_and_refuse_a_larger_one() {
        let cases = [(MAX_BODY_BYTES, true), (MAX_BODY_BYTES + 1, false)];
        for (size, accepted) in cases {
            let server = MockServer::start().await;
            answer(
                &server,
                ResponseTemplate::new(200).set_body_string("a".repeat(size)),
            )
            .await;

            let result = client_for(&server).await.fetch().await;

            if accepted {
                assert_eq!(result.unwrap().len(), size);
            } else {
                assert!(matches!(result, Err(FetchError::TooLarge)), "{result:?}");
            }
        }
    }
}
