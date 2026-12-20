//! Records the shapes of GitHub API responses without recording their content.
//!
//! Run it yourself, in your own terminal, with a GitHub classic personal access token:
//!
//! ```text
//! cargo run --manifest-path src-tauri/Cargo.toml --example api_probe
//! ```
//!
//! Safety rules:
//! - The token is read only from a hidden terminal prompt. It is never printed,
//!   logged, or stored beyond the single request header.
//! - Every request goes to `https://api.github.com`. URLs taken from responses are
//!   reduced to path + query and rebuilt on that base. Redirects are disabled and
//!   HTTPS is required.
//! - Only `GET` requests and GraphQL `query` operations are sent (about 8 requests
//!   for the full run; 6 for the conditional-request probes, chosen at the first prompt).
//! - Output is limited to field paths, JSON types, null vs present, header names,
//!   masked header formats, status codes, rate-limit numbers, scope names, counts,
//!   subject type names, reasons, and image host names. No titles, names, ids, URLs,
//!   bodies, or token characters are printed.
//! - Errors print only a status code or a generic kind (`timeout`, `connect`,
//!   `decode`, `other`).

use std::collections::{BTreeMap, BTreeSet};
use std::time::Duration;

use reqwest::Url;
use reqwest::blocking::Client;
use reqwest::header::{HeaderMap, HeaderValue};
use serde_json::{Value, json};

use gitthreads_lib::github::API_VERSION;

const BASE: &str = "https://api.github.com";
const API_HOST: &str = "api.github.com";
const ACCEPT_JSON: &str = "application/vnd.github+json";
const ACCEPT_HTML: &str = "application/vnd.github.html+json";
const PUBLIC_OWNER: &str = "cli";
const PUBLIC_NAME: &str = "cli";
const MAX_DEPTH: usize = 8;

struct Resp {
    status: u16,
    headers: HeaderMap,
    json: Option<Value>,
}

struct Api {
    client: Client,
    auth: HeaderValue,
    requests: u32,
}

impl Api {
    fn new(token: String) -> Result<Api, &'static str> {
        let mut auth = HeaderValue::from_str(&format!("Bearer {token}")).map_err(|_| "other")?;
        auth.set_sensitive(true);
        let client = Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(20))
            .build()
            .map_err(|_| "other")?;
        Ok(Api {
            client,
            auth,
            requests: 0,
        })
    }

    fn get(
        &mut self,
        path_and_query: &str,
        accept: &str,
        conditional: Option<(&str, &str)>,
    ) -> Result<Resp, &'static str> {
        let url = format!("{BASE}{path_and_query}");
        let mut req = self.client.get(url);
        if let Some((name, value)) = conditional {
            req = req.header(name, value);
        }
        self.send(req, accept)
    }

    fn graphql(&mut self, query: &str, variables: Value) -> Result<Resp, &'static str> {
        let url = format!("{BASE}/graphql");
        let req = self
            .client
            .post(url)
            .json(&json!({ "query": query, "variables": variables }));
        self.send(req, ACCEPT_JSON)
    }

    fn send(
        &mut self,
        req: reqwest::blocking::RequestBuilder,
        accept: &str,
    ) -> Result<Resp, &'static str> {
        self.requests += 1;
        let resp = req
            .header("Authorization", self.auth.clone())
            .header("Accept", accept)
            .header("X-GitHub-Api-Version", API_VERSION)
            .header("User-Agent", "GitThreads-probe")
            .send()
            .map_err(|e| error_kind(&e))?;
        let status = resp.status().as_u16();
        let headers = resp.headers().clone();
        let bytes = resp.bytes().map_err(|e| error_kind(&e))?;
        let json = serde_json::from_slice::<Value>(&bytes).ok();
        Ok(Resp {
            status,
            headers,
            json,
        })
    }
}

fn error_kind(e: &reqwest::Error) -> &'static str {
    if e.is_timeout() {
        "timeout"
    } else if e.is_connect() {
        "connect"
    } else if e.is_decode() {
        "decode"
    } else {
        "other"
    }
}

fn mask(s: &str) -> String {
    s.chars()
        .map(|c| {
            if c.is_ascii_digit() {
                '9'
            } else if c.is_ascii_lowercase() {
                'a'
            } else if c.is_ascii_uppercase() {
                'A'
            } else {
                c
            }
        })
        .collect()
}

#[derive(Default)]
struct Shape {
    types: BTreeSet<&'static str>,
    len: Option<(usize, usize)>,
}

