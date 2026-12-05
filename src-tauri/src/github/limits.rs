use std::sync::Mutex;

use chrono::{DateTime, Duration, Utc};
use reqwest::header::HeaderMap;

const FALLBACK_BACKOFF_SECONDS: i64 = 60;

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum RequestError {
    #[error("offline")]
    Offline,
    #[error("rate limited until {resume_at}")]
    RateLimited { resume_at: DateTime<Utc> },
    #[error("unauthorized")]
    Unauthorized,
    #[error("not found")]
    NotFound,
    #[error("forbidden: {0}")]
    Forbidden(String),
    #[error("HTTP {status}: {message}")]
    Http { status: u16, message: String },
    #[error("GraphQL errors: {}", .0.join("; "))]
    GraphQl(Vec<String>),
}

impl RequestError {
    /// A failure that the same request can get past on a second try: no answer in time, a GitHub
    /// server error, or an untyped GraphQL error, which is how GitHub reports a query that timed
    /// out on its side.
    pub fn is_transient(&self) -> bool {
        match self {
            Self::Offline | Self::GraphQl(_) => true,
            Self::Http { status, .. } => *status >= 500,
            Self::RateLimited { .. } | Self::Unauthorized | Self::NotFound | Self::Forbidden(_) => {
                false
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Api {
    Rest,
    GraphQl,
}

#[derive(Debug, Default)]
struct ResumeTimes {
    rest: Option<DateTime<Utc>>,
    graphql: Option<DateTime<Utc>>,
}

impl ResumeTimes {
    fn slot(&mut self, api: Api) -> &mut Option<DateTime<Utc>> {
        match api {
            Api::Rest => &mut self.rest,
            Api::GraphQl => &mut self.graphql,
        }
    }
}

/// The latest resume time GitHub gave for each API. Requests to an API wait until its time. A
/// secondary limit (an answer with `retry-after`) applies to the whole integration, so it blocks
/// both APIs.
#[derive(Debug, Default)]
pub struct RateLimitGate {
    resume: Mutex<ResumeTimes>,
}

impl RateLimitGate {
    /// The time `api` may be used again, or `None` when it may be used now.
    pub fn blocked_until(&self, api: Api, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
        let mut resume = self
            .resume
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        (*resume.slot(api)).filter(|resume_at| *resume_at > now)
    }

    /// Stores the resume time of a `RateLimited` answer, keeping the later time. Other errors are
    /// ignored. `headers` are the answer's headers.
    pub fn note(&self, api: Api, error: &RequestError, headers: &HeaderMap) {
        let RequestError::RateLimited { resume_at } = error else {
            return;
        };
        let apis: &[Api] = if headers.contains_key("retry-after") {
            &[Api::Rest, Api::GraphQl]
        } else {
            &[api]
        };
        let mut resume = self
            .resume
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        for api in apis {
            let slot = resume.slot(*api);
            *slot = Some(slot.map_or(*resume_at, |current| current.max(*resume_at)));
        }
    }
}

fn header_i64(headers: &HeaderMap, name: &str) -> Option<i64> {
    headers.get(name)?.to_str().ok()?.trim().parse().ok()
}

/// The time to resume from GitHub's explicit signals: `retry-after`, then
/// `x-ratelimit-remaining: 0` with a future `x-ratelimit-reset`.
pub fn explicit_resume_at(headers: &HeaderMap, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
    if let Some(seconds) = header_i64(headers, "retry-after") {
        return Some(now + Duration::seconds(seconds.max(0)));
    }
    if header_i64(headers, "x-ratelimit-remaining") == Some(0) {
        let reset = DateTime::from_timestamp(header_i64(headers, "x-ratelimit-reset")?, 0)?;
        if reset > now {
            return Some(reset);
        }
    }
    None
}

pub fn fallback_resume_at(now: DateTime<Utc>) -> DateTime<Utc> {
    now + Duration::seconds(FALLBACK_BACKOFF_SECONDS)
}

fn mentions_rate_limit(message: &str) -> bool {
    message.to_ascii_lowercase().contains("rate limit")
}

/// Maps an HTTP status to a `RequestError`. `message` is the `message` field of the response body, if any.
/// Returns `None` for statuses below 400.
pub fn classify(
    status: u16,
    headers: &HeaderMap,
    now: DateTime<Utc>,
    message: &str,
) -> Option<RequestError> {
    match status {
        401 => Some(RequestError::Unauthorized),
        404 => Some(RequestError::NotFound),
        403 | 429 => {
            if let Some(resume_at) = explicit_resume_at(headers, now) {
                Some(RequestError::RateLimited { resume_at })
            } else if status == 429 || mentions_rate_limit(message) {
                Some(RequestError::RateLimited {
                    resume_at: fallback_resume_at(now),
                })
            } else {
                Some(RequestError::Forbidden(message.to_owned()))
            }
        }
        400.. => Some(RequestError::Http {
            status,
            message: if message.is_empty() {
                format!("HTTP {status}")
            } else {
                message.to_owned()
            },
        }),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::header::HeaderValue;

    fn now() -> DateTime<Utc> {
        DateTime::from_timestamp(1_800_000_000, 0).unwrap()
    }

    fn headers(pairs: &[(&'static str, &str)]) -> HeaderMap {
        let mut map = HeaderMap::new();
        for (name, value) in pairs {
            map.insert(*name, HeaderValue::from_str(value).unwrap());
        }
        map
    }

    fn rate_limited(resume_at: DateTime<Utc>) -> RequestError {
        RequestError::RateLimited { resume_at }
    }

    #[test]
    fn should_send_again_once_the_resume_time_has_passed() {
        let gate = RateLimitGate::default();
        let resume_at = now() + Duration::seconds(60);
        gate.note(Api::Rest, &rate_limited(resume_at), &HeaderMap::new());

        assert_eq!(gate.blocked_until(Api::Rest, now()), Some(resume_at));
        assert_eq!(gate.blocked_until(Api::Rest, resume_at), None);
    }

    #[test]
    fn should_keep_the_later_resume_time() {
        let gate = RateLimitGate::default();
        let later = now() + Duration::seconds(600);
        let earlier = now() + Duration::seconds(60);
        gate.note(Api::Rest, &rate_limited(later), &HeaderMap::new());
        gate.note(Api::Rest, &rate_limited(earlier), &HeaderMap::new());

        assert_eq!(gate.blocked_until(Api::Rest, now()), Some(later));
    }

    #[test]
    fn should_pass_through_success_and_not_modified() {
        assert_eq!(classify(200, &HeaderMap::new(), now(), ""), None);
        assert_eq!(classify(304, &HeaderMap::new(), now(), ""), None);
    }

    #[test]
    fn should_resume_after_retry_after_seconds() {
        let result = classify(403, &headers(&[("retry-after", "30")]), now(), "x");
        assert_eq!(
            result,
            Some(RequestError::RateLimited {
                resume_at: now() + Duration::seconds(30)
            })
        );
    }

    #[test]
    fn should_resume_at_reset_when_remaining_is_zero() {
        let reset = now().timestamp() + 600;
        let result = classify(
            403,
            &headers(&[
                ("x-ratelimit-remaining", "0"),
                ("x-ratelimit-reset", &reset.to_string()),
            ]),
            now(),
            "",
        );
        assert_eq!(
            result,
            Some(RequestError::RateLimited {
                resume_at: DateTime::from_timestamp(reset, 0).unwrap()
            })
        );
    }

    #[test]
    fn should_prefer_retry_after_over_reset() {
        let result = classify(
            429,
            &headers(&[
                ("retry-after", "10"),
                ("x-ratelimit-remaining", "0"),
                ("x-ratelimit-reset", "1900000000"),
            ]),
            now(),
            "",
        );
        assert_eq!(
            result,
            Some(RequestError::RateLimited {
                resume_at: now() + Duration::seconds(10)
            })
        );
    }

    #[test]
    fn should_back_off_sixty_seconds_for_429_without_headers() {
        let result = classify(429, &HeaderMap::new(), now(), "");
        assert_eq!(
            result,
            Some(RequestError::RateLimited {
                resume_at: now() + Duration::seconds(60)
            })
        );
    }

    #[test]
    fn should_back_off_sixty_seconds_for_403_secondary_limit_message() {
        let result = classify(
            403,
            &HeaderMap::new(),
            now(),
            "You have exceeded a secondary rate limit.",
        );
        assert_eq!(
            result,
            Some(RequestError::RateLimited {
                resume_at: now() + Duration::seconds(60)
            })
        );
    }

    #[test]
    fn should_back_off_when_reset_is_in_the_past() {
        let result = classify(
            403,
            &headers(&[
                ("x-ratelimit-remaining", "0"),
                ("x-ratelimit-reset", "1700000000"),
            ]),
            now(),
            "API rate limit exceeded",
        );
        assert_eq!(
            result,
            Some(RequestError::RateLimited {
                resume_at: now() + Duration::seconds(60)
            })
        );
    }

    #[test]
    fn should_report_forbidden_when_not_rate_limited() {
        let result = classify(
            403,
            &headers(&[("x-ratelimit-remaining", "4000")]),
            now(),
            "Resource not accessible",
        );
        assert_eq!(
            result,
            Some(RequestError::Forbidden(
                "Resource not accessible".to_owned()
            ))
        );
    }

    #[test]
    fn should_map_401_and_404() {
        assert_eq!(
            classify(401, &HeaderMap::new(), now(), ""),
            Some(RequestError::Unauthorized)
        );
        assert_eq!(
            classify(404, &HeaderMap::new(), now(), ""),
            Some(RequestError::NotFound)
        );
    }

    #[test]
    fn should_map_other_errors_to_http() {
        assert_eq!(
            classify(502, &HeaderMap::new(), now(), ""),
            Some(RequestError::Http {
                status: 502,
                message: "HTTP 502".to_owned()
            })
        );
        assert_eq!(
            classify(422, &HeaderMap::new(), now(), "Validation Failed"),
            Some(RequestError::Http {
                status: 422,
                message: "Validation Failed".to_owned()
            })
        );
    }
}
