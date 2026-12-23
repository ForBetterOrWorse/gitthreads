use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::sync::Mutex;

use jiff::{SignedDuration, Timestamp};
use reqwest::header::HeaderMap;
use tokio::sync::watch;

use crate::diagnostics::event::{FailureKind, GqlErrorType, OfflineCause, RateLimitResource};
use crate::diagnostics::{DiagEvent, record};

const FALLBACK_BACKOFF_SECONDS: i64 = 60;

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum RequestError {
    #[error("offline")]
    Offline(OfflineCause),
    #[error("rate limited until {resume_at}")]
    RateLimited { resume_at: Timestamp },
    #[error("unauthorized")]
    Unauthorized,
    #[error("not found")]
    NotFound,
    #[error("forbidden: {0}")]
    Forbidden(String),
    #[error("HTTP {status}: {message}")]
    Http { status: u16, message: String },
    /// GitHub's GraphQL `errors`. `error_type` and `line` come from the one error that classifies
    /// the response; `line` is its first location in the query text.
    #[error("GraphQL errors: {}", messages.join("; "))]
    GraphQl {
        messages: Vec<String>,
        error_type: GqlErrorType,
        line: Option<u32>,
    },
}

impl RequestError {
    /// The failure's class for the diagnostic log. Never reads GitHub's message.
    pub fn kind(&self) -> FailureKind {
        match self {
            Self::Offline(_) => FailureKind::Offline,
            Self::RateLimited { .. } => FailureKind::RateLimited,
            Self::Unauthorized => FailureKind::Unauthorized,
            Self::NotFound => FailureKind::NotFound,
            Self::Forbidden(_) => FailureKind::Forbidden,
            Self::GraphQl { .. } => FailureKind::GraphqlError,
            // A 200 whose body could not be decoded.
            Self::Http { status: 200, .. } => FailureKind::BadBody,
            // A transport failure that is neither a connect failure nor a timeout.
            Self::Http { status: 0, .. } => FailureKind::Other,
            Self::Http {
                status: 500..=599, ..
            } => FailureKind::ServerError,
            Self::Http {
                status: 400..=499, ..
            } => FailureKind::ClientError,
            Self::Http { .. } => FailureKind::Other,
        }
    }

    #[cfg(test)]
    pub fn untyped_graphql(messages: &[&str]) -> Self {
        Self::GraphQl {
            messages: messages.iter().map(|&message| message.to_owned()).collect(),
            error_type: GqlErrorType::Untyped,
            line: None,
        }
    }