fn collect_shape(path: &str, v: &Value, depth: usize, out: &mut BTreeMap<String, Shape>) {
    let entry = out.entry(path.to_string()).or_default();
    if depth > MAX_DEPTH {
        entry.types.insert("truncated");
        return;
    }
    match v {
        Value::Null => {
            entry.types.insert("null");
        }
        Value::Bool(_) => {
            entry.types.insert("bool");
        }
        Value::Number(_) => {
            entry.types.insert("number");
        }
        Value::String(_) => {
            entry.types.insert("string");
        }
        Value::Object(map) => {
            entry.types.insert("object");
            for (key, child) in map {
                collect_shape(&format!("{path}.{key}"), child, depth + 1, out);
            }
        }
        Value::Array(items) => {
            entry.types.insert("array");
            let n = items.len();
            entry.len = Some(match entry.len {
                Some((lo, hi)) => (lo.min(n), hi.max(n)),
                None => (n, n),
            });
            let child_path = format!("{path}[]");
            for item in items {
                collect_shape(&child_path, item, depth + 1, out);
            }
        }
    }
}

fn print_shape(prefix: &str, v: &Value) {
    let mut shapes = BTreeMap::new();
    collect_shape(prefix, v, 0, &mut shapes);
    for (path, shape) in shapes {
        let labels: Vec<String> = shape
            .types
            .iter()
            .map(|t| match (*t, shape.len) {
                ("array", Some((lo, hi))) if lo == hi => format!("array[{lo}]"),
                ("array", Some((lo, hi))) => format!("array[{lo}..{hi}]"),
                _ => (*t).to_string(),
            })
            .collect();
        println!("  {path}: {}", labels.join("|"));
    }
}

fn image_hosts(html: &str) -> BTreeSet<String> {
    let mut hosts = BTreeSet::new();
    let mut rest = html;
    while let Some(pos) = rest.find("src=\"") {
        rest = &rest[pos + 5..];
        let Some(end) = rest.find('"') else {
            break;
        };
        if let Ok(url) = Url::parse(&rest[..end])
            && let Some(host) = url.host_str()
        {
            hosts.insert(host.to_string());
        }
        rest = &rest[end..];
    }
    hosts
}

fn collect_body_html<'a>(v: &'a Value, out: &mut Vec<&'a str>) {
    match v {
        Value::Object(map) => {
            for (key, child) in map {
                match child {
                    Value::String(s) if key == "bodyHTML" => out.push(s),
                    _ => collect_body_html(child, out),
                }
            }
        }
        Value::Array(items) => {
            for item in items {
                collect_body_html(item, out);
            }
        }
        _ => {}
    }
}

fn rebuild_on_base(raw: &str) -> Option<String> {
    let url = Url::parse(raw).ok()?;
    if url.scheme() != "https" || url.host_str() != Some(API_HOST) {
        return None;
    }
    let mut out = url.path().to_string();
    if let Some(q) = url.query() {
        out.push('?');
        out.push_str(q);
    }
    Some(out)
}

fn header<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name).and_then(|v| v.to_str().ok())
}

fn number_or_masked(value: Option<&str>) -> String {
    match value {
        Some(s) => match s.trim().parse::<i64>() {
            Ok(n) => n.to_string(),
            Err(_) => mask(s),
        },
        None => "absent".to_string(),
    }
}

fn link_rels(link: &str) -> Vec<String> {
    let mut rels = Vec::new();
    let mut rest = link;
    while let Some(pos) = rest.find("rel=\"") {
        rest = &rest[pos + 5..];
        let Some(end) = rest.find('"') else {
            break;
        };
        rels.push(rest[..end].to_string());
        rest = &rest[end..];
    }
    rels
}

fn at<'a>(v: &'a Value, path: &[&str]) -> Option<&'a Value> {
    let mut cur = v;
    for key in path {
        cur = cur.get(*key)?;
    }
    Some(cur)
}

fn is_present(v: &Value, path: &[&str]) -> bool {
    at(v, path).is_some_and(|x| !x.is_null())
}

fn announce(title: &str) {
    println!();
    println!("== {title} ==");
}

/// Prints the status line. Returns the response only when a body exists to inspect.
fn begin(result: Result<Resp, &'static str>) -> Option<Resp> {
    match result {
        Ok(resp) => {
            println!("  status: {}", resp.status);
            Some(resp)
        }
        Err(kind) => {
            println!("  request failed: {kind}");
            None
        }
    }
}

