use std::collections::{HashMap, HashSet};

use jiff::Timestamp;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::{ActionPerformed, NotificationExt};

use crate::db::account;
use crate::db::alert_rules::{
    BOOKMARKED, NEED_ATTENTION, ORGANIZATIONS, PEOPLE, REMINDERS, VIEWER, YOUR_ISSUES, YOUR_PRS,
};
use crate::db::attention_events::AttentionEventKey;
use crate::db::threads::{self, AlertRow};
use crate::dto::{
    AlertClicked, AlertRule, AlertScope, AlertTarget, AttentionCategory, OwnerType, SubjectState,
    SubjectType, Thread,
};
use crate::state::{AppState, lock_db};
use crate::window;

const ALERT_CLICKED_EVENT: &str = "alert-clicked";

/// Why a thread raises an alert.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AlertKind {
    NeedAttention(AttentionCategory),
    PullRequestMerged,
    PullRequestClosed,
    IssueClosed,
    /// New activity in an unread authored pull request, or a workflow run of one.
    YourPullRequest,
    /// New activity in an unread authored issue.
    YourIssue,
    Bookmarked,
    /// New activity in a repository whose group, owner, and repo rules are all On. Holds the repo full name.
    Repo(String),
}

impl AlertKind {
    /// The trigger's place in the order they are tried, the lower the better.
    fn rank(&self) -> u8 {
        match self {
            AlertKind::NeedAttention(_) => 0,
            AlertKind::PullRequestMerged
            | AlertKind::PullRequestClosed
            | AlertKind::IssueClosed
            | AlertKind::YourPullRequest
            | AlertKind::YourIssue => 1,
            AlertKind::Bookmarked => 2,
            AlertKind::Repo(_) => 3,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AlertItem {
    pub thread_id: String,
    pub kind: AlertKind,
    pub title: String,
}

pub fn category_label(category: AttentionCategory) -> &'static str {
    match category {
        AttentionCategory::Mention => "Mentioned you",
        AttentionCategory::TeamMention => "Mentioned your team",
        AttentionCategory::ReviewRequested => "Requested your review",
        AttentionCategory::TeamReviewRequested => "Requested your team's review",
        AttentionCategory::Assign => "Assigned to you",
        AttentionCategory::ApprovalRequested => "Approval requested",
        AttentionCategory::SecurityAlert => "Security alert",
    }
}

fn kind_label(kind: &AlertKind) -> &str {
    match kind {
        AlertKind::NeedAttention(category) => category_label(*category),
        AlertKind::PullRequestMerged => "Pull request merged",
        AlertKind::PullRequestClosed => "Pull request closed",
        AlertKind::IssueClosed => "Issue closed",
        AlertKind::YourPullRequest => "Your pull request",
        AlertKind::YourIssue => "Your issue",
        AlertKind::Bookmarked => "Bookmarked thread",
        AlertKind::Repo(full_name) => full_name,
    }
}

pub(crate) fn is_strictly_newer(candidate: &str, baseline: &str) -> bool {
    match (
        candidate.parse::<Timestamp>(),
        baseline.parse::<Timestamp>(),
    ) {
        (Ok(candidate), Ok(baseline)) => candidate > baseline,
        _ => false,
    }
}

/// The group a repository owner sits under.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OwnerGroup {
    Viewer,
    People,
    Organizations,
}

impl OwnerGroup {
    fn key(self) -> &'static str {
        match self {
            OwnerGroup::Viewer => VIEWER,
            OwnerGroup::People => PEOPLE,
            OwnerGroup::Organizations => ORGANIZATIONS,
        }
    }

    /// The account's own login is You (logins compare case-insensitively), other user accounts are
    /// People, and everything else is Organizations.
    pub fn of(owner: &str, owner_type: OwnerType, account_login: &str) -> Self {
        if owner.eq_ignore_ascii_case(account_login) {
            OwnerGroup::Viewer
        } else if owner_type == OwnerType::User {
            OwnerGroup::People
        } else {
            OwnerGroup::Organizations
        }
    }
}

/// The one list a thread belongs to. Mirrors `homeOf` in `src/inbox/home-of.ts`; the test
/// `should_match_the_ui_rules_fixture` keeps the two in step.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Home {
    Attention,
    YourPrs,
    YourIssues,
    Repo,
}

/// `has_whole_thread_event` is true when the thread has an uncleared approval-requested or
/// security-alert event.
pub fn home_of(row: &AlertRow, has_whole_thread_event: bool) -> Home {
    if has_whole_thread_event {
        Home::Attention
    } else if (row.is_author && row.subject_type == SubjectType::PullRequest)
        || row.is_from_viewer_pr
    {
        Home::YourPrs
    } else if row.is_author && row.subject_type == SubjectType::Issue {
        Home::YourIssues
    } else {
        Home::Repo
    }
}

/// The alert rules of one account. A row alerts only when every row above it in the nav tree is On.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AlertRules {
    rules: HashMap<(AlertScope, String), bool>,
}

impl AlertRules {
    /// `rows` holds every group and category rule (`alert_rules::list` applies the defaults) and the
    /// stored owner and repo rules.
    pub fn from_rows(rows: &[AlertRule]) -> Self {
        Self {
            rules: rows
                .iter()
                .map(|rule| ((rule.scope, rule.key.to_lowercase()), rule.enabled))
                .collect(),
        }
    }

    fn stored(&self, scope: AlertScope, key: &str) -> Option<bool> {
        self.rules.get(&(scope, key.to_lowercase())).copied()
    }

    /// A group or category row, which always has a rule.
    fn fixed(&self, scope: AlertScope, key: &str) -> bool {
        self.stored(scope, key)
            .expect("every group and category row has a rule")
    }

    /// An owner or repo with no stored rule is On.
    fn open(&self, scope: AlertScope, key: &str) -> bool {
        self.stored(scope, key).unwrap_or(true)
    }

    pub fn resolve_category(&self, category: AttentionCategory) -> bool {
        self.fixed(AlertScope::Group, NEED_ATTENTION)
            && self.fixed(AlertScope::Category, category.as_str())
    }

    /// Only Your PRs and Your issues are authored lists.
    pub fn resolve_authored(&self, home: Home) -> bool {
        let key = match home {
            Home::YourPrs => YOUR_PRS,
            Home::YourIssues => YOUR_ISSUES,
            Home::Attention | Home::Repo => return false,
        };
        self.fixed(AlertScope::Group, key)
    }