    /// A failure that the same request can get past on a second try: no answer in time, a GitHub
    /// server error, or a GraphQL error other than a missing permission.
    pub fn is_transient(&self) -> bool {
        match self {
            Self::Offline(_) => true,
            Self::GraphQl { error_type, .. } => *error_type != GqlErrorType::InsufficientScopes,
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

/// One API's hold: the time it may be used again, and how many limits in a row it has hit. The
/// hold stays after its time passes, until a request to the API gets an answer that isn't a rate
/// limit, so a limit hit again right after the reset counts as a repeat.
#[derive(Debug, Default, Clone, Copy)]
struct Slot {
    resume_at: Option<Timestamp>,
    repeats: u32,
}

#[derive(Debug, Default)]
struct Slots {
    rest: Slot,
    graphql: Slot,
}

impl Slots {
    fn slot(&mut self, api: Api) -> &mut Slot {
        match api {
            Api::Rest => &mut self.rest,
            Api::GraphQl => &mut self.graphql,
        }
    }

    fn latest(&self) -> Option<Timestamp> {
        self.rest.resume_at.max(self.graphql.resume_at)
    }
}

/// The shortest wait after a limit hit again right after the reset: 2, 4, then 5 minutes. GitHub
/// asks clients to back off further when a limit persists, and its own time wins when later.
const REPEAT_FLOOR_SECS: [i64; 3] = [120, 240, 300];
/// Each wait is lengthened by up to this share, so clients limited together do not retry together.
const MAX_JITTER: f64 = 0.2;

/// A number from 0 up to 1.
fn random_unit() -> f64 {
    RandomState::new().build_hasher().finish() as f64 / u64::MAX as f64
}

/// The rate-limit schedule for every GitHub request. Requests to an API wait until its resume time.
/// A secondary limit (an answer with `retry-after`) applies to the whole integration, so it blocks
/// both APIs. The gate adds the backoff for a repeated limit and the jitter, so every caller waits
/// for the same time. The latest time across both APIs is also published, so a listener learns of
/// a hold without polling.
#[derive(Debug)]
pub struct RateLimitGate {
    slots: Mutex<Slots>,
    hold: watch::Sender<Option<Timestamp>>,
    random: fn() -> f64,
}

impl Default for RateLimitGate {
    fn default() -> Self {
        Self::with_random(random_unit)
    }
}

impl RateLimitGate {
    pub(crate) fn with_random(random: fn() -> f64) -> Self {
        Self {
            slots: Mutex::default(),
            hold: watch::channel(None).0,
            random,
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Slots> {
        self.slots
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Receives the latest resume time across both APIs each time it changes.
    pub fn subscribe(&self) -> watch::Receiver<Option<Timestamp>> {
        self.hold.subscribe()
    }

    /// The latest resume time across both APIs while it is still in the future.
    pub fn hold_at(&self, now: Timestamp) -> Option<Timestamp> {
        (*self.hold.borrow()).filter(|resume_at| *resume_at > now)
    }

    /// The time `api` may be used again, or `None` when it may be used now.
    pub fn blocked_until(&self, api: Api, now: Timestamp) -> Option<Timestamp> {
        self.lock()
            .slot(api)
            .resume_at
            .filter(|resume_at| *resume_at > now)
    }

    /// Records a rate limit GitHub answered with `resume_at` and returns the time every caller
    /// waits for. A limit hit after the previous hold's time counts as a repeat and gets a longer
    /// floor. Answers to requests sent during the same hold are not repeats, so requests in flight
    /// together back off once. `headers` are the answer's headers.
    pub fn note_rate_limit(
        &self,
        api: Api,
        resume_at: Timestamp,
        headers: &HeaderMap,
        now: Timestamp,
    ) -> Timestamp {
        let apis: &[Api] = if headers.contains_key("retry-after") {
            &[Api::Rest, Api::GraphQl]
        } else {
            &[api]
        };
        let mut slots = self.lock();
        let mut repeats = 0;
        let mut current = None;
        for api in apis {
            let slot = slots.slot(*api);
            match slot.resume_at {
                None => slot.repeats = 0,
                Some(held) if held <= now => slot.repeats += 1,
                Some(_) => {}
            }
            repeats = repeats.max(slot.repeats);
            current = current.max(slot.resume_at.filter(|held| *held > now));
        }
        let floor = repeats.checked_sub(1).map_or(0, |index| {
            REPEAT_FLOOR_SECS[(index as usize).min(REPEAT_FLOOR_SECS.len() - 1)]
        });
        let base = resume_at.max(now + SignedDuration::from_secs(floor));
        let wait = (base - now).max(SignedDuration::ZERO);
        let jitter = SignedDuration::from_millis(
            (wait.as_millis() as f64 * MAX_JITTER * (self.random)()) as i64,
        );
        let held = current.map_or(base + jitter, |current| current.max(base + jitter));
        for api in apis {
            slots.slot(*api).resume_at = Some(held);
        }
        self.publish(&slots);
        if current.is_none() {
            record(DiagEvent::RateLimitHold {
                resource: rate_limit_resource(api, headers),
                resume_in_secs: (held - now).as_secs().max(0) as u64,
            });
        }
        held
    }

    /// Records that `api` answered with something other than a rate limit, which ends its hold.
    pub fn note_answer(&self, api: Api) {
        let mut slots = self.lock();
        let slot = slots.slot(api);
        if slot.resume_at.is_none() {
            return;
        }
        *slot = Slot::default();
        self.publish(&slots);
        if slots.latest().is_none() {
            record(DiagEvent::RateLimitCleared);
        }
    }

    fn publish(&self, slots: &Slots) {
        let latest = slots.latest();
        self.hold.send_if_modified(|published| {
            let changed = *published != latest;
            *published = latest;
            changed
        });
    }
}

/// The limit that was hit, from the `x-ratelimit-resource` header. A secondary limit may come
/// without it, and then the API that answered names the resource.
fn rate_limit_resource(api: Api, headers: &HeaderMap) -> RateLimitResource {
    match headers
        .get("x-ratelimit-resource")
        .and_then(|value| value.to_str().ok())
    {
        None => match api {
            Api::Rest => RateLimitResource::Core,
            Api::GraphQl => RateLimitResource::Graphql,
        },
        Some("core") => RateLimitResource::Core,
        Some("graphql") => RateLimitResource::Graphql,
        Some("search") => RateLimitResource::Search,
        Some(_) => RateLimitResource::Other,
    }
}

fn header_i64(headers: &HeaderMap, name: &str) -> Option<i64> {
    headers.get(name)?.to_str().ok()?.trim().parse().ok()
}

/// The time to resume from GitHub's explicit signals: `retry-after`, then
/// `x-ratelimit-remaining: 0` with a future `x-ratelimit-reset`.
pub fn explicit_resume_at(headers: &HeaderMap, now: Timestamp) -> Option<Timestamp> {
    if let Some(seconds) = header_i64(headers, "retry-after") {
        return Some(now + SignedDuration::from_secs(seconds.max(0)));
    }
    if header_i64(headers, "x-ratelimit-remaining") == Some(0) {
        let reset = Timestamp::from_second(header_i64(headers, "x-ratelimit-reset")?).ok()?;
        if reset > now {
            return Some(reset);
        }
    }
    None
}

/// Whether the headers carry a rate-limit signal: `retry-after`, or no requests left. It holds
/// without a usable reset time, where `explicit_resume_at` has no time to give.
pub(super) fn headers_signal_rate_limit(headers: &HeaderMap) -> bool {
    headers.contains_key("retry-after") || header_i64(headers, "x-ratelimit-remaining") == Some(0)
}

pub fn fallback_resume_at(now: Timestamp) -> Timestamp {
    now + SignedDuration::from_secs(FALLBACK_BACKOFF_SECONDS)
}

pub(super) fn mentions_rate_limit(message: &str) -> bool {
    message.to_ascii_lowercase().contains("rate limit")
}

/// Maps an HTTP status to a `RequestError`. `message` is the `message` field of the response body, if any.
/// Returns `None` for statuses below 400.
pub fn classify(
    status: u16,
    headers: &HeaderMap,
    now: Timestamp,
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

    fn now() -> Timestamp {
        Timestamp::from_second(1_800_000_000).unwrap()
    }

    #[test]
    fn should_class_an_http_failure_by_its_status() {
        let kind = |status| {
            RequestError::Http {
                status,
                message: "x".into(),
            }
            .kind()
        };
        assert_eq!(kind(0), FailureKind::Other);
        assert_eq!(kind(200), FailureKind::BadBody);
        assert_eq!(kind(302), FailureKind::Other);
        assert_eq!(kind(404), FailureKind::ClientError);
        assert_eq!(kind(499), FailureKind::ClientError);
        assert_eq!(kind(500), FailureKind::ServerError);
        assert_eq!(kind(599), FailureKind::ServerError);
        assert_eq!(kind(600), FailureKind::Other);
        assert_eq!(RequestError::NotFound.kind(), FailureKind::NotFound);
        assert_eq!(
            RequestError::untyped_graphql(&[]).kind(),
            FailureKind::GraphqlError
        );
    }

    #[test]
    fn should_treat_insufficient_scopes_as_a_lasting_graphql_error() {
        let error = |error_type| RequestError::GraphQl {
            messages: vec![],
            error_type,
            line: None,
        };

        assert!(!error(GqlErrorType::InsufficientScopes).is_transient());
        assert!(error(GqlErrorType::Other).is_transient());
        assert!(error(GqlErrorType::Untyped).is_transient());
    }

    #[test]
    fn should_map_the_rate_limit_resource_header_to_a_known_resource() {
        let cases = [
            (Some("core"), Api::Rest, RateLimitResource::Core),
            (Some("graphql"), Api::GraphQl, RateLimitResource::Graphql),
            (Some("search"), Api::Rest, RateLimitResource::Search),
            (
                Some("integration_manifest"),
                Api::Rest,
                RateLimitResource::Other,
            ),
            (None, Api::Rest, RateLimitResource::Core),
            (None, Api::GraphQl, RateLimitResource::Graphql),
        ];
        for (value, api, expected) in cases {
            let map = value.map_or_else(HeaderMap::new, |value| {
                headers(&[("x-ratelimit-resource", value)])
            });
            assert_eq!(rate_limit_resource(api, &map), expected, "{value:?}");
        }
    }

    #[test]
    fn should_record_a_hold_once_and_its_end_when_every_api_is_free() {
        let gate = gate();
        let lines = crate::diagnostics::test_log::lines_during(|| {
            gate.note_rate_limit(
                Api::GraphQl,
                after(7777),
                &headers(&[("x-ratelimit-resource", "graphql")]),
                now(),
            );
            // A second answer during the same hold is not a new hold.
            gate.note_rate_limit(Api::GraphQl, after(7777), &HeaderMap::new(), after(1));
            gate.note_answer(Api::GraphQl);
        });
        // Tests run in parallel, so only this test's unusual wait picks its hold line.
        let holds: Vec<&String> = lines
            .iter()
            .filter(|line| line.contains("resume_in_secs=7777"))
            .collect();
        assert_eq!(
            holds,
            ["WARN rate_limit.hold resource=graphql resume_in_secs=7777"]
        );
        assert!(lines.contains(&"INFO rate_limit.cleared".to_owned()));
    }

    fn headers(pairs: &[(&'static str, &str)]) -> HeaderMap {
        let mut map = HeaderMap::new();
        for (name, value) in pairs {
            map.insert(*name, HeaderValue::from_str(value).unwrap());
        }
        map
    }

    fn no_jitter() -> f64 {
        0.0
    }

    fn gate() -> RateLimitGate {
        RateLimitGate::with_random(no_jitter)
    }

    fn after(seconds: i64) -> Timestamp {
        now() + SignedDuration::from_secs(seconds)
    }

    /// GitHub's 60 s fallback, answered at `at`.
    fn limit(gate: &RateLimitGate, api: Api, at: Timestamp) -> Timestamp {
        gate.note_rate_limit(
            api,
            at + SignedDuration::from_secs(60),
            &HeaderMap::new(),
            at,
        )
    }

    #[test]
    fn should_send_again_once_the_resume_time_has_passed() {
        let gate = gate();
        let resume_at = limit(&gate, Api::Rest, now());

        assert_eq!(resume_at, after(60));
        assert_eq!(gate.blocked_until(Api::Rest, now()), Some(resume_at));
        assert_eq!(gate.blocked_until(Api::Rest, resume_at), None);
        assert_eq!(gate.blocked_until(Api::GraphQl, now()), None);
    }

    #[test]
    fn should_keep_the_later_resume_time() {
        let gate = gate();
        gate.note_rate_limit(Api::Rest, after(600), &HeaderMap::new(), now());

        assert_eq!(
            gate.note_rate_limit(Api::Rest, after(60), &HeaderMap::new(), now()),
            after(600)
        );
        assert_eq!(gate.blocked_until(Api::Rest, now()), Some(after(600)));
    }

    #[test]
    fn should_lengthen_the_wait_each_time_the_limit_returns_after_the_reset() {
        let gate = gate();
        let mut at = now();
        let mut waits = Vec::new();
        for _ in 0..5 {
            let resume_at = limit(&gate, Api::GraphQl, at);
            waits.push((resume_at - at).as_secs());
            at = resume_at;
        }

        assert_eq!(waits, vec![60, 120, 240, 300, 300]);
    }

    #[test]
    fn should_back_off_once_for_requests_limited_during_the_same_hold() {
        let gate = gate();
        limit(&gate, Api::GraphQl, now());
        limit(&gate, Api::GraphQl, after(1));

        assert_eq!(limit(&gate, Api::GraphQl, after(61)), after(61 + 120));
    }

    #[test]
    fn should_start_over_after_an_answer_that_is_not_a_rate_limit() {
        let gate = gate();
        let first = limit(&gate, Api::GraphQl, now());
        limit(&gate, Api::GraphQl, first);
        gate.note_answer(Api::GraphQl);

        assert_eq!(limit(&gate, Api::GraphQl, after(1000)), after(1060));
    }

    #[test]
    fn should_add_jitter_only_after_github_time() {
        fn half() -> f64 {
            0.5
        }
        let gate = RateLimitGate::with_random(half);

        assert_eq!(limit(&gate, Api::Rest, now()), after(66));
    }

    #[test]
    fn should_block_both_apis_after_a_secondary_limit() {
        let gate = gate();
        let resume_at = gate.note_rate_limit(
            Api::Rest,
            after(900),
            &headers(&[("retry-after", "900")]),
            now(),
        );

        assert_eq!(gate.blocked_until(Api::GraphQl, now()), Some(resume_at));
        assert_eq!(gate.blocked_until(Api::Rest, now()), Some(resume_at));
    }

    #[test]
    fn should_publish_the_hold_when_it_changes() {
        let gate = gate();
        let mut hold = gate.subscribe();

        let first = gate.note_rate_limit(Api::GraphQl, after(600), &HeaderMap::new(), now());
        assert!(hold.has_changed().unwrap());
        assert_eq!(*hold.borrow_and_update(), Some(first));

        gate.note_rate_limit(Api::GraphQl, after(60), &HeaderMap::new(), now());
        assert!(!hold.has_changed().unwrap());
        assert_eq!(gate.hold_at(now()), Some(first));
        assert_eq!(gate.hold_at(first), None);

        gate.note_answer(Api::GraphQl);
        assert!(hold.has_changed().unwrap());
        assert_eq!(*hold.borrow_and_update(), None);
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
                resume_at: now() + SignedDuration::from_secs(30)
            })
        );
    }

    #[test]
    fn should_resume_at_reset_when_remaining_is_zero() {
        let reset = now().as_second() + 600;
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
                resume_at: Timestamp::from_second(reset).unwrap()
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
                resume_at: now() + SignedDuration::from_secs(10)
            })
        );
    }

    #[test]
    fn should_back_off_sixty_seconds_for_429_without_headers() {
        let result = classify(429, &HeaderMap::new(), now(), "");
        assert_eq!(
            result,
            Some(RequestError::RateLimited {
                resume_at: now() + SignedDuration::from_secs(60)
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
                resume_at: now() + SignedDuration::from_secs(60)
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
                resume_at: now() + SignedDuration::from_secs(60)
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