fn ok_json(resp: &Resp) -> Option<&Value> {
    if !(200..300).contains(&resp.status) {
        return None;
    }
    if resp.json.is_none() {
        println!("  body: decode");
    }
    resp.json.as_ref()
}

fn probe_user(api: &mut Api) {
    announce("1. GET /user");
    let Some(resp) = begin(api.get("/user", ACCEPT_JSON, None)) else {
        return;
    };
    match header(&resp.headers, "github-authentication-token-expiration") {
        Some(v) => println!("  token-expiration format: {}", mask(v)),
        None => println!("  token-expiration format: absent"),
    }
    match header(&resp.headers, "x-oauth-scopes") {
        Some(raw) => {
            let scopes: Vec<&str> = raw.split(", ").filter(|s| !s.is_empty()).collect();
            println!("  x-oauth-scopes ({}): {}", scopes.len(), scopes.join(", "));
            println!("  x-oauth-scopes raw format: {}", mask(raw));
            println!("  separator is \", \": {}", raw.contains(", "));
        }
        None => println!("  x-oauth-scopes: absent"),
    }
    if let Some(body) = ok_json(&resp) {
        print_shape("body", body);
    }
}

fn probe_notifications(api: &mut Api) -> Option<Value> {
    announce("2. GET /notifications?all=true&per_page=50");
    let path = "/notifications?all=true&per_page=50";
    let resp = begin(api.get(path, ACCEPT_JSON, None))?;
    let last_modified = header(&resp.headers, "last-modified").map(str::to_string);
    match &last_modified {
        Some(v) => println!("  last-modified format: {}", mask(v)),
        None => println!("  last-modified format: absent"),
    }
    println!(
        "  x-poll-interval: {}",
        number_or_masked(header(&resp.headers, "x-poll-interval"))
    );
    match header(&resp.headers, "link") {
        Some(link) => println!("  link: present, rels: {}", link_rels(link).join(", ")),
        None => println!("  link: absent"),
    }
    let first_remaining =
        header(&resp.headers, "x-ratelimit-remaining").and_then(|s| s.trim().parse::<i64>().ok());
    println!(
        "  x-ratelimit-remaining: {}",
        number_or_masked(header(&resp.headers, "x-ratelimit-remaining"))
    );

    match &last_modified {
        Some(value) => {
            println!("  -- repeat with If-Modified-Since --");
            if let Some(second) = begin(api.get(
                path,
                ACCEPT_JSON,
                Some(("If-Modified-Since", value.as_str())),
            )) {
                println!("  is 304: {}", second.status == 304);
                let second_remaining = header(&second.headers, "x-ratelimit-remaining")
                    .and_then(|s| s.trim().parse::<i64>().ok());
                println!(
                    "  x-ratelimit-remaining: {}",
                    number_or_masked(header(&second.headers, "x-ratelimit-remaining"))
                );
                match (first_remaining, second_remaining) {
                    (Some(a), Some(b)) => println!("  remaining difference: {}", a - b),
                    _ => println!("  remaining difference: unknown"),
                }
            }
        }
        None => println!("  conditional repeat skipped: no last-modified"),
    }

    let body = ok_json(&resp)?;
    print_shape("body", body);
    Some(body.clone())
}

fn remaining(resp: &Resp) -> Option<i64> {
    header(&resp.headers, "x-ratelimit-remaining").and_then(|s| s.trim().parse::<i64>().ok())
}

/// Sends an unconditional GET, then repeats it with one validator from the first response.
/// Prints only status codes, validator formats, and the rate-limit difference.
fn probe_conditional_pair(api: &mut Api, label: &str, path: &str, validator: &str) {
    announce(label);
    let (response_header, request_header) = match validator {
        "etag" => ("etag", "If-None-Match"),
        _ => ("last-modified", "If-Modified-Since"),
    };
    let Some(first) = begin(api.get(path, ACCEPT_JSON, None)) else {
        return;
    };
    let first_remaining = remaining(&first);
    println!(
        "  x-ratelimit-remaining: {}",
        number_or_masked(header(&first.headers, "x-ratelimit-remaining"))
    );
    let Some(value) = header(&first.headers, response_header).map(str::to_string) else {
        println!("  {response_header}: absent, repeat skipped");
        return;
    };
    println!("  {response_header} format: {}", mask(&value));
    if response_header == "etag" {
        println!("  etag is weak (W/): {}", value.starts_with("W/"));
    }
    println!("  -- repeat with {request_header} --");
    let Some(second) = begin(api.get(path, ACCEPT_JSON, Some((request_header, value.as_str()))))
    else {
        return;
    };
    println!("  is 304: {}", second.status == 304);
    println!(
        "  x-ratelimit-remaining: {}",
        number_or_masked(header(&second.headers, "x-ratelimit-remaining"))
    );
    match (first_remaining, remaining(&second)) {
        (Some(a), Some(b)) => println!("  remaining difference: {}", a - b),
        _ => println!("  remaining difference: unknown"),
    }
}