    pub fn resolve_bookmarked(&self) -> bool {
        self.fixed(AlertScope::Group, BOOKMARKED)
    }

    /// No other rule affects a reminder.
    pub fn resolve_reminders(&self) -> bool {
        self.fixed(AlertScope::Group, REMINDERS)
    }

    pub fn resolve_repo(&self, owner_group: OwnerGroup, owner: &str, repo: &str) -> bool {
        self.fixed(AlertScope::Group, owner_group.key())
            && self.open(AlertScope::Owner, owner)
            && self.open(AlertScope::Repo, repo)
    }
}

/// What new activity in a thread of an authored list alerts as.
fn authored_kind(home: Home) -> Option<AlertKind> {
    match home {
        Home::YourPrs => Some(AlertKind::YourPullRequest),
        Home::YourIssues => Some(AlertKind::YourIssue),
        Home::Attention | Home::Repo => None,
    }
}

/// What a closed or merged subject alerts as, when the state turned from open to merged or closed.
fn closed_kind(row: &AlertRow, previous: Option<&AlertRow>) -> Option<AlertKind> {
    if !row.is_author
        || previous.and_then(|previous| previous.subject_state) != Some(SubjectState::Open)
    {
        return None;
    }
    match (row.subject_type, row.subject_state?) {
        (SubjectType::PullRequest, SubjectState::Merged) => Some(AlertKind::PullRequestMerged),
        (SubjectType::PullRequest, SubjectState::Closed) => Some(AlertKind::PullRequestClosed),
        (SubjectType::Issue, SubjectState::Closed) => Some(AlertKind::IssueClosed),
        _ => None,
    }
}

/// Inbox rows that raise an alert this tick, at most one alert per row. Each notification that is not
/// Done is compared with what it was before the tick, and qualifies for the first trigger that
/// matches:
///
/// 1. Need attention: an uncleared attention event that was not stored before the tick, created
///    after the previous successful poll, in a category that resolves On. A team review request
///    has no alert rule and never alerts.
/// 2. Your PRs and Your issues: an authored pull request or issue that was open before and is now
///    merged or closed, or that has new activity while unread, when its group resolves On. A state
///    that was unknown before is no event. A workflow run of the user's pull request counts as new
///    activity in Your PRs.
/// 3. Bookmarked: new activity in an unread notification of a bookmarked row, when Bookmarked is On.
/// 4. Owner or repo: new activity in an unread thread whose home is its repo, when its group,
///    owner, and repo rules are all On. A row lifted to another list alerts through that list, with
///    every notification of the row.
///
/// Of the notifications of one row, the one with the best trigger in the order above raises the
/// row's alert, and on a tie the newest.
///
/// New activity is a real update (`activity_at`) newer than the thread had before the tick. Every
/// trigger also needs the event to be newer than the previous successful poll. Without one
/// nothing can be shown to be newer, so nothing qualifies.
pub fn new_alert_items(
    before: &[AlertRow],
    after: &[AlertRow],
    before_keys: &[AttentionEventKey],
    after_keys: &[AttentionEventKey],
    last_success_at: Option<&str>,
    rules: &AlertRules,
    account_login: &str,
) -> Vec<AlertItem> {
    let Some(last_success_at) = last_success_at else {
        return Vec::new();
    };
    let before: HashMap<&str, &AlertRow> =
        before.iter().map(|row| (row.id.as_str(), row)).collect();
    let stored: HashSet<(&str, &str)> = before_keys
        .iter()
        .map(|key| (key.thread_id.as_str(), key.event_id.as_str()))
        .collect();
    // The first category in nav order among each thread's new events that resolve On.
    let mut new_events: HashMap<&str, AttentionCategory> = HashMap::new();
    for key in after_keys {
        let is_new = key.category.is_alertable()
            && !stored.contains(&(key.thread_id.as_str(), key.event_id.as_str()))
            && is_strictly_newer(&key.created_at, last_success_at)
            && rules.resolve_category(key.category);
        if is_new {
            new_events
                .entry(key.thread_id.as_str())
                .and_modify(|category| *category = (*category).min(key.category))
                .or_insert(key.category);
        }
    }
    let whole_thread: HashSet<&str> = after_keys
        .iter()
        .filter(|key| key.category.is_whole_thread())
        .map(|key| key.thread_id.as_str())
        .collect();
    // The keys of the rows lifted to Need attention.
    let lifted: HashSet<&str> = after
        .iter()
        .filter(|row| whole_thread.contains(row.id.as_str()))
        .map(|row| row.row_key.as_str())
        .collect();
    let qualified = after.iter().filter(|row| !row.is_done).filter_map(|row| {
        let previous = before.get(row.id.as_str()).copied();
        let is_new_activity = row.unread
            && is_strictly_newer(&row.activity_at, last_success_at)
            && previous
                .is_none_or(|previous| is_strictly_newer(&row.activity_at, &previous.activity_at));
        let need_attention = || {
            new_events
                .get(row.id.as_str())
                .map(|category| AlertKind::NeedAttention(*category))
        };
        let authored = || {
            // An approval request or security alert on the thread does not mute its list.
            let list = home_of(row, false);
            closed_kind(row, previous)
                .or_else(|| authored_kind(list).filter(|_| is_new_activity))
                .filter(|_| rules.resolve_authored(list))
        };
        let bookmarked = || {
            (row.bookmarked && is_new_activity && rules.resolve_bookmarked())
                .then_some(AlertKind::Bookmarked)
        };
        let repo = || {
            let group = OwnerGroup::of(&row.repo_owner, row.owner_type, account_login);
            (is_new_activity
                && home_of(row, lifted.contains(row.row_key.as_str())) == Home::Repo
                && rules.resolve_repo(group, &row.repo_owner, &row.repo_full_name))
            .then(|| AlertKind::Repo(row.repo_full_name.clone()))
        };
        let kind = need_attention()
            .or_else(authored)
            .or_else(bookmarked)
            .or_else(repo)?;
        Some((row, kind))
    });
    // One per row, in the order the rows first qualify.
    let mut best: Vec<(&AlertRow, AlertKind)> = Vec::new();
    let mut places: HashMap<&str, usize> = HashMap::new();
    for (row, kind) in qualified {
        let Some(&place) = places.get(row.row_key.as_str()) else {
            places.insert(&row.row_key, best.len());
            best.push((row, kind));
            continue;
        };
        let (held, held_kind) = &best[place];
        let is_better = kind.rank() < held_kind.rank()
            || (kind.rank() == held_kind.rank()
                && is_strictly_newer(&row.activity_at, &held.activity_at));
        if is_better {
            best[place] = (row, kind);
        }
    }
    best.into_iter()
        .map(|(row, kind)| AlertItem {
            thread_id: row.id.clone(),
            kind,
            title: row.title.clone(),
        })
        .collect()
}

