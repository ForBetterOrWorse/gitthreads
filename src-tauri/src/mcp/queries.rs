//! Read-only queries behind the MCP tools. Plain functions over a `Connection`, with no MCP types.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};

use regex::Regex;
use rusqlite::{Connection, params};
use serde::Serialize;

use crate::config::Config;
use crate::db::{self, ReadOnlyOpenError, account, agent_access, conversations, threads};
use crate::dto::{
    AttentionCategory, Conversation, ConversationItem, ConversationKind, ConversationState,
    EntryKind, EventKind, Minimized, SubjectType, Thread,
};
use crate::links;
use crate::storage::{AccountPaths, active_account};

pub const DEFAULT_LIMIT: i64 = 50;
pub const MAX_LIMIT: i64 = 200;
/// Top-level conversation items returned by `get_thread`. Older items are dropped.
pub const MAX_CONVERSATION_ITEMS: usize = 50;

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum McpQueryError {
    #[error("GitThreads isn't signed in. Open GitThreads and sign in, then try again.")]
    NotSignedIn,
    #[error(
        "GitThreads was updated and uses a new data format. Ask the user to restart GitThreads, then try again."
    )]
    DataOlderThanServer,
    #[error(
        "GitThreads was updated after this MCP server started, and the server can't read the new data format. Ask the user to restart this MCP server in their MCP client, then try again."
    )]
    DataNewerThanServer,
    #[error("No thread with this ID is in the GitThreads inbox.")]
    ThreadNotFound,
    #[error(
        "This thread is about a security advisory, and the user hasn't let AI agents read those. Ask the user to open it in GitThreads."
    )]
    SecurityThreadHidden,
    #[error("Couldn't read the GitThreads data: {0}")]
    Other(String),
}