/// Follow-up to probe 2: which conditional request on the notifications list gets a free 304.
fn probe_conditional(api: &mut Api) {
    probe_conditional_pair(
        api,
        "7a. all=true with If-None-Match (ETag)",
        "/notifications?all=true&per_page=50",
        "etag",
    );
    probe_conditional_pair(
        api,
        "7b. without all=true, with If-Modified-Since",
        "/notifications?per_page=50",
        "last-modified",
    );
    probe_conditional_pair(
        api,
        "7c. without all=true, with If-None-Match (ETag)",
        "/notifications?per_page=50",
        "etag",
    );
}

fn probe_subjects(body: Option<&Value>) {
    announce("3. Notification subjects (from probe 2)");
    let Some(items) = body.and_then(Value::as_array) else {
        println!("  no notification array available");
        return;
    };
    println!("  notifications: {}", items.len());
    // (count, url null, url present, latest_comment_url null, latest_comment_url present)
    let mut by_type: BTreeMap<String, [usize; 5]> = BTreeMap::new();
    let mut reasons: BTreeSet<String> = BTreeSet::new();
    let mut owner_keys: BTreeSet<String> = BTreeSet::new();
    for item in items {
        let kind = at(item, &["subject", "type"])
            .and_then(Value::as_str)
            .unwrap_or("(absent)")
            .to_string();
        let row = by_type.entry(kind).or_default();
        row[0] += 1;
        row[if is_present(item, &["subject", "url"]) {
            2
        } else {
            1
        }] += 1;
        row[if is_present(item, &["subject", "latest_comment_url"]) {
            4
        } else {
            3
        }] += 1;
        if let Some(reason) = item.get("reason").and_then(Value::as_str) {
            reasons.insert(reason.to_string());
        }
        if let Some(owner) = at(item, &["repository", "owner"]).and_then(Value::as_object) {
            owner_keys.extend(owner.keys().cloned());
        }
    }
    for (kind, r) in &by_type {
        println!(
            "  type {kind}: count {}, url null {} / present {}, latest_comment_url null {} / present {}",
            r[0], r[1], r[2], r[3], r[4]
        );
    }
    println!(
        "  reasons: {}",
        reasons.into_iter().collect::<Vec<_>>().join(", ")
    );
    println!(
        "  repository.owner keys: {}",
        owner_keys.into_iter().collect::<Vec<_>>().join(", ")
    );
}

fn probe_release(api: &mut Api, notifications: Option<&Value>) {
    announce("4. Release body_html");
    let from_notification = notifications.and_then(Value::as_array).and_then(|items| {
        items.iter().find_map(|item| {
            let is_release =
                at(item, &["subject", "type"]).and_then(Value::as_str) == Some("Release");
            if !is_release {
                return None;
            }
            let raw = at(item, &["subject", "url"]).and_then(Value::as_str)?;
            rebuild_on_base(raw)
        })
    });
    let (source, path) = match from_notification {
        Some(path) => ("notification", path),
        None => (
            "public fallback",
            format!("/repos/{PUBLIC_OWNER}/{PUBLIC_NAME}/releases/latest"),
        ),
    };
    println!("  source: {source}");
    let Some(resp) = begin(api.get(&path, ACCEPT_HTML, None)) else {
        return;
    };
    let Some(body) = ok_json(&resp) else {
        return;
    };
    match body.get("body_html") {
        Some(Value::String(s)) => println!("  body_html: present, non-empty: {}", !s.is_empty()),
        Some(_) => println!("  body_html: present, non-string"),
        None => println!("  body_html: absent"),
    }
    println!("  body present: {}", body.get("body").is_some());
    print_shape("body", body);
}

const LOOKUP_QUERY: &str = "query Lookup($owner:String!,$name:String!){ \
repository(owner:$owner,name:$name){ \
issues(last:1){nodes{number}} \
pullRequests(last:1,states:MERGED){nodes{number}} \
discussions(first:1){nodes{number title}} } \
rateLimit{cost remaining} }";