/// More alertable items than this raise one summary desktop alert instead of one each.
const MAX_SINGLE_ALERTS: usize = 3;

/// One desktop alert to show. `extra` is the data the alert carries, which says what it points at.
#[derive(Debug, Clone, PartialEq)]
pub struct PlannedAlert {
    pub title: String,
    pub body: Option<String>,
    pub extra: Vec<(&'static str, serde_json::Value)>,
}

/// One desktop alert per item (thread title, then why it alerted), or a single summary when there
/// are more than `MAX_SINGLE_ALERTS` items.
pub fn plan_alerts(items: &[AlertItem], account_id: i64) -> Vec<PlannedAlert> {
    if items.len() > MAX_SINGLE_ALERTS {
        return vec![PlannedAlert {
            title: format!("{} new notifications", items.len()),
            body: None,
            extra: vec![("summary", json!(true)), ("accountId", json!(account_id))],
        }];
    }
    items
        .iter()
        .map(|item| {
            let category = match &item.kind {
                AlertKind::NeedAttention(category) => json!(category),
                _ => serde_json::Value::Null,
            };
            PlannedAlert {
                title: item.title.clone(),
                body: Some(kind_label(&item.kind).to_owned()),
                extra: vec![
                    ("threadId", json!(item.thread_id)),
                    ("category", category),
                    ("accountId", json!(account_id)),
                ],
            }
        })
        .collect()
}

/// One desktop alert per inbox row whose reminder came due, or a single summary when there are more
/// than `MAX_SINGLE_ALERTS` rows.
pub fn plan_reminder_alerts(rows: &[Thread], account_id: i64) -> Vec<PlannedAlert> {
    let shared = [("reminder", json!(true)), ("accountId", json!(account_id))];
    if rows.len() > MAX_SINGLE_ALERTS {
        return vec![PlannedAlert {
            title: format!("{} reminders due", rows.len()),
            body: None,
            extra: shared.to_vec(),
        }];
    }
    rows.iter()
        .map(|row| {
            let mut extra = shared.to_vec();
            extra.push(("threadId", json!(row.id)));
            PlannedAlert {
                title: row.title.clone(),
                body: Some("Reminder".to_owned()),
                extra,
            }
        })
        .collect()
}

/// Raises the desktop alerts for sync activity.
pub fn raise(app: &AppHandle, items: &[AlertItem], account_id: i64) {
    show(app, plan_alerts(items, account_id));
}

/// Shows desktop alerts through the notification plugin. The webview is never involved, so it needs
/// no notification permission.
pub fn show(app: &AppHandle, alerts: Vec<PlannedAlert>) {
    for alert in alerts {
        let mut builder = app.notification().builder().title(alert.title);
        if let Some(body) = alert.body {
            builder = builder.body(body);
        }
        for (key, value) in alert.extra {
            builder = builder.extra(key, value);
        }
        let _ = builder.show();
    }
}

/// Maps the data a clicked desktop alert carried to what the UI should show. Anything that is not
/// a thread or reminder alert of the signed-in account opens the summary: a desktop alert left in
/// Notification Center by another account, a click while signed out, or a payload the plugin could
/// not report.
pub fn click_target(extra: &HashMap<String, Value>, active_account_id: Option<i64>) -> AlertTarget {
    let thread_target = || {
        if extra.get("accountId")?.as_i64()? != active_account_id? {
            return None;
        }
        if extra.get("reminder") == Some(&Value::Bool(true)) {
            let thread_id = extra.get("threadId").and_then(Value::as_str);
            return Some(AlertTarget::Reminder {
                thread_id: thread_id.map(str::to_owned),
            });
        }
        let thread_id = extra.get("threadId")?.as_str()?.to_owned();
        let category = match extra.get("category")? {
            Value::Null => None,
            value => Some(serde_json::from_value(value.clone()).ok()?),
        };
        Some(AlertTarget::Thread {
            thread_id,
            category,
        })
    };
    if extra.get("summary") == Some(&Value::Bool(true)) {
        return AlertTarget::Summary;
    }
    thread_target().unwrap_or(AlertTarget::Summary)
}

/// Brings the main window forward and tells the UI which desktop alert was clicked.
pub fn on_alert_action(app: &AppHandle, performed: &ActionPerformed) {
    if performed.action_id() != "tap" {
        return;
    }
    window::show_main(app);
    let active_account_id = {
        let state = app.state::<AppState>();
        let db = lock_db(&state.db);
        db.as_ref()
            .and_then(|conn| account::get(conn).ok().flatten())
            .map(|row| row.account.id)
    };
    let empty = HashMap::new();
    let extra = performed.notification().map_or(&empty, |n| n.extra());
    let _ = app.emit(
        ALERT_CLICKED_EVENT,
        AlertClicked {
            target: click_target(extra, active_account_id),
        },
    );
}

pub fn update_badge(app: &AppHandle, unread_count: i64) {
    if let Some(window) = window::main_window(app) {
        let count = (unread_count > 0).then_some(unread_count);
        let _ = window.set_badge_count(count);
    }
}

/// Recomputes the unread count from the database and shows it. Safe to call at any time; a
/// signed-out or closed database clears the badge.
pub fn refresh_badge(app: &AppHandle) {
    let state = app.state::<AppState>();
    let unread = {
        let db = lock_db(&state.db);
        db.as_ref().and_then(|conn| {
            account::get(conn).ok().flatten()?;
            threads::unread_item_count(conn).ok()
        })
    };
    update_badge(app, unread.unwrap_or(0));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::alert_rules::defaults;

    const LAST: Option<&str> = Some("2026-11-16T06:00:00Z");
    const NEW: &str = "2026-11-16T07:00:00Z";
    const OLD: &str = "2026-11-16T05:00:00Z";
    const ME: &str = "octo";

    fn row(id: &str) -> AlertRow {
        AlertRow {
            id: id.to_owned(),
            row_key: id.to_owned(),
            title: format!("Title {id}"),
            is_done: false,
            activity_at: OLD.to_owned(),
            unread: true,
            bookmarked: false,
            is_author: false,
            is_from_viewer_pr: false,
            subject_type: SubjectType::Issue,
            subject_state: Some(SubjectState::Open),
            repo_full_name: "acme/web".to_owned(),
            repo_owner: "acme".to_owned(),
            owner_type: OwnerType::Organization,
        }
    }

    fn key(
        thread_id: &str,
        event_id: &str,
        category: AttentionCategory,
        created_at: &str,
    ) -> AttentionEventKey {
        AttentionEventKey {
            thread_id: thread_id.to_owned(),
            event_id: event_id.to_owned(),
            category,
            created_at: created_at.to_owned(),
        }
    }

    fn mention_key(thread_id: &str, event_id: &str, created_at: &str) -> AttentionEventKey {
        key(thread_id, event_id, AttentionCategory::Mention, created_at)
    }

    fn rules(overrides: &[(AlertScope, &str, bool)]) -> AlertRules {
        let mut rows = defaults();
        for (scope, key, enabled) in overrides {
            match rows.iter_mut().find(|r| r.scope == *scope && r.key == *key) {
                Some(rule) => rule.enabled = *enabled,
                None => rows.push(AlertRule {
                    scope: *scope,
                    key: (*key).to_owned(),
                    enabled: *enabled,
                }),
            }
        }
        AlertRules::from_rows(&rows)
    }

    fn alerts_with(before: &[AlertRow], after: &[AlertRow], rules: &AlertRules) -> Vec<AlertItem> {
        new_alert_items(before, after, &[], &[], LAST, rules, ME)
    }

    fn alerts(before: &[AlertRow], after: &[AlertRow]) -> Vec<AlertItem> {
        alerts_with(before, after, &rules(&[]))
    }

    /// Alerts for threads `1` and `2` (rows only, no state change) given the attention events
    /// stored before and after the tick.
    fn event_alerts_with(
        before_keys: &[AttentionEventKey],
        after_keys: &[AttentionEventKey],
        rules: &AlertRules,
    ) -> Vec<AlertItem> {
        let rows = [row("1"), row("2")];
        new_alert_items(&rows, &rows, before_keys, after_keys, LAST, rules, ME)
    }

    fn event_alerts(
        before_keys: &[AttentionEventKey],
        after_keys: &[AttentionEventKey],
    ) -> Vec<AlertItem> {
        event_alerts_with(before_keys, after_keys, &rules(&[]))
    }

    fn item(id: &str, kind: AlertKind) -> AlertItem {
        AlertItem {
            thread_id: id.to_owned(),
            kind,
            title: format!("Title {id}"),
        }
    }

    fn need(id: &str, category: AttentionCategory) -> AlertItem {
        item(id, AlertKind::NeedAttention(category))
    }

    fn group_on(key: &'static str) -> (AlertScope, &'static str, bool) {
        (AlertScope::Group, key, true)
    }

    // Resolution

    #[test]
    fn should_not_resolve_a_child_on_under_an_off_parent() {
        let category = rules(&[(AlertScope::Group, NEED_ATTENTION, false)]);
        assert!(!category.resolve_category(AttentionCategory::Mention));
        let repo = rules(&[
            (AlertScope::Owner, "acme", true),
            (AlertScope::Repo, "acme/web", true),
        ]);
        assert!(!repo.resolve_repo(OwnerGroup::Organizations, "acme", "acme/web"));
    }

    #[test]
    fn should_not_resolve_a_child_off_under_an_on_parent() {
        let category = rules(&[(AlertScope::Category, "security-alert", false)]);
        assert!(!category.resolve_category(AttentionCategory::SecurityAlert));
        assert!(category.resolve_category(AttentionCategory::ApprovalRequested));
        let owner = rules(&[group_on(ORGANIZATIONS), (AlertScope::Owner, "acme", false)]);
        assert!(!owner.resolve_repo(OwnerGroup::Organizations, "acme", "acme/web"));
        assert!(owner.resolve_repo(OwnerGroup::Organizations, "other", "other/web"));
    }

    #[test]
    fn should_resolve_authored_subjects_through_their_group() {
        let prs = rules(&[group_on(YOUR_PRS)]);
        assert!(prs.resolve_authored(Home::YourPrs));
        assert!(!prs.resolve_authored(Home::YourIssues));
        let issues = rules(&[group_on(YOUR_ISSUES)]);
        assert!(issues.resolve_authored(Home::YourIssues));
        assert!(!issues.resolve_authored(Home::Repo));
    }

    #[test]
    fn should_alert_for_a_workflow_run_of_the_users_pull_request_through_your_prs() {
        let run = AlertRow {
            is_from_viewer_pr: true,
            subject_type: SubjectType::CheckSuite,
            subject_state: None,
            activity_at: NEW.to_owned(),
            ..row("1")
        };
        let after = [run];

        assert_eq!(
            alerts_with(&[], &after, &rules(&[group_on(YOUR_PRS)])),
            vec![item("1", AlertKind::YourPullRequest)]
        );
        assert!(alerts_with(&[], &after, &rules(&[group_on(ORGANIZATIONS)])).is_empty());
    }

    #[test]
    fn should_resolve_a_repo_only_when_group_owner_and_repo_are_all_on() {
        let org = OwnerGroup::Organizations;
        let group = rules(&[group_on(ORGANIZATIONS)]);
        assert!(group.resolve_repo(org, "acme", "acme/web"));
        assert!(!group.resolve_repo(OwnerGroup::People, "bob", "bob/x"));
        let repo_off = rules(&[
            group_on(ORGANIZATIONS),
            (AlertScope::Repo, "acme/web", false),
        ]);
        assert!(!repo_off.resolve_repo(org, "acme", "acme/web"));
        assert!(repo_off.resolve_repo(org, "acme", "acme/api"));
        let all_on = rules(&[
            group_on(ORGANIZATIONS),
            (AlertScope::Owner, "acme", true),
            (AlertScope::Repo, "acme/web", true),
        ]);
        assert!(all_on.resolve_repo(org, "acme", "acme/web"));
    }

    #[test]
    fn should_count_missing_owner_and_repo_rows_as_on() {
        let r = rules(&[group_on(VIEWER)]);
        assert!(r.resolve_repo(OwnerGroup::Viewer, "octo", "octo/me"));
        assert!(r.resolve_repo(OwnerGroup::Viewer, "octo", "octo/other"));
    }

    #[test]
    fn should_compare_owner_and_repo_keys_case_insensitively() {
        let r = rules(&[
            group_on(ORGANIZATIONS),
            (AlertScope::Owner, "Acme", true),
            (AlertScope::Repo, "Acme/Web", false),
        ]);
        assert!(!r.resolve_repo(OwnerGroup::Organizations, "acme", "acme/web"));
        assert!(r.resolve_repo(OwnerGroup::Organizations, "ACME", "acme/api"));
    }

    // Need attention

    #[test]
    fn should_alert_when_a_check_stores_a_new_attention_event() {
        let after = [mention_key("1", "c1", "2026-11-16T06:00:01Z")];

        assert_eq!(
            event_alerts(&[], &after),
            vec![need("1", AttentionCategory::Mention)]
        );
    }

    #[test]
    fn should_alert_on_a_new_event_in_a_thread_that_already_has_one() {
        let old = mention_key("1", "c1", "2026-11-16T06:00:01Z");
        let after = [old.clone(), mention_key("1", "c2", NEW)];

        assert_eq!(
            event_alerts(&[old], &after),
            vec![need("1", AttentionCategory::Mention)]
        );
    }

    #[test]
    fn should_not_alert_for_an_event_a_check_sees_again() {
        let stored = [mention_key("1", "c1", NEW)];

        assert!(event_alerts(&stored, &stored).is_empty());
    }

    #[test]
    fn should_not_alert_for_old_backlog_surfacing_through_a_check() {
        let after = [
            mention_key("1", "c1", "2026-11-16T05:59:59Z"),
            mention_key("2", "c2", "2026-11-16T06:00:00Z"),
        ];

        assert!(event_alerts(&[], &after).is_empty());
    }

    #[test]
    fn should_compare_event_times_as_instants_across_offsets() {
        let after = [key(
            "1",
            "n1",
            AttentionCategory::ApprovalRequested,
            "2026-11-16T07:30:00+02:00",
        )];

        assert!(event_alerts(&[], &after).is_empty());
    }

    #[test]
    fn should_alert_only_for_categories_that_resolve_on() {
        let after = [
            key("1", "a", AttentionCategory::ReviewRequested, NEW),
            key("2", "b", AttentionCategory::Assign, NEW),
        ];
        let assign_off = rules(&[(AlertScope::Category, "assign", false)]);

        assert_eq!(
            event_alerts(&[], &after),
            vec![
                need("1", AttentionCategory::ReviewRequested),
                need("2", AttentionCategory::Assign)
            ]
        );
        assert_eq!(
            event_alerts_with(&[], &after, &assign_off),
            vec![need("1", AttentionCategory::ReviewRequested)]
        );
    }

    #[test]
    fn should_never_alert_for_a_team_review_request() {
        let after = [
            key("1", "a", AttentionCategory::TeamReviewRequested, NEW),
            key("2", "b", AttentionCategory::TeamReviewRequested, NEW),
            key("2", "c", AttentionCategory::Assign, NEW),
        ];
        assert_eq!(
            event_alerts(&[], &after),
            vec![need("2", AttentionCategory::Assign)]
        );
    }

    #[test]
    fn should_alert_with_the_first_category_in_nav_order_among_a_threads_new_events() {
        let after = [
            key("1", "s", AttentionCategory::SecurityAlert, NEW),
            key("1", "r", AttentionCategory::ReviewRequested, NEW),
            mention_key("1", "m", NEW),
        ];

        assert_eq!(
            event_alerts(&[], &after),
            vec![need("1", AttentionCategory::Mention)]
        );
    }

    #[test]
    fn should_not_alert_for_a_done_thread() {
        let mut done = row("1");
        done.is_done = true;
        let after = [mention_key("1", "c1", NEW)];

        assert!(new_alert_items(&[], &[done], &[], &after, LAST, &rules(&[]), ME).is_empty());
    }

    #[test]
    fn should_not_alert_without_a_previous_success_time() {
        let after = [mention_key("1", "c1", NEW)];

        assert!(new_alert_items(&[], &[row("1")], &[], &after, None, &rules(&[]), ME).is_empty());
    }

    #[test]
    fn should_not_alert_when_the_event_time_is_unparseable() {
        let after = [mention_key("1", "c1", "yesterday")];

        assert!(event_alerts(&[], &after).is_empty());
    }

    // Your PRs and Your issues

    fn authored(id: &str, subject_type: SubjectType, state: Option<SubjectState>) -> AlertRow {
        AlertRow {
            is_author: true,
            subject_type,
            subject_state: state,
            ..row(id)
        }
    }

    fn authored_rules() -> AlertRules {
        rules(&[group_on(YOUR_PRS), group_on(YOUR_ISSUES)])
    }

    #[test]
    fn should_alert_once_when_an_authored_subject_is_merged_or_closed() {
        let open_pr = authored("1", SubjectType::PullRequest, Some(SubjectState::Open));
        let open_issue = authored("2", SubjectType::Issue, Some(SubjectState::Open));
        let open_pr_2 = authored("3", SubjectType::PullRequest, Some(SubjectState::Open));
        let before = [open_pr, open_issue, open_pr_2];
        let after = [
            authored("1", SubjectType::PullRequest, Some(SubjectState::Merged)),
            authored("2", SubjectType::Issue, Some(SubjectState::Closed)),
            authored("3", SubjectType::PullRequest, Some(SubjectState::Closed)),
        ];

        let first = alerts_with(&before, &after, &authored_rules());

        assert_eq!(
            first,
            vec![
                item("1", AlertKind::PullRequestMerged),
                item("2", AlertKind::IssueClosed),
                item("3", AlertKind::PullRequestClosed),
            ]
        );
        assert!(alerts_with(&after, &after, &authored_rules()).is_empty());
    }

    #[test]
    fn should_not_alert_for_a_closed_subject_unless_its_group_resolves_on() {
        let before = [authored(
            "1",
            SubjectType::PullRequest,
            Some(SubjectState::Open),
        )];
        let after = [authored(
            "1",
            SubjectType::PullRequest,
            Some(SubjectState::Merged),
        )];

        assert!(alerts(&before, &after).is_empty());
        let issues_only = rules(&[group_on(YOUR_ISSUES)]);
        assert!(alerts_with(&before, &after, &issues_only).is_empty());
        assert_eq!(
            alerts_with(&before, &after, &rules(&[group_on(YOUR_PRS)])),
            vec![item("1", AlertKind::PullRequestMerged)]
        );
    }

    #[test]
    fn should_not_alert_when_the_previous_state_was_unknown() {
        let before = [authored("1", SubjectType::PullRequest, None)];
        let after = [authored(
            "1",
            SubjectType::PullRequest,
            Some(SubjectState::Merged),
        )];

        assert!(alerts_with(&before, &after, &authored_rules()).is_empty());
        assert!(alerts_with(&[], &after, &authored_rules()).is_empty());
    }

    #[test]
    fn should_not_alert_when_the_user_did_not_author_the_subject() {
        let before = [row("1")];
        let after = [AlertRow {
            subject_type: SubjectType::PullRequest,
            subject_state: Some(SubjectState::Merged),
            ..row("1")
        }];

        assert!(alerts_with(&before, &after, &authored_rules()).is_empty());
    }

    #[test]
    fn should_alert_on_new_activity_in_an_unread_authored_thread_only_when_its_group_is_on() {
        let mut pr_before = authored("1", SubjectType::PullRequest, Some(SubjectState::Open));
        pr_before.activity_at = OLD.to_owned();
        let mut pr = pr_before.clone();
        pr.activity_at = NEW.to_owned();
        let mut issue = authored("2", SubjectType::Issue, Some(SubjectState::Open));
        issue.activity_at = NEW.to_owned();
        let before = [pr_before];
        let after = [pr.clone(), issue.clone()];

        assert!(alerts(&before, &after).is_empty());
        assert_eq!(
            alerts_with(&before, &after, &authored_rules()),
            vec![
                item("1", AlertKind::YourPullRequest),
                item("2", AlertKind::YourIssue)
            ]
        );
        assert_eq!(
            alerts_with(&before, &after, &rules(&[group_on(YOUR_ISSUES)])),
            vec![item("2", AlertKind::YourIssue)]
        );
        assert!(alerts_with(&after, &after, &authored_rules()).is_empty());
        pr.unread = false;
        assert!(alerts_with(&before, &[pr], &authored_rules()).is_empty());
    }

    #[test]
    fn should_alert_once_for_an_authored_thread_that_merged_with_new_activity() {
        let mut before = authored("1", SubjectType::PullRequest, Some(SubjectState::Open));
        before.activity_at = OLD.to_owned();
        let mut after = authored("1", SubjectType::PullRequest, Some(SubjectState::Merged));
        after.activity_at = NEW.to_owned();

        assert_eq!(
            alerts_with(&[before], &[after], &authored_rules()),
            vec![item("1", AlertKind::PullRequestMerged)]
        );
    }

    #[test]
    fn should_not_raise_a_repo_alert_for_an_authored_thread() {
        let mut pr = authored("1", SubjectType::PullRequest, Some(SubjectState::Open));
        pr.activity_at = NEW.to_owned();
        let repo_on = rules(&[group_on(ORGANIZATIONS)]);

        assert!(alerts_with(&[], &[pr], &repo_on).is_empty());
    }

    #[test]
    fn should_not_raise_a_repo_alert_for_a_thread_lifted_by_a_whole_thread_event() {
        let mut thread = row("1");
        thread.activity_at = NEW.to_owned();
        let repo_on = rules(&[
            group_on(ORGANIZATIONS),
            (AlertScope::Category, "approval-requested", false),
            (AlertScope::Category, "security-alert", false),
        ]);
        let lifted_by = |category| {
            let events = [key("1", "n", category, OLD)];
            new_alert_items(&[], &[thread.clone()], &[], &events, LAST, &repo_on, ME)
        };

        assert!(lifted_by(AttentionCategory::ApprovalRequested).is_empty());
        assert!(lifted_by(AttentionCategory::SecurityAlert).is_empty());
        // An event category leaves the thread in its repo, so the repo rule still applies.
        assert_eq!(
            lifted_by(AttentionCategory::Mention),
            vec![item("1", AlertKind::Repo("acme/web".to_owned()))]
        );
    }

    #[test]
    fn should_raise_a_repo_alert_again_once_a_lifting_event_is_cleared() {
        let mut thread = row("1");
        thread.activity_at = NEW.to_owned();
        let repo_on = rules(&[group_on(ORGANIZATIONS)]);

        // A cleared event is absent from `alert_keys`, so the thread is back in its repo.
        assert_eq!(
            new_alert_items(&[], &[thread], &[], &[], LAST, &repo_on, ME),
            vec![item("1", AlertKind::Repo("acme/web".to_owned()))]
        );
    }

    #[test]
    fn should_place_each_thread_in_one_home() {
        let pr = authored("1", SubjectType::PullRequest, None);
        let issue = authored("2", SubjectType::Issue, None);
        let discussion = authored("3", SubjectType::Discussion, None);

        assert_eq!(home_of(&pr, false), Home::YourPrs);
        assert_eq!(home_of(&issue, false), Home::YourIssues);
        assert_eq!(home_of(&discussion, false), Home::Repo);
        assert_eq!(home_of(&row("4"), false), Home::Repo);
        assert_eq!(home_of(&pr, true), Home::Attention);
        assert_eq!(home_of(&row("4"), true), Home::Attention);
    }

    // Bookmarked

    fn bookmarked(id: &str, activity_at: &str) -> AlertRow {
        AlertRow {
            bookmarked: true,
            activity_at: activity_at.to_owned(),
            ..row(id)
        }
    }

    #[test]
    fn should_alert_on_new_activity_in_a_bookmarked_thread_only_when_bookmarked_is_on() {
        let before = [bookmarked("1", OLD)];
        let after = [bookmarked("1", NEW)];
        let on = rules(&[group_on(BOOKMARKED)]);

        assert!(alerts(&before, &after).is_empty());
        assert_eq!(
            alerts_with(&before, &after, &on),
            vec![item("1", AlertKind::Bookmarked)]
        );
        assert_eq!(
            alerts_with(&[], &after, &on),
            vec![item("1", AlertKind::Bookmarked)]
        );
    }

    #[test]
    fn should_not_alert_for_a_bookmarked_thread_that_is_read_or_unchanged_or_old() {
        let on = rules(&[group_on(BOOKMARKED)]);
        let mut read = bookmarked("1", NEW);
        read.unread = false;

        assert!(alerts_with(&[bookmarked("1", OLD)], &[read], &on).is_empty());
        assert!(alerts_with(&[bookmarked("1", NEW)], &[bookmarked("1", NEW)], &on).is_empty());
        assert!(alerts_with(&[], &[bookmarked("1", OLD)], &on).is_empty());
    }

    // Owner and repo

    fn in_repo(
        id: &str,
        owner: &str,
        repo: &str,
        owner_type: OwnerType,
        activity_at: &str,
    ) -> AlertRow {
        AlertRow {
            repo_owner: owner.to_owned(),
            repo_full_name: repo.to_owned(),
            owner_type,
            activity_at: activity_at.to_owned(),
            ..row(id)
        }
    }

    #[test]
    fn should_alert_on_new_activity_in_a_repo_whose_owner_rule_is_on() {
        let before = [in_repo(
            "1",
            "acme",
            "acme/web",
            OwnerType::Organization,
            OLD,
        )];
        let after = [in_repo(
            "1",
            "acme",
            "acme/web",
            OwnerType::Organization,
            NEW,
        )];
        let on = rules(&[group_on(ORGANIZATIONS), (AlertScope::Owner, "acme", true)]);

        assert!(alerts(&before, &after).is_empty());
        assert_eq!(
            alerts_with(&before, &after, &on),
            vec![item("1", AlertKind::Repo("acme/web".to_owned()))]
        );
        assert!(alerts_with(&after, &after, &on).is_empty());
    }

    #[test]
    fn should_alert_through_the_owner_group_for_you_people_and_organizations() {
        let rows = [
            in_repo("1", "OCTO", "OCTO/me", OwnerType::User, NEW),
            in_repo("2", "bob", "bob/x", OwnerType::User, NEW),
            in_repo("3", "acme", "acme/web", OwnerType::Organization, NEW),
        ];

        for (group, id) in [(VIEWER, "1"), (PEOPLE, "2"), (ORGANIZATIONS, "3")] {
            let items = alerts_with(&[], &rows, &rules(&[group_on(group)]));
            assert_eq!(items.len(), 1, "{group}");
            assert_eq!(items[0].thread_id, id);
        }
    }

    #[test]
    fn should_not_alert_for_a_repo_that_resolves_off_or_for_read_threads() {
        let rules = rules(&[
            group_on(ORGANIZATIONS),
            (AlertScope::Repo, "acme/web", false),
        ]);
        let mut read = in_repo("2", "acme", "acme/api", OwnerType::Organization, NEW);
        read.unread = false;
        let after = [
            in_repo("1", "acme", "acme/web", OwnerType::Organization, NEW),
            read,
        ];

        assert!(alerts_with(&[], &after, &rules).is_empty());
    }

    // Precedence

    #[test]
    fn should_not_let_an_off_repo_mute_a_need_attention_alert() {
        let r = rules(&[
            (AlertScope::Owner, "acme", true),
            (AlertScope::Repo, "acme/web", false),
        ]);
        let after = [row("1")];
        let keys = [mention_key("1", "c1", NEW)];

        assert_eq!(
            new_alert_items(&[], &after, &[], &keys, LAST, &r, ME),
            vec![need("1", AttentionCategory::Mention)]
        );
    }

    #[test]
    fn should_raise_one_alert_per_thread_when_several_triggers_match() {
        let r = rules(&[
            group_on(YOUR_PRS),
            group_on(BOOKMARKED),
            group_on(ORGANIZATIONS),
        ]);
        let before = [authored(
            "1",
            SubjectType::PullRequest,
            Some(SubjectState::Open),
        )];
        let keys = [mention_key("1", "c1", NEW)];
        let matching = AlertRow {
            bookmarked: true,
            activity_at: NEW.to_owned(),
            ..authored("1", SubjectType::PullRequest, Some(SubjectState::Merged))
        };
        let alert = |rows: &[AlertRow], keys: &[AttentionEventKey]| {
            new_alert_items(&before, rows, &[], keys, LAST, &r, ME)
        };

        assert_eq!(
            alert(std::slice::from_ref(&matching), &keys),
            vec![need("1", AttentionCategory::Mention)]
        );
        assert_eq!(
            alert(std::slice::from_ref(&matching), &[]),
            vec![item("1", AlertKind::PullRequestMerged)]
        );
        let not_closed = AlertRow {
            is_author: false,
            ..matching.clone()
        };
        assert_eq!(
            alert(std::slice::from_ref(&not_closed), &[]),
            vec![item("1", AlertKind::Bookmarked)]
        );
        let not_bookmarked = AlertRow {
            bookmarked: false,
            ..not_closed
        };
        assert_eq!(
            alert(&[not_bookmarked], &[]),
            vec![item("1", AlertKind::Repo("acme/web".to_owned()))]
        );
    }

    /// A notification of the pull request row `acme/web#7`.
    fn of_pull_request(id: &str, activity_at: &str) -> AlertRow {
        AlertRow {
            row_key: "acme/web#7".to_owned(),
            subject_type: SubjectType::PullRequest,
            activity_at: activity_at.to_owned(),
            ..row(id)
        }
    }

    #[test]
    fn should_raise_one_alert_per_row_for_the_best_trigger_and_then_the_newest() {
        let r = rules(&[group_on(YOUR_PRS), group_on(ORGANIZATIONS)]);
        let newer = "2026-11-16T08:00:00Z";
        let yours = |id: &str, at: &str| AlertRow {
            subject_type: SubjectType::CheckSuite,
            is_from_viewer_pr: true,
            ..of_pull_request(id, at)
        };

        let after = [of_pull_request("own", newer), yours("run", NEW)];
        assert_eq!(
            alerts_with(&[], &after, &r),
            vec![item("run", AlertKind::YourPullRequest)],
            "a better trigger beats a newer notification"
        );
        let after = [yours("r1", NEW), yours("r2", newer)];
        assert_eq!(
            alerts_with(&[], &after, &r),
            vec![item("r2", AlertKind::YourPullRequest)],
            "on a tie, the newest"
        );
        let after = [yours("run", newer), of_pull_request("own", NEW)];
        let keys = [mention_key("own", "c1", NEW)];
        assert_eq!(
            new_alert_items(&[], &after, &[], &keys, LAST, &r, ME),
            vec![AlertItem {
                thread_id: "own".to_owned(),
                kind: AlertKind::NeedAttention(AttentionCategory::Mention),
                title: "Title own".to_owned(),
            }],
            "a comment and a failure"
        );
    }

    #[test]
    fn should_lift_every_notification_of_a_row_with_a_whole_thread_event() {
        let after = [of_pull_request("run", NEW), of_pull_request("own", OLD)];
        let keys = [key("own", "a1", AttentionCategory::ApprovalRequested, OLD)];

        assert!(
            new_alert_items(
                &[],
                &after,
                &keys,
                &keys,
                LAST,
                &rules(&[group_on(ORGANIZATIONS)]),
                ME
            )
            .is_empty()
        );
    }

    #[test]
    fn should_fall_through_to_the_next_trigger_when_a_category_resolves_off() {
        let r = rules(&[
            (AlertScope::Category, "mention", false),
            group_on(BOOKMARKED),
        ]);
        let after = [bookmarked("1", NEW)];
        let keys = [mention_key("1", "c1", NEW)];

        assert_eq!(
            new_alert_items(&[], &after, &[], &keys, LAST, &r, ME),
            vec![item("1", AlertKind::Bookmarked)]
        );
    }

    // Messages

    fn numbered(count: usize) -> Vec<AlertItem> {
        (0..count)
            .map(|n| need(&n.to_string(), AttentionCategory::Mention))
            .collect()
    }

    #[test]
    fn should_send_one_desktop_alert_per_item_up_to_three() {
        let items = [
            need("1", AttentionCategory::Mention),
            need("2", AttentionCategory::ReviewRequested),
            item("3", AlertKind::Bookmarked),
        ];

        let planned = plan_alerts(&items, 7);

        assert_eq!(planned.len(), 3);
        assert_eq!(
            planned[1],
            PlannedAlert {
                title: "Title 2".to_owned(),
                body: Some("Requested your review".to_owned()),
                extra: vec![
                    ("threadId", json!("2")),
                    ("category", json!("review-requested")),
                    ("accountId", json!(7)),
                ],
            }
        );
        assert_eq!(planned[2].title, "Title 3");
        assert_eq!(planned[2].body.as_deref(), Some("Bookmarked thread"));
        let repo = plan_alerts(&[item("1", AlertKind::Repo("acme/web".to_owned()))], 7);
        assert_eq!(repo[0].body.as_deref(), Some("acme/web"));
    }

    #[test]
    fn should_send_one_summary_desktop_alert_for_more_than_three_items() {
        let planned = plan_alerts(&numbered(4), 7);

        assert_eq!(
            planned,
            vec![PlannedAlert {
                title: "4 new notifications".to_owned(),
                body: None,
                extra: vec![("summary", json!(true)), ("accountId", json!(7))],
            }]
        );
        assert_eq!(plan_alerts(&numbered(5), 7)[0].title, "5 new notifications");
    }

    #[test]
    fn should_carry_a_null_category_for_a_non_attention_desktop_alert() {
        let planned = plan_alerts(&[item("1", AlertKind::PullRequestMerged)], 7);

        assert_eq!(planned[0].extra[1], ("category", serde_json::Value::Null));
    }

    fn extra(pairs: &[(&str, Value)]) -> HashMap<String, Value> {
        pairs
            .iter()
            .map(|(key, value)| ((*key).to_owned(), value.clone()))
            .collect()
    }

    fn thread(thread_id: &str, category: Option<AttentionCategory>) -> AlertTarget {
        AlertTarget::Thread {
            thread_id: thread_id.to_owned(),
            category,
        }
    }

    #[test]
    fn should_target_the_thread_of_a_clicked_desktop_alert_with_a_category() {
        let data = extra(&[
            ("threadId", json!("42")),
            ("category", json!("review-requested")),
            ("accountId", json!(3)),
        ]);
        assert_eq!(
            click_target(&data, Some(3)),
            thread("42", Some(AttentionCategory::ReviewRequested))
        );
    }

    #[test]
    fn should_target_the_thread_of_a_clicked_desktop_alert_without_a_category() {
        let data = extra(&[
            ("threadId", json!("42")),
            ("category", Value::Null),
            ("accountId", json!(3)),
        ]);
        assert_eq!(click_target(&data, Some(3)), thread("42", None));
    }

    #[test]
    fn should_target_the_summary_of_a_clicked_summary_desktop_alert() {
        let data = extra(&[("summary", json!(true)), ("accountId", json!(3))]);
        assert_eq!(click_target(&data, Some(3)), AlertTarget::Summary);
    }

    #[test]
    fn should_target_a_reminder_only_for_the_signed_in_account() {
        let single = [
            ("reminder", json!(true)),
            ("threadId", json!("42")),
            ("accountId", json!(3)),
        ];
        let summary = [("reminder", json!(true)), ("accountId", json!(3))];
        let reminder = |thread_id: Option<&str>| AlertTarget::Reminder {
            thread_id: thread_id.map(str::to_owned),
        };
        let cases = [
            ("one thread", extra(&single), 3, reminder(Some("42"))),
            ("summary", extra(&summary), 3, reminder(None)),
            (
                "one thread, another account",
                extra(&single),
                4,
                AlertTarget::Summary,
            ),
            (
                "summary, another account",
                extra(&summary),
                4,
                AlertTarget::Summary,
            ),
        ];
        for (name, data, account, expected) in cases {
            assert_eq!(click_target(&data, Some(account)), expected, "case {name}");
        }
    }

    #[test]
    fn should_target_the_summary_when_the_desktop_alert_cannot_be_opened() {
        let thread_alert = |category: Value| {
            extra(&[
                ("threadId", json!("42")),
                ("category", category),
                ("accountId", json!(3)),
            ])
        };
        let cases = [
            ("another account", thread_alert(Value::Null), Some(4)),
            ("signed out", thread_alert(Value::Null), None),
            (
                "no thread id",
                extra(&[("category", Value::Null), ("accountId", json!(3))]),
                Some(3),
            ),
            (
                "an unknown category",
                thread_alert(json!("not-a-category")),
                Some(3),
            ),
            ("no data", HashMap::new(), Some(3)),
        ];
        for (name, data, account) in cases {
            assert_eq!(
                click_target(&data, account),
                AlertTarget::Summary,
                "case {name}"
            );
        }
    }
}
