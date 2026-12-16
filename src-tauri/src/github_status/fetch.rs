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