impl From<rusqlite::Error> for McpQueryError {
    fn from(error: rusqlite::Error) -> Self {
        McpQueryError::Other(error.to_string())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum View {
    #[default]
    Inbox,
    Attention,
    Bookmarked,
    Reminders,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ListThreadsInput {
    pub view: Option<View>,
    pub category: Option<AttentionCategory>,
    pub repo: Option<String>,
    pub unread_only: Option<bool>,
    pub limit: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentAccount {
    pub login: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
pub struct CategoryCount {
    pub total: i64,
    pub unread: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxSummary {
    pub last_updated_at: Option<String>,
    pub account: AgentAccount,
    pub mock_mode: bool,
    pub unread_count: i64,
    pub attention: BTreeMap<&'static str, CategoryCount>,
    pub bookmarked_count: i64,
    pub hidden_security_threads: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentThread {
    #[serde(flatten)]
    pub thread: Thread,
    pub html_url: Option<String>,
    pub has_cached_conversation: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadList {
    pub last_updated_at: Option<String>,
    pub total: usize,
    pub hidden_security_threads: usize,
    pub threads: Vec<AgentThread>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadDetail {
    pub last_updated_at: Option<String>,
    pub thread: AgentThread,
    pub latest_comment_body: Option<String>,
    pub conversation: Option<AgentConversation>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentConversation {
    pub kind: ConversationKind,
    pub state: Option<ConversationState>,
    pub fetched_for_updated_at: String,
    pub is_stale: bool,
    pub omitted_items: usize,
    pub items: Vec<AgentConversationItem>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(untagged)]
pub enum AgentConversationItem {
    Entry(AgentEntry),
    Event(AgentEvent),
    Commit(AgentCommit),
}

/// A commit pushed to a pull request. `author` is the GitHub login, else the name in the commit's author line.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentCommit {
    #[serde(rename = "type")]
    pub tag: &'static str,
    pub author: Option<String>,
    pub abbreviated_oid: String,
    pub headline: String,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentEntry {
    #[serde(rename = "type")]
    pub kind: EntryKind,
    pub author: Option<String>,
    pub created_at: String,
    pub text: String,
    pub review_state: Option<String>,
    pub on_behalf_of: Vec<String>,
    /// Set when a maintainer minimized the comment on GitHub, so `text` is a body GitHub collapses. `None` when the entry is not minimized.
    pub minimized: Option<Minimized>,
    pub children: Vec<AgentConversationItem>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentEvent {
    #[serde(rename = "type")]
    pub tag: &'static str,
    #[serde(flatten)]
    pub kind: EventKind,
    pub actor: Option<String>,
    pub created_at: String,
}

/// Opens the database read-only and maps open failures to the tool errors.
/// The signed-in account's database under `data_dir`. The pointer file is read on every call,
/// and the folder name comes only from the id it parses to. A missing or unparseable pointer,
/// a missing folder, and a folder marked `erase-pending` all mean not signed in.
pub fn account_database(
    data_dir: Option<&Path>,
    config: &Config,
) -> Result<PathBuf, McpQueryError> {
    let data_dir = data_dir.ok_or(McpQueryError::NotSignedIn)?;
    let accounts_root = data_dir.join(&config.accounts_dir_name);
    let pointer = data_dir.join(&config.active_account_file_name);
    let id = active_account::resolve(&pointer, &accounts_root).ok_or(McpQueryError::NotSignedIn)?;
    Ok(AccountPaths::new(&accounts_root, id).database())
}

pub fn open(path: &Path) -> Result<Connection, McpQueryError> {
    db::open_read_only(path).map_err(|error| match error {
        ReadOnlyOpenError::Missing => McpQueryError::NotSignedIn,
        ReadOnlyOpenError::VersionMismatch { found } if found < db::SCHEMA_VERSION => {
            McpQueryError::DataOlderThanServer
        }
        ReadOnlyOpenError::VersionMismatch { .. } => McpQueryError::DataNewerThanServer,
        ReadOnlyOpenError::Sqlite(error) => error.into(),
    })
}

struct Context {
    login: String,
    last_updated_at: Option<String>,
}

fn context(conn: &Connection) -> Result<Context, McpQueryError> {
    let row = account::get(conn)?.ok_or(McpQueryError::NotSignedIn)?;
    let poll = account::poll_state::get(conn)?;
    Ok(Context {
        login: row.account.login,
        last_updated_at: poll.last_success_at,
    })
}

/// The name GitHub gives the temporary private fork of an advisory: the repository's name, then the
/// advisory's id.
const ADVISORY_FORK: &str = "-ghsa(-[23456789cfghjmpqrvwx]{4}){3}$";

/// Whether the thread can tell an agent about a vulnerability that isn't public: an advisory, a
/// credit on one, or anything in an advisory's private fork, where the fix is written. A Dependabot
/// alert isn't one, because it reports a published vulnerability.
fn is_about_advisory(thread: &Thread, advisory_fork: &Regex) -> bool {
    thread.subject_type == SubjectType::RepositoryAdvisory
        || thread.reason == "security_advisory_credit"
        || advisory_fork.is_match(&thread.repo_name)
}

struct AgentRows {
    /// The rows of the app's lists that the user lets agents read.
    visible: Vec<Thread>,
    /// How many inbox rows are left out. It counts the whole inbox whatever a tool call asks for, so
    /// an agent can't find an advisory's repository by filtering.
    hidden: usize,
}

fn agent_rows(conn: &Connection) -> Result<AgentRows, McpQueryError> {
    let rows = threads::list_for_ui(conn)?;
    if agent_access::allows_security_advisories(conn)? {
        return Ok(AgentRows {
            visible: rows,
            hidden: 0,
        });
    }
    let advisory_fork = advisory_fork_pattern();
    let (hidden, visible): (Vec<Thread>, Vec<Thread>) = rows
        .into_iter()
        .partition(|thread| is_about_advisory(thread, &advisory_fork));
    Ok(AgentRows {
        visible,
        hidden: hidden.iter().filter(|thread| !thread.is_done).count(),
    })
}

fn advisory_fork_pattern() -> Regex {
    Regex::new(ADVISORY_FORK).expect("ADVISORY_FORK is a valid pattern")
}

pub fn inbox_summary(conn: &Connection, mock_mode: bool) -> Result<InboxSummary, McpQueryError> {
    let ctx = context(conn)?;
    let AgentRows {
        visible: rows,
        hidden,
    } = agent_rows(conn)?;
    let mut attention: BTreeMap<&'static str, CategoryCount> = AttentionCategory::ALL
        .iter()
        .map(|category| (category.as_str(), CategoryCount::default()))
        .collect();
    for thread in rows.iter().filter(|thread| !thread.is_done) {
        for item in &thread.attention {
            let count = attention.entry(item.category.as_str()).or_default();
            count.total += 1;
            count.unread += i64::from(item.unread);
        }
    }
    Ok(InboxSummary {
        last_updated_at: ctx.last_updated_at,
        account: AgentAccount { login: ctx.login },
        mock_mode,
        unread_count: threads::count_unread(&rows),
        attention,
        bookmarked_count: rows.iter().filter(|thread| thread.bookmarked).count() as i64,
        hidden_security_threads: hidden,
    })
}

fn matches(thread: &Thread, input: &ListThreadsInput) -> bool {
    let in_view = match input.view.unwrap_or_default() {
        View::Inbox => !thread.is_done,
        View::Attention => !thread.is_done && !thread.attention.is_empty(),
        View::Bookmarked => thread.bookmarked,
        View::Reminders => thread.reminder.is_some(),
    };
    in_view
        && input.category.is_none_or(|category| {
            thread
                .attention
                .iter()
                .any(|item| item.category == category)
        })
        && input
            .repo
            .as_deref()
            .is_none_or(|repo| thread.repo_full_name.eq_ignore_ascii_case(repo))
        && (!input.unread_only.unwrap_or(false) || thread.unread)
}

fn cached_conversation_ids(conn: &Connection) -> Result<HashSet<String>, McpQueryError> {
    let mut stmt = conn.prepare("SELECT thread_id FROM conversation")?;
    let ids = stmt
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<HashSet<String>>>()?;
    Ok(ids)
}

fn html_url(conn: &Connection, id: &str) -> Result<Option<String>, McpQueryError> {
    let Some(fields) = threads::link_fields(conn, id)? else {
        return Ok(None);
    };
    Ok(links::thread_html_url(
        &fields.repo_html_url,
        fields.subject_type,
        fields.subject_url.as_deref(),
        fields.subject_number,
        fields.subject_html_url.as_deref(),
    )
    .ok())
}

fn agent_thread(
    conn: &Connection,
    thread: Thread,
    cached: &HashSet<String>,
) -> Result<AgentThread, McpQueryError> {
    Ok(AgentThread {
        html_url: html_url(conn, &thread.id)?,
        has_cached_conversation: cached.contains(&thread.id),
        thread,
    })
}

pub fn list_threads(
    conn: &Connection,
    input: &ListThreadsInput,
) -> Result<ThreadList, McpQueryError> {
    let ctx = context(conn)?;
    let limit = input.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT) as usize;
    let AgentRows { visible, hidden } = agent_rows(conn)?;
    let matching: Vec<Thread> = visible
        .into_iter()
        .filter(|thread| matches(thread, input))
        .collect();
    let total = matching.len();
    let cached = cached_conversation_ids(conn)?;
    let threads = matching
        .into_iter()
        .take(limit)
        .map(|thread| agent_thread(conn, thread, &cached))
        .collect::<Result<_, _>>()?;
    Ok(ThreadList {
        last_updated_at: ctx.last_updated_at,
        total,
        hidden_security_threads: hidden,
        threads,
    })
}

/// The inbox row that the notification `thread_id` belongs to. A row the app doesn't show, neither
/// in the inbox nor bookmarked nor with a reminder, counts as not found. The conversation and latest
/// comment are those stored under the row's id.
pub fn get_thread(conn: &Connection, thread_id: &str) -> Result<ThreadDetail, McpQueryError> {
    let ctx = context(conn)?;
    let thread = threads::list_for_ui_ids(conn, &[thread_id.to_owned()])?
        .pop()
        .ok_or(McpQueryError::ThreadNotFound)?;
    if is_about_advisory(&thread, &advisory_fork_pattern())
        && !agent_access::allows_security_advisories(conn)?
    {
        return Err(McpQueryError::SecurityThreadHidden);
    }
    let latest_comment_body: Option<String> = conn.query_row(
        "SELECT latest_comment_body FROM thread WHERE id = ?1",
        params![thread.id],
        |row| row.get(0),
    )?;
    let conversation = conversations::get(conn, &thread.id)?.and_then(|stored| {
        let conversation = serde_json::from_str::<Conversation>(&stored.payload_json).ok()?;
        let is_stale = !stored.is_current_for(&thread.updated_at);
        Some(agent_conversation(conversation, is_stale))
    });
    let cached = cached_conversation_ids(conn)?;
    Ok(ThreadDetail {
        last_updated_at: ctx.last_updated_at,
        thread: agent_thread(conn, thread, &cached)?,
        latest_comment_body,
        conversation,
    })
}

fn agent_conversation(conversation: Conversation, is_stale: bool) -> AgentConversation {
    let omitted_items = conversation
        .items
        .len()
        .saturating_sub(MAX_CONVERSATION_ITEMS);
    AgentConversation {
        kind: conversation.kind,
        state: conversation.state,
        is_stale,
        fetched_for_updated_at: conversation.fetched_for_updated_at,
        omitted_items,
        items: conversation
            .items
            .into_iter()
            .skip(omitted_items)
            .map(agent_item)
            .collect(),
    }
}

fn agent_item(item: ConversationItem) -> AgentConversationItem {
    match item {
        ConversationItem::Entry(entry) => AgentConversationItem::Entry(AgentEntry {
            kind: entry.kind,
            author: entry.author.map(|author| author.login),
            created_at: entry.created_at,
            text: html_to_text(entry.body_html.as_str()),
            review_state: entry.review_state,
            on_behalf_of: entry.on_behalf_of,
            minimized: entry.minimized,
            children: entry.children.into_iter().map(agent_item).collect(),
        }),
        ConversationItem::Event(event) => AgentConversationItem::Event(AgentEvent {
            tag: "event",
            kind: event.kind,
            actor: event.actor,
            created_at: event.created_at,
        }),
        ConversationItem::Commit(commit) => AgentConversationItem::Commit(AgentCommit {
            tag: "commit",
            author: commit
                .author
                .map(|author| author.login)
                .or(commit.author_name),
            abbreviated_oid: commit.abbreviated_oid,
            headline: commit.headline,
            created_at: commit.created_at,
        }),
    }
}

const BLOCK_END: &str =
    r"(?i)(<br\s*/?>|</(?:p|li|pre|h[1-6]|div|tr|blockquote|ul|ol|table|details|summary)\s*>)";

/// Reduces GitHub's rendered `bodyHtml` to plain text: block ends become line breaks, every tag
/// is removed (script and style content with it), entities are decoded, and blank-line runs collapse.
pub fn html_to_text(html: &str) -> String {
    // Compiled per call: a shared static would need `std::sync`, which the module boundary grep forbids.
    let block_end = Regex::new(BLOCK_END).expect("BLOCK_END is a valid pattern");
    let marked = block_end.replace_all(html, "$1\n");
    let cleaned = ammonia::Builder::empty().clean(&marked).to_string();
    // `&amp;` last, so `&amp;lt;` decodes to `&lt;` instead of `<`.
    let decoded = cleaned
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ")
        .replace('\u{a0}', " ")
        .replace("&amp;", "&");
    let mut text = String::new();
    let mut blank_run = 0;
    for line in decoded.lines().map(str::trim_end) {
        if line.trim().is_empty() {
            blank_run += 1;
            continue;
        }
        if !text.is_empty() {
            text.push_str(if blank_run > 0 { "\n\n" } else { "\n" });
        }
        blank_run = 0;
        text.push_str(line);
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::test_support::temp_db;

    struct Row {
        id: &'static str,
        repo: &'static str,
        updated_at: &'static str,
        category: Option<&'static str>,
        unread_remote: bool,
        local_unread: bool,
        bookmarked: bool,
        is_done: bool,
    }

    impl Row {
        fn new(id: &'static str, updated_at: &'static str) -> Self {
            Row {
                id,
                repo: "octo/app",
                updated_at,
                category: None,
                unread_remote: false,
                local_unread: false,
                bookmarked: false,
                is_done: false,
            }
        }
    }

    fn seed_account(conn: &Connection) {
        conn.execute(
            "INSERT INTO account (id, login, avatar_url, poll_last_success_at)
             VALUES (7, 'octo', 'https://a/1', '2026-11-17T08:00:00Z')",
            [],
        )
        .unwrap();
    }

    fn insert(conn: &Connection, row: &Row) {
        let (owner, name) = row.repo.split_once('/').unwrap();
        conn.execute(
            "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, subject_type, subject_title, subject_url, subject_number, reason,
                unread_remote, local_unread, updated_at, bookmarked, is_done, activity_at)
             VALUES (?1, ?2, ?3, ?4, 0, ?5, 'Issue', ?6, ?7, 12, 'mention',
                ?8, ?9, ?10, ?11, ?12, ?10)",
            params![
                row.id,
                row.repo,
                owner,
                name,
                format!("https://github.com/{}", row.repo),
                format!("Title {}", row.id),
                format!("https://api.github.com/repos/{}/issues/12", row.repo),
                row.unread_remote,
                row.local_unread,
                row.updated_at,
                row.bookmarked,
                row.is_done,
            ],
        )
        .unwrap();
        if let Some(category) = row.category {
            conn.execute(
                "INSERT INTO attention_event (thread_id, event_id, category, created_at, read)
                 VALUES (?1, 'e1', ?2, ?3, ?4)",
                params![
                    row.id,
                    category,
                    row.updated_at,
                    !(row.unread_remote || row.local_unread)
                ],
            )
            .unwrap();
        }
    }

    fn seeded() -> (tempfile::TempDir, Connection) {
        let (dir, conn) = temp_db();
        seed_account(&conn);
        let rows = [
            Row {
                category: Some("mention"),
                unread_remote: true,
                ..Row::new("a", "2026-11-17T07:00:00Z")
            },
            Row {
                category: Some("mention"),
                ..Row::new("b", "2026-11-17T06:00:00Z")
            },
            Row {
                category: Some("approval-requested"),
                local_unread: true,
                repo: "Other/Lib",
                ..Row::new("c", "2026-11-17T05:00:00Z")
            },
            Row {
                category: Some("security-alert"),
                unread_remote: true,
                is_done: true,
                ..Row::new("d", "2026-11-17T04:00:00Z")
            },
            Row {
                bookmarked: true,
                is_done: true,
                ..Row::new("e", "2026-11-17T03:00:00Z")
            },
            Row {
                bookmarked: true,
                unread_remote: true,
                ..Row::new("f", "2026-11-17T09:00:00Z")
            },
            Row {
                is_done: true,
                ..Row::new("g", "2026-11-17T02:00:00Z")
            },
        ];
        for row in &rows {
            insert(&conn, row);
        }
        (dir, conn)
    }

    fn ids(list: &ThreadList) -> Vec<&str> {
        list.threads
            .iter()
            .map(|thread| thread.thread.id.as_str())
            .collect()
    }

    fn list(conn: &Connection, input: ListThreadsInput) -> ThreadList {
        list_threads(conn, &input).unwrap()
    }

    #[test]
    fn should_summarize_counts_like_the_app() {
        let (_dir, conn) = seeded();
        let summary = inbox_summary(&conn, true).unwrap();
        assert_eq!(
            summary.unread_count,
            threads::unread_item_count(&conn).unwrap()
        );
        assert_eq!(summary.unread_count, 3);
        assert_eq!(summary.account.login, "octo");
        assert!(summary.mock_mode);
        assert_eq!(
            summary.last_updated_at.as_deref(),
            Some("2026-11-17T08:00:00Z")
        );
        assert_eq!(
            summary.attention["mention"],
            CategoryCount {
                total: 2,
                unread: 1
            }
        );
        assert_eq!(
            summary.attention["approval-requested"],
            CategoryCount {
                total: 1,
                unread: 1
            }
        );
        assert_eq!(
            summary.attention["security-alert"],
            CategoryCount::default()
        );
        assert_eq!(summary.attention["team-mention"], CategoryCount::default());
        assert_eq!(
            summary.attention.keys().copied().collect::<Vec<_>>(),
            [
                "approval-requested",
                "assign",
                "mention",
                "review-requested",
                "security-alert",
                "team-mention",
                "team-review-requested"
            ]
        );
        assert_eq!(summary.bookmarked_count, 2);
    }

    #[test]
    fn should_serialize_the_summary_in_camel_case() {
        let (_dir, conn) = seeded();
        let value = serde_json::to_value(inbox_summary(&conn, false).unwrap()).unwrap();
        assert_eq!(value["unreadCount"], 3);
        assert_eq!(value["bookmarkedCount"], 2);
        assert_eq!(value["mockMode"], false);
        assert_eq!(value["attention"]["mention"]["total"], 2);
    }

    /// Four security rows beside the seeded ones: an advisory, a pull request in an advisory's private
    /// fork, a credit whose subject type the app doesn't know, and a Dependabot alert.
    fn seed_security_rows(conn: &Connection) {
        let rows = [
            (
                "advisory",
                "octo/vault",
                "RepositoryAdvisory",
                "comment",
                true,
            ),
            (
                "fork-pr",
                "octo/engine-ghsa-x854-cvjg-vx26",
                "PullRequest",
                "review_requested",
                false,
            ),
            (
                "credit",
                "octo/parser",
                "Other",
                "security_advisory_credit",
                false,
            ),
            (
                "dependabot",
                "octo/site",
                "RepositoryVulnerabilityAlert",
                "security_alert",
                false,
            ),
        ];
        for (id, repo, subject_type, reason, bookmarked) in rows {
            insert(
                conn,
                &Row {
                    repo,
                    bookmarked,
                    unread_remote: true,
                    category: Some("security-alert"),
                    ..Row::new(id, "2026-11-17T01:00:00Z")
                },
            );
            conn.execute(
                "UPDATE thread SET subject_type = ?2, reason = ?3 WHERE id = ?1",
                params![id, subject_type, reason],
            )
            .unwrap();
        }
        threads::set_reminder(
            conn,
            &["fork-pr".to_owned()],
            "2026-11-18T09:00:00Z".parse().unwrap(),
        )
        .unwrap();
    }

    const HIDDEN: [(&str, &str); 3] = [
        ("advisory", "octo/vault"),
        ("fork-pr", "octo/engine"),
        ("credit", "octo/parser"),
    ];
    const VIEWS: [View; 4] = [
        View::Inbox,
        View::Attention,
        View::Bookmarked,
        View::Reminders,
    ];

    #[test]
    fn should_keep_security_advisories_from_agents_until_the_user_allows_them() {
        let (_dir, conn) = seeded();
        seed_security_rows(&conn);

        for view in VIEWS {
            let result = list(
                &conn,
                ListThreadsInput {
                    view: Some(view),
                    ..Default::default()
                },
            );
            let text = serde_json::to_string(&result).unwrap();
            for (id, repo) in HIDDEN {
                assert!(!text.contains(&format!("Title {id}")), "{view:?} {id}");
                assert!(!text.contains(repo), "{view:?} {repo}");
            }
            assert_eq!(result.total, result.threads.len(), "{view:?}");
        }
        for (id, _) in HIDDEN {
            assert_eq!(
                get_thread(&conn, id).unwrap_err(),
                McpQueryError::SecurityThreadHidden,
                "{id}"
            );
        }
        assert!(get_thread(&conn, "dependabot").is_ok());
        let summary = inbox_summary(&conn, false).unwrap();
        assert_eq!(summary.hidden_security_threads, 3);
        assert_eq!(summary.attention["security-alert"].total, 1);
        assert_eq!(summary.unread_count, 4);
        assert_eq!(summary.bookmarked_count, 2);
    }

    #[test]
    fn should_show_security_advisories_to_agents_once_the_user_allows_them() {
        let (_dir, conn) = seeded();
        seed_security_rows(&conn);
        agent_access::set_allows_security_advisories(&conn, true).unwrap();

        let result = list(&conn, ListThreadsInput::default());

        for (id, _) in HIDDEN {
            assert!(ids(&result).contains(&id), "{id}");
            assert!(get_thread(&conn, id).is_ok(), "{id}");
        }
        assert_eq!(result.hidden_security_threads, 0);
    }

    #[test]
    fn should_not_reveal_the_repository_of_a_hidden_advisory_through_a_filter() {
        let (_dir, conn) = seeded();
        seed_security_rows(&conn);
        let in_repo = |repo: &str| {
            list(
                &conn,
                ListThreadsInput {
                    repo: Some(repo.into()),
                    ..Default::default()
                },
            )
        };

        let (with_advisory, unknown) = (in_repo("octo/vault"), in_repo("octo/nothing"));

        assert_eq!(with_advisory, unknown);
        assert_eq!(with_advisory.hidden_security_threads, 3);
    }

    #[test]
    fn should_list_the_inbox_newest_first_by_default() {
        let (_dir, conn) = seeded();
        let result = list(&conn, ListThreadsInput::default());
        assert_eq!(ids(&result), ["f", "a", "b", "c"]);
        assert_eq!(result.total, 4);
        assert_eq!(
            result.last_updated_at.as_deref(),
            Some("2026-11-17T08:00:00Z")
        );
    }

    #[test]
    fn should_list_attention_and_bookmarked_views() {
        let (_dir, conn) = seeded();
        let attention = list(
            &conn,
            ListThreadsInput {
                view: Some(View::Attention),
                ..Default::default()
            },
        );
        assert_eq!(ids(&attention), ["a", "b", "c"]);
        let bookmarked = list(
            &conn,
            ListThreadsInput {
                view: Some(View::Bookmarked),
                ..Default::default()
            },
        );
        assert_eq!(ids(&bookmarked), ["f", "e"]);
    }

    #[test]
    fn should_list_threads_with_a_reminder_done_or_not_with_its_time() {
        let (_dir, conn) = seeded();
        let due_at = "2026-11-18T09:00:00Z";
        let reminded = ["a".to_owned(), "g".to_owned()];
        threads::set_reminder(&conn, &reminded, due_at.parse().unwrap()).unwrap();

        let reminders = list(
            &conn,
            ListThreadsInput {
                view: Some(View::Reminders),
                ..Default::default()
            },
        );

        assert_eq!(ids(&reminders), ["a", "g"]);
        let value = serde_json::to_value(&reminders).unwrap();
        for thread in value["threads"].as_array().unwrap() {
            assert_eq!(thread["reminder"]["dueAt"], due_at);
        }
    }

    #[test]
    fn should_filter_by_category_repo_and_unread() {
        let (_dir, conn) = seeded();
        let category = list(
            &conn,
            ListThreadsInput {
                view: Some(View::Attention),
                category: Some(AttentionCategory::Mention),
                ..Default::default()
            },
        );
        assert_eq!(ids(&category), ["a", "b"]);
        let repo = list(
            &conn,
            ListThreadsInput {
                repo: Some("other/lib".into()),
                ..Default::default()
            },
        );
        assert_eq!(ids(&repo), ["c"]);
        let unread = list(
            &conn,
            ListThreadsInput {
                unread_only: Some(true),
                ..Default::default()
            },
        );
        assert_eq!(ids(&unread), ["f", "a", "c"]);
    }

    #[test]
    fn should_clamp_the_limit_and_count_the_total_before_it() {
        let (_dir, conn) = seeded();
        let one = list(
            &conn,
            ListThreadsInput {
                limit: Some(1),
                ..Default::default()
            },
        );
        assert_eq!(ids(&one), ["f"]);
        assert_eq!(one.total, 4);
        let zero = list(
            &conn,
            ListThreadsInput {
                limit: Some(0),
                ..Default::default()
            },
        );
        assert_eq!(zero.threads.len(), 1);
        let negative = list(
            &conn,
            ListThreadsInput {
                limit: Some(-5),
                ..Default::default()
            },
        );
        assert_eq!(negative.threads.len(), 1);
    }

    #[test]
    fn should_default_to_50_and_cap_at_200() {
        let (_dir, conn) = temp_db();
        seed_account(&conn);
        let ids: Vec<String> = (0..250).map(|n| format!("t{n:03}")).collect();
        for id in &ids {
            let id: &'static str = Box::leak(id.clone().into_boxed_str());
            insert(&conn, &Row::new(id, "2026-11-17T07:00:00Z"));
        }
        let default = list(&conn, ListThreadsInput::default());
        assert_eq!(default.threads.len(), 50);
        assert_eq!(default.total, 250);
        let capped = list(
            &conn,
            ListThreadsInput {
                limit: Some(1000),
                ..Default::default()
            },
        );
        assert_eq!(capped.threads.len(), 200);
    }

    #[test]
    fn should_add_the_html_url_and_cache_flag() {
        let (_dir, conn) = seeded();
        conversations::put(&conn, "a", "2026-11-17T07:00:00Z", 1, "{}", 0).unwrap();
        let result = list(&conn, ListThreadsInput::default());
        let a = &result.threads[1];
        assert_eq!(
            a.html_url.as_deref(),
            Some("https://github.com/octo/app/issues/12")
        );
        assert!(a.has_cached_conversation);
        assert!(!result.threads[0].has_cached_conversation);
    }

    fn entry(
        kind: EntryKind,
        body_html: &str,
        children: Vec<ConversationItem>,
    ) -> ConversationItem {
        ConversationItem::Entry(crate::dto::ConversationEntry {
            kind,
            id: "x".into(),
            author: Some(crate::dto::ConversationAuthor {
                login: "hubot".into(),
                avatar_url: "https://a/2".into(),
                is_bot: false,
                association: None,
            }),
            created_at: "2026-11-17T01:00:00Z".into(),
            body_html: serde_json::from_value(body_html.into()).unwrap(),
            review_state: None,
            on_behalf_of: Vec::new(),
            path: None,
            diff_hunk: None,
            previous_review_state: None,
            minimized: None,
            truncated: false,
            children,
        })
    }

    fn store_conversation(
        conn: &Connection,
        id: &str,
        fetched_for: &str,
        items: Vec<ConversationItem>,
    ) {
        let conversation = Conversation {
            thread_id: id.into(),
            kind: ConversationKind::Issue,
            title: "Title".into(),
            number: Some(12),
            state: Some(ConversationState::Open),
            close_reason: None,
            html_url: "https://github.com/octo/app/issues/12".into(),
            items,
            branch: None,
            ci_run: None,
            project_events: None,
            replies_missing: false,
            fetched_for_updated_at: fetched_for.into(),
        };
        conversations::test_support::put_in_current_format(
            conn,
            id,
            fetched_for,
            &serde_json::to_string(&conversation).unwrap(),
        );
    }

    #[test]
    fn should_return_the_latest_comment_and_null_conversation_for_an_unopened_thread() {
        let (_dir, conn) = seeded();
        conn.execute(
            "UPDATE thread SET latest_comment_body = '@octo please look' WHERE id = 'a'",
            [],
        )
        .unwrap();
        let detail = get_thread(&conn, "a").unwrap();
        assert_eq!(
            detail.latest_comment_body.as_deref(),
            Some("@octo please look")
        );
        assert_eq!(detail.conversation, None);
        assert!(!detail.thread.has_cached_conversation);
        let value = serde_json::to_value(&detail).unwrap();
        assert!(value["conversation"].is_null());
        assert_eq!(value["thread"]["id"], "a");
    }

    #[test]
    fn should_return_a_cached_conversation_as_plain_text() {
        let (_dir, conn) = seeded();
        store_conversation(
            &conn,
            "a",
            "2026-11-17T07:00:00Z",
            vec![
                entry(
                    EntryKind::Post,
                    "<p>Hello <strong>world</strong> &amp; <code>&lt;div&gt;</code></p>\n<p>Second</p>",
                    vec![],
                ),
                entry(
                    EntryKind::Review,
                    "<p>Looks good</p>",
                    vec![entry(EntryKind::Comment, "<p>nit</p>", vec![])],
                ),
                ConversationItem::Event(crate::dto::ConversationEvent {
                    tag: crate::dto::EventTag::Event,
                    id: "e".into(),
                    kind: EventKind::ReviewRequested {
                        subject: Some("acme/core-team".into()),
                    },
                    actor: Some("octo".into()),
                    created_at: "2026-11-17T02:00:00Z".into(),
                }),
            ],
        );
        let conversation = get_thread(&conn, "a").unwrap().conversation.unwrap();
        assert!(!conversation.is_stale);
        assert_eq!(conversation.omitted_items, 0);
        let value = serde_json::to_value(&conversation).unwrap();
        let text = value.to_string();
        assert!(!text.contains("<p>") && !text.contains("<strong>"));
        assert_eq!(value["items"][0]["type"], "post");
        assert_eq!(value["items"][0]["author"], "hubot");
        assert_eq!(value["items"][0]["text"], "Hello world & <div>\n\nSecond");
        assert_eq!(value["items"][1]["children"][0]["text"], "nit");
        assert_eq!(value["items"][2]["type"], "event");
        assert_eq!(value["items"][2]["event"], "reviewRequested");
        assert_eq!(value["items"][2]["actor"], "octo");
        assert_eq!(value["items"][2]["subject"], "acme/core-team");
        assert_eq!(value["kind"], "issue");
        assert_eq!(value["state"], "open");
    }

    #[test]
    fn should_tell_an_agent_that_a_comment_was_minimized_and_why() {
        let minimized = |reason: Option<&str>| {
            let ConversationItem::Entry(mut item) = entry(EntryKind::Comment, "<p>x</p>", vec![])
            else {
                unreachable!()
            };
            item.minimized = Some(Minimized {
                reason: reason.map(str::to_owned),
            });
            serde_json::to_value(agent_item(ConversationItem::Entry(item))).unwrap()
        };
        assert_eq!(minimized(Some("spam"))["minimized"]["reason"], "spam");
        let no_reason = minimized(None);
        assert!(no_reason["minimized"].is_object());
        assert!(no_reason["minimized"]["reason"].is_null());
        let visible =
            serde_json::to_value(agent_item(entry(EntryKind::Comment, "<p>x</p>", vec![])))
                .unwrap();
        assert!(visible["minimized"].is_null());
    }

    #[test]
    fn should_mark_a_conversation_stale_when_the_thread_is_newer() {
        let (_dir, conn) = seeded();
        store_conversation(&conn, "a", "2026-11-17T06:30:00Z", vec![]);
        let detail = get_thread(&conn, "a").unwrap();
        assert!(detail.conversation.unwrap().is_stale);
        assert!(detail.thread.has_cached_conversation);
    }

    #[test]
    fn should_read_a_pull_request_by_the_id_of_any_of_its_notifications() {
        let (_dir, conn) = temp_db();
        seed_account(&conn);
        insert(&conn, &Row::new("own", "2026-11-17T06:00:00Z"));
        insert(&conn, &Row::new("run", "2026-11-17T07:00:00Z"));
        conn.execute_batch(
            "UPDATE thread SET subject_type = 'PullRequest', latest_comment_body = 'Ship it'
             WHERE id = 'own';
             UPDATE thread SET subject_type = 'CheckSuite', subject_number = NULL, ci_pr_number = 12,
                 ci_pr_checked_for = updated_at, ci_outcome = 'failure'
             WHERE id = 'run';",
        )
        .unwrap();
        // The failed run moves the row, so only a copy read for the run's time is current.
        for (fetched_for, is_stale) in [
            ("2026-11-17T06:00:00Z", true),
            ("2026-11-17T07:00:00Z", false),
        ] {
            store_conversation(&conn, "own", fetched_for, vec![]);

            let detail = get_thread(&conn, "run").unwrap();

            assert_eq!(detail.thread.thread.id, "own");
            assert_eq!(detail.latest_comment_body.as_deref(), Some("Ship it"));
            assert_eq!(
                detail.conversation.unwrap().is_stale,
                is_stale,
                "{fetched_for}"
            );
        }
    }

    #[test]
    fn should_keep_the_last_50_items_and_count_the_omitted() {
        let (_dir, conn) = seeded();
        let items = (0..60)
            .map(|n| entry(EntryKind::Comment, &format!("<p>c{n}</p>"), vec![]))
            .collect();
        store_conversation(&conn, "a", "2026-11-17T07:00:00Z", items);
        let conversation = get_thread(&conn, "a").unwrap().conversation.unwrap();
        assert_eq!(conversation.omitted_items, 10);
        assert_eq!(conversation.items.len(), 50);
        let AgentConversationItem::Entry(first) = &conversation.items[0] else {
            panic!("expected an entry");
        };
        assert_eq!(first.text, "c10");
    }

    #[test]
    fn should_report_an_unknown_or_done_thread_as_not_found() {
        let (_dir, conn) = seeded();
        assert_eq!(
            get_thread(&conn, "missing").unwrap_err(),
            McpQueryError::ThreadNotFound
        );
        assert_eq!(
            get_thread(&conn, "g").unwrap_err(),
            McpQueryError::ThreadNotFound
        );
    }

    #[test]
    fn should_report_not_signed_in_without_an_account_row() {
        let (_dir, conn) = temp_db();
        assert_eq!(
            inbox_summary(&conn, false).unwrap_err(),
            McpQueryError::NotSignedIn
        );
        assert_eq!(
            list_threads(&conn, &ListThreadsInput::default()).unwrap_err(),
            McpQueryError::NotSignedIn
        );
    }

    #[test]
    fn should_report_not_signed_in_when_the_database_holds_threads_but_no_account() {
        let (_dir, conn) = temp_db();
        seed_account(&conn);
        insert(&conn, &Row::new("a", "2026-11-16T06:00:00Z"));
        conn.execute("DELETE FROM account", []).unwrap();
        assert_eq!(
            inbox_summary(&conn, false).unwrap_err(),
            McpQueryError::NotSignedIn
        );
        assert_eq!(
            list_threads(&conn, &ListThreadsInput::default()).unwrap_err(),
            McpQueryError::NotSignedIn
        );
        assert_eq!(
            get_thread(&conn, "a").unwrap_err(),
            McpQueryError::NotSignedIn
        );
    }

    #[test]
    fn should_map_open_failures_to_tool_errors() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("absent.sqlite3");
        assert_eq!(open(&path).unwrap_err(), McpQueryError::NotSignedIn);
        assert!(!path.exists());
    }

    #[test]
    fn should_report_data_newer_than_the_server() {
        let (dir, writer) = temp_db();
        writer
            .pragma_update(None, "user_version", db::SCHEMA_VERSION + 1)
            .unwrap();
        drop(writer);
        let error = open(&dir.path().join("test.sqlite3")).unwrap_err();
        assert_eq!(error, McpQueryError::DataNewerThanServer);
        assert_eq!(
            error.to_string(),
            "GitThreads was updated after this MCP server started, and the server can't read the new data format. Ask the user to restart this MCP server in their MCP client, then try again."
        );
    }

    #[test]
    fn should_report_data_older_than_the_server() {
        let (dir, writer) = temp_db();
        writer
            .pragma_update(None, "user_version", db::SCHEMA_VERSION - 1)
            .unwrap();
        drop(writer);
        let error = open(&dir.path().join("test.sqlite3")).unwrap_err();
        assert_eq!(error, McpQueryError::DataOlderThanServer);
        assert_eq!(
            error.to_string(),
            "GitThreads was updated and uses a new data format. Ask the user to restart GitThreads, then try again."
        );
    }

    #[test]
    fn should_leave_the_database_bytes_unchanged_after_every_query() {
        let (dir, writer) = seeded();
        store_conversation(&writer, "a", "2026-11-17T07:00:00Z", vec![]);
        writer
            .pragma_update(None, "wal_checkpoint", "TRUNCATE")
            .unwrap();
        drop(writer);
        let path = dir.path().join("test.sqlite3");
        let before = std::fs::read(&path).unwrap();

        let conn = open(&path).unwrap();
        inbox_summary(&conn, false).unwrap();
        list_threads(&conn, &ListThreadsInput::default()).unwrap();
        get_thread(&conn, "a").unwrap();
        assert!(
            conn.execute("UPDATE thread SET local_unread = 1", [])
                .is_err()
        );
        drop(conn);

        assert_eq!(std::fs::read(&path).unwrap(), before);
    }

    #[test]
    fn should_reduce_html_to_text() {
        assert_eq!(
            html_to_text("<script>alert(1)</script><style>p{}</style><p>a</p><p>b</p>"),
            "a\nb"
        );
        assert_eq!(html_to_text("one<br>two"), "one\ntwo");
        assert_eq!(html_to_text("<p>x</p>\n\n\n\n<p>y</p>"), "x\n\ny");
        assert_eq!(html_to_text("&amp;lt; is escaped"), "&lt; is escaped");
        assert_eq!(
            html_to_text("<ul><li>one</li><li>two</li></ul>"),
            "one\ntwo"
        );
        assert_eq!(html_to_text("a&nbsp;b"), "a b");
    }
}