const ISSUE_QUERY: &str = "query IssueConversation($owner:String!,$name:String!,$number:Int!,$after:String){ \
repository(owner:$owner,name:$name){ issue(number:$number){ \
title number state url bodyHTML createdAt author{login avatarUrl} \
timelineItems(first:100,after:$after,itemTypes:[ISSUE_COMMENT,CLOSED_EVENT,REOPENED_EVENT]){ \
pageInfo{hasNextPage endCursor} \
nodes{ __typename \
... on IssueComment{ bodyHTML createdAt author{login avatarUrl} } \
... on ClosedEvent{ createdAt actor{login} } \
... on ReopenedEvent{ createdAt actor{login} } } } } } \
rateLimit{cost remaining} }";

const PULL_REQUEST_QUERY: &str = "query PullRequestConversation($owner:String!,$name:String!,$number:Int!,$after:String){ \
repository(owner:$owner,name:$name){ pullRequest(number:$number){ \
title number state isDraft merged url bodyHTML author{login avatarUrl} \
headRefName headRefOid headRef{ id name target{ oid } } \
headRepository{ nameWithOwner viewerPermission defaultBranchRef{ name } } \
timelineItems(first:100,after:$after,itemTypes:[ISSUE_COMMENT,PULL_REQUEST_REVIEW,MERGED_EVENT,CLOSED_EVENT,REOPENED_EVENT]){ \
pageInfo{hasNextPage endCursor} \
nodes{ __typename \
... on IssueComment{bodyHTML createdAt author{login avatarUrl}} \
... on PullRequestReview{ state bodyHTML createdAt author{login avatarUrl} \
comments(first:50){ nodes{ bodyHTML path createdAt author{login avatarUrl} } } } \
... on MergedEvent{createdAt actor{login}} \
... on ClosedEvent{createdAt actor{login}} \
... on ReopenedEvent{createdAt actor{login}} } } } } \
rateLimit{cost remaining} }";

const FIND_DISCUSSION_QUERY: &str = "query FindDiscussion($query:String!){ \
search(type:DISCUSSION, first:5, query:$query){ nodes{ ... on Discussion{ number title updatedAt } } } \
rateLimit{cost remaining} }";

/// Prints status, error count and error types. Returns the `data` object when the response has one.
fn graphql_common(resp: &Resp) -> Option<&Value> {
    let body = ok_json(resp)?;
    match body.get("errors").and_then(Value::as_array) {
        Some(errors) => {
            let types: Vec<&str> = errors
                .iter()
                .filter_map(|e| e.get("type").and_then(Value::as_str))
                .collect();
            println!(
                "  graphql errors: {} (types: {})",
                errors.len(),
                types.join(", ")
            );
        }
        None => println!("  graphql errors: 0"),
    }
    match at(body, &["data", "rateLimit", "cost"]) {
        Some(cost) => println!("  rateLimit.cost: {cost}"),
        None => println!("  rateLimit.cost: absent"),
    }
    body.get("data").filter(|d| !d.is_null())
}

fn probe_lookup(api: &mut Api) -> (Option<i64>, Option<i64>, Option<(i64, String)>) {
    announce("5a. GraphQL lookup (cli/cli)");
    let vars = json!({ "owner": PUBLIC_OWNER, "name": PUBLIC_NAME });
    let Some(resp) = begin(api.graphql(LOOKUP_QUERY, vars)) else {
        return (None, None, None);
    };
    let Some(data) = graphql_common(&resp) else {
        return (None, None, None);
    };
    print_shape("data", data);
    let issue = at(data, &["repository", "issues", "nodes"])
        .and_then(|n| n.get(0))
        .and_then(|n| n.get("number"))
        .and_then(Value::as_i64);
    let pull = at(data, &["repository", "pullRequests", "nodes"])
        .and_then(|n| n.get(0))
        .and_then(|n| n.get("number"))
        .and_then(Value::as_i64);
    let discussion = at(data, &["repository", "discussions", "nodes"])
        .and_then(|n| n.get(0))
        .and_then(|n| {
            let number = n.get("number")?.as_i64()?;
            let title = n.get("title")?.as_str()?.to_string();
            Some((number, title))
        });
    println!(
        "  found: issue {}, pull request {}, discussion {}",
        issue.is_some(),
        pull.is_some(),
        discussion.is_some()
    );
    (issue, pull, discussion)
}

fn probe_conversation(api: &mut Api, label: &str, query: &str, object_key: &str, number: i64) {
    announce(label);
    let vars = json!({
        "owner": PUBLIC_OWNER,
        "name": PUBLIC_NAME,
        "number": number,
        "after": Value::Null,
    });
    let Some(resp) = begin(api.graphql(query, vars)) else {
        return;
    };
    let Some(data) = graphql_common(&resp) else {
        return;
    };
    let object = at(data, &["repository", object_key]);
    match object.and_then(|o| o.get("bodyHTML")) {
        Some(Value::String(s)) => println!("  bodyHTML: present, non-empty: {}", !s.is_empty()),
        Some(_) => println!("  bodyHTML: present, non-string"),
        None => println!("  bodyHTML: absent"),
    }
    let mut typenames: BTreeMap<String, usize> = BTreeMap::new();
    if let Some(nodes) = object
        .and_then(|o| o.get("timelineItems"))
        .and_then(|t| t.get("nodes"))
        .and_then(Value::as_array)
    {
        for node in nodes {
            let name = node
                .get("__typename")
                .and_then(Value::as_str)
                .unwrap_or("(absent)");
            *typenames.entry(name.to_string()).or_default() += 1;
        }
    }
    let summary: Vec<String> = typenames.iter().map(|(k, v)| format!("{k} x{v}")).collect();
    println!("  timeline __typename counts: {}", summary.join(", "));
    print_shape("data", data);
    let mut htmls = Vec::new();
    collect_body_html(data, &mut htmls);
    let mut hosts = BTreeSet::new();
    for html in &htmls {
        hosts.extend(image_hosts(html));
    }
    println!(
        "  bodyHTML strings: {}, image hosts: {}",
        htmls.len(),
        hosts.into_iter().collect::<Vec<_>>().join(", ")
    );
}

fn probe_find_discussion(api: &mut Api, title: &str) {
    announce("6. GraphQL FindDiscussion (cli/cli)");
    let search_title = title.replace(['"', '\\'], " ");
    let query = format!("repo:{PUBLIC_OWNER}/{PUBLIC_NAME} in:title \"{search_title}\"");
    let Some(resp) = begin(api.graphql(FIND_DISCUSSION_QUERY, json!({ "query": query }))) else {
        return;
    };
    let Some(data) = graphql_common(&resp) else {
        return;
    };
    let nodes = at(data, &["search", "nodes"]).and_then(Value::as_array);
    let count = nodes.map_or(0, Vec::len);
    let exact = nodes.is_some_and(|n| {
        n.iter()
            .any(|node| node.get("title").and_then(Value::as_str) == Some(title))
    });
    println!("  node count: {count}");
    println!("  exact title match: {exact}");
    print_shape("data", data);
}

fn main() {
    print!("Run only the conditional-request probes (7a-7c, 6 requests)? [Y/n]: ");
    let _ = std::io::Write::flush(&mut std::io::stdout());
    let mut answer = String::new();
    let _ = std::io::stdin().read_line(&mut answer);
    let conditional_only = !answer.trim().eq_ignore_ascii_case("n");

    let token = match rpassword::prompt_password("GitHub token (input hidden): ") {
        Ok(t) if !t.trim().is_empty() => t.trim().to_string(),
        _ => {
            println!("no token provided");
            std::process::exit(1);
        }
    };
    let mut api = match Api::new(token) {
        Ok(api) => api,
        Err(kind) => {
            println!("client setup failed: {kind}");
            std::process::exit(1);
        }
    };

    if conditional_only {
        probe_conditional(&mut api);
        println!();
        println!("== done: {} requests ==", api.requests);
        return;
    }

    probe_user(&mut api);
    let notifications = probe_notifications(&mut api);
    probe_subjects(notifications.as_ref());
    probe_release(&mut api, notifications.as_ref());
    let (issue, pull, discussion) = probe_lookup(&mut api);

    match issue {
        Some(n) => probe_conversation(
            &mut api,
            "5b. GraphQL IssueConversation (cli/cli)",
            ISSUE_QUERY,
            "issue",
            n,
        ),
        None => println!("\n== 5b. skipped: no issue found =="),
    }
    match pull {
        Some(n) => probe_conversation(
            &mut api,
            "5c. GraphQL PullRequestConversation (cli/cli)",
            PULL_REQUEST_QUERY,
            "pullRequest",
            n,
        ),
        None => println!("\n== 5c. skipped: no pull request found =="),
    }
    match discussion {
        Some((_, title)) => probe_find_discussion(&mut api, &title),
        None => {
            announce("6. GraphQL FindDiscussion (cli/cli)");
            println!("  no discussion found");
        }
    }

    println!();
    println!("== done: {} requests ==", api.requests);
}
