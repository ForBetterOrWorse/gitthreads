//! Imports a complete backup of each version and checks that what the user chose has the same effect
//! as in the last release that wrote that version. Each expected value comes from that release's code.
//! Version 2 was never in a release, so it has no sample.

use std::collections::BTreeMap;

use rusqlite::Connection;
use serde_json::{Value, json};

use super::export::build;
use super::format::{BACKUP_VERSION, Backup, BackupPreferences, ColorMode};
use super::import::{UrlRules, merge, validate};
use crate::alerts::{AlertRules, Home};
use crate::db::test_support::temp_db;
use crate::db::{account, alert_rules, permissions};
use crate::dto::{
    Account, AttentionCategory, ProjectScopeStatus,
    SubjectState::{self, Closed, Merged, Open},
    SubjectType::{self, Issue, PullRequest},
};
use crate::sync::auto_done::{
    AutoDoneFacts, AutoDoneRules, TeamActivity, Trigger, should_mark_done,
};

struct Sample {
    version: u32,
    text: &'static str,
    preferences: BackupPreferences,
    /// Read project changes: whether it is On, and whether the app turned it off.
    project_changes: (bool, bool),
    /// The sidebar rows and repositories that send a desktop alert.
    alerting: &'static [&'static str],
    /// The `inbox()` threads that Auto-done marks Done.
    done: &'static [&'static str],
}

fn samples() -> Vec<Sample> {
    let rows = |rows: &[(&str, bool)]| {
        let rows = rows.iter().map(|&(id, on)| (id.to_owned(), on));
        Some(rows.collect::<BTreeMap<_, _>>())
    };
    let keys = || {
        Some(BTreeMap::from([
            ("done".to_owned(), Some("g e".to_owned())),
            ("read".to_owned(), None),
        ]))
    };
    vec![
        Sample {
            version: 1,
            text: include_str!("samples/v1.json"),
            preferences: BackupPreferences {
                color_mode: ColorMode::DarkDimmed,
                single_key_shortcuts: true,
                sidebar_rows: None,
                shortcut_keys: None,
                zoom: None,
            },
            project_changes: (false, false),
            alerting: &[
                "mention",
                "team-mention",
                "review-requested",
                "approval-requested",
                "security-alert",
                "your-prs",
                "bookmarked",
                "reminders",
                "octo/other",
                "carol/notes",
            ],
            done: &[],
        },
        Sample {
            version: 3,
            text: include_str!("samples/v3.json"),
            preferences: BackupPreferences {
                color_mode: ColorMode::Light,
                single_key_shortcuts: true,
                sidebar_rows: rows(&[
                    ("category:team-review-requested", true),
                    ("owner:bob", false),
                ]),
                shortcut_keys: None,
                zoom: None,
            },
            project_changes: (false, false),
            alerting: &[
                "team-mention",
                "review-requested",
                "assign",
                "approval-requested",
                "security-alert",
                "your-issues",
                "reminders",
                "acme/api",
            ],
            done: &[
                "your merged PR",
                "new issue by dana",
                "closed PR by renovate",
                "merged PR by another bot",
            ],
        },
        Sample {
            version: 4,
            text: include_str!("samples/v4.json"),
            preferences: BackupPreferences {
                color_mode: ColorMode::Dark,
                single_key_shortcuts: true,
                sidebar_rows: rows(&[("group:your-issues", false), ("repo:acme/api", false)]),
                shortcut_keys: None,
                zoom: None,
            },
            project_changes: (true, false),
            alerting: &[
                "mention",
                "team-mention",
                "review-requested",
                "assign",
                "approval-requested",
                "bookmarked",
                "reminders",
                "octo/tools",
                "octo/other",
                "acme/website",
            ],
            done: &[
                "your closed PR",
                "your closed issue",
                "new PR by dana",
                "merged PR by dana",
                "new PR by carol",
                "merged PR by dave",
                "merged PR by dave that mentions your team",
                "new PR by renovate",
                "merged PR by renovate",
                "new issue by another bot",
                "closed issue by another bot",
            ],
        },
        Sample {
            version: 5,
            text: include_str!("samples/v5.json"),
            preferences: BackupPreferences {
                color_mode: ColorMode::DarkDimmed,
                single_key_shortcuts: false,
                sidebar_rows: rows(&[("group:done", true), ("group:repositories", false)]),
                shortcut_keys: None,
                zoom: None,
            },
            project_changes: (false, true),
            alerting: &[
                "your-issues",
                "octo/other",
                "acme/website",
                "acme/api",
                "carol/notes",
            ],
            done: &[
                "your draft PR",
                "new PR by dana",
                "answered PR by dana",
                "closed issue by dana",
                "merged PR by renovate",
                "closed PR by renovate",
                "merged PR by another bot",
                "stale issue by bob",
            ],
        },
        Sample {
            version: 6,
            text: include_str!("samples/v6.json"),
            preferences: BackupPreferences {
                color_mode: ColorMode::Light,
                single_key_shortcuts: false,
                sidebar_rows: rows(&[("group:bookmarked", false)]),
                shortcut_keys: keys(),
                zoom: Some(125),
            },
            project_changes: (true, false),
            alerting: &[
                "mention",
                "team-mention",
                "review-requested",
                "assign",
                "security-alert",
                "your-prs",
                "octo/other",
                "acme/website",
                "acme/api",
                "carol/notes",
            ],
            done: &[
                "your draft PR",
                "answered PR by dana",
                "closed issue by dana",
                "new PR by renovate",
                "merged PR by renovate",
                "closed PR by renovate",
                "new PR by another bot",
                "merged PR by another bot",
                "stale issue by bob",
            ],
        },
        Sample {
            version: 7,
            text: include_str!("samples/v7.json"),
            preferences: BackupPreferences {
                color_mode: ColorMode::Dark,
                single_key_shortcuts: false,
                sidebar_rows: rows(&[("group:need-attention", false)]),
                shortcut_keys: keys(),
                zoom: Some(90),
            },
            project_changes: (false, true),
            alerting: &[
                "mention",
                "team-mention",
                "assign",
                "approval-requested",
                "security-alert",
                "bookmarked",
                "octo/other",
                "acme/website",
                "acme/api",
                "carol/notes",
            ],
            done: &[
                "your draft PR",
                "answered PR by dana",
                "closed issue by dana",
                "answered PR by carol that asks your team to review",
                "merged PR by dave",
                "new PR by renovate",
                "merged PR by renovate",
                "closed PR by renovate",
                "new PR by another bot",
                "merged PR by another bot",
                "stale issue by bob",
            ],
        },
    ]
}

enum By {
    You,
    Person(&'static str),
    Bot(&'static str),
}

/// A thread in `acme/website` opened after the import, that no person answered.
fn thread(by: By, subject_type: SubjectType, state: SubjectState) -> AutoDoneFacts {
    const AFTER_IMPORT: &str = "2027-03-01T00:00:00Z";
    AutoDoneFacts {
        subject_type,
        subject_state: Some(state),
        is_draft: false,
        is_author: matches!(by, By::You),
        bot_login: match by {
            By::Bot(login) => Some(login.to_owned()),
            _ => None,
        },
        head_branch_exists: Some(false),
        updated_at: AFTER_IMPORT.to_owned(),
        opened_at: Some(AFTER_IMPORT.to_owned()),
        has_person_reply: false,
        has_uncleared_mention: false,
        has_uncleared_personal_request: false,
        team_activity: TeamActivity::default(),
        already_done_or_queued: false,
        has_reminder: false,
        labels: Some(Vec::new()),
        repo_full_name: "acme/website".to_owned(),
        repo_owner: "acme".to_owned(),
        author_login: match by {
            By::Person(login) => Some(login.to_owned()),
            _ => None,
        },
    }
}

fn in_repo(mut facts: AutoDoneFacts, owner: &str, name: &str) -> AutoDoneFacts {
    facts.repo_full_name = format!("{owner}/{name}");
    facts.repo_owner = owner.to_owned();
    facts
}

fn answered(mut facts: AutoDoneFacts) -> AutoDoneFacts {
    facts.has_person_reply = true;
    facts
}

fn labeled(mut facts: AutoDoneFacts, labels: &[&str]) -> AutoDoneFacts {
    facts.labels = Some(labels.iter().map(|&label| label.to_owned()).collect());
    facts
}

fn asking_your_team(mut facts: AutoDoneFacts, category: AttentionCategory) -> AutoDoneFacts {
    facts.team_activity.add(category, false);
    facts
}

fn inbox() -> Vec<(&'static str, AutoDoneFacts)> {
    use By::{Bot, Person, You};

    let mut draft = thread(You, PullRequest, Open);
    draft.is_draft = true;
    let stale = || answered(thread(Person("bob"), Issue, Open));
    vec![
        ("your merged PR", thread(You, PullRequest, Merged)),
        ("your closed PR", thread(You, PullRequest, Closed)),
        ("your closed issue", thread(You, Issue, Closed)),
        ("your draft PR", draft),
        ("new PR by dana", thread(Person("dana"), PullRequest, Open)),
        (
            "answered PR by dana",
            answered(thread(Person("dana"), PullRequest, Open)),
        ),
        (
            "merged PR by dana",
            thread(Person("dana"), PullRequest, Merged),
        ),
        (
            "closed PR by dana",
            thread(Person("dana"), PullRequest, Closed),
        ),
        ("new issue by dana", thread(Person("dana"), Issue, Open)),
        (
            "closed issue by dana",
            thread(Person("dana"), Issue, Closed),
        ),
        (
            "closed issue by dana in bob/dotfiles",
            in_repo(thread(Person("dana"), Issue, Closed), "bob", "dotfiles"),
        ),
        (
            "new PR by carol",
            thread(Person("carol"), PullRequest, Open),
        ),
        (
            "answered PR by carol that asks your team to review",
            asking_your_team(
                answered(thread(Person("carol"), PullRequest, Open)),
                AttentionCategory::TeamReviewRequested,
            ),
        ),
        (
            "merged PR by dave",
            thread(Person("dave"), PullRequest, Merged),
        ),
        (
            "merged PR by dave that mentions your team",
            asking_your_team(
                thread(Person("dave"), PullRequest, Merged),
                AttentionCategory::TeamMention,
            ),
        ),
        (
            "new PR by renovate",
            thread(Bot("renovate"), PullRequest, Open),
        ),
        (
            "merged PR by renovate",
            thread(Bot("renovate"), PullRequest, Merged),
        ),
        (
            "closed PR by renovate",
            thread(Bot("renovate"), PullRequest, Closed),
        ),
        (
            "merged PR by dependabot",
            thread(Bot("dependabot"), PullRequest, Merged),
        ),
        (
            "new PR by another bot",
            thread(Bot("other"), PullRequest, Open),
        ),
        (
            "merged PR by another bot",
            thread(Bot("other"), PullRequest, Merged),
        ),
        (
            "new issue by another bot",
            thread(Bot("other"), Issue, Open),
        ),
        (
            "closed issue by another bot",
            thread(Bot("other"), Issue, Closed),
        ),
        ("stale issue by bob", labeled(stale(), &["Stale"])),
        (
            "stale issue by bob to keep open",
            labeled(stale(), &["Stale", "Keep open"]),
        ),
        (
            "stale issue by bob in acme/api",
            in_repo(labeled(stale(), &["Stale"]), "acme", "api"),
        ),
    ]
}

fn marked_done(conn: &Connection) -> Vec<&'static str> {
    let rules = AutoDoneRules::load(conn).unwrap();
    inbox()
        .into_iter()
        .filter(|(_, facts)| should_mark_done(facts, &rules, Trigger::Sync))
        .map(|(name, _)| name)
        .collect()
}

fn alerting(conn: &Connection) -> Vec<&'static str> {
    const REPOS: [(&str, &str); 6] = [
        ("octo", "octo/tools"),
        ("octo", "octo/other"),
        ("acme", "acme/website"),
        ("acme", "acme/api"),
        ("bob", "bob/dotfiles"),
        ("carol", "carol/notes"),
    ];
    let rules = AlertRules::from_rows(&alert_rules::list(conn).unwrap());
    let categories = AttentionCategory::ALL
        .into_iter()
        .filter(|category| category.is_alertable())
        .map(|category| (category.as_str(), rules.resolve_category(category)));
    let groups = [
        ("your-prs", rules.resolve_authored(Home::YourPrs)),
        ("your-issues", rules.resolve_authored(Home::YourIssues)),
        ("bookmarked", rules.resolve_bookmarked()),
        ("reminders", rules.resolve_reminders()),
    ];
    let repos = REPOS.map(|(owner, repo)| (repo, rules.resolve_repo(owner, repo)));
    categories
        .chain(groups)
        .chain(repos)
        .filter(|&(_, alerts)| alerts)
        .map(|(name, _)| name)
        .collect()
}

fn read(version: u32, text: &str) -> Backup {
    let rules = UrlRules {
        allow_data_svg_avatars: false,
    };
    validate(text.as_bytes(), &rules)
        .unwrap_or_else(|failure| panic!("the version {version} sample was refused: {failure:?}"))
}

fn list(account: &Value, field: &str) -> Vec<Value> {
    account
        .get(field)
        .map_or_else(Vec::new, |rows| rows.as_array().unwrap().clone())
}

fn off_rules(account: &Value) -> Vec<Value> {
    let mut rules = list(account, "autoDoneFilters");
    rules.retain(|rule| rule["enabled"] == json!(false));
    rules
}

fn check(sample: &Sample) {
    let version = sample.version;
    let (_dir, mut conn) = temp_db();
    account::upsert(
        &conn,
        &Account {
            id: 1,
            login: "octo".to_owned(),
            avatar_url: "https://avatars.githubusercontent.com/u/1".to_owned(),
        },
    )
    .unwrap();
    permissions::set_scope_status(&conn, ProjectScopeStatus::Granted).unwrap();
    let backup = read(version, sample.text);

    let tx = conn.transaction().unwrap();
    let summary = merge(&tx, &backup, "2027-02-01T00:00:00Z".parse().unwrap()).unwrap();
    tx.commit().unwrap();

    assert_eq!(
        summary.preferences, sample.preferences,
        "version {version}: preferences"
    );
    let project_changes = permissions::read(&conn).unwrap();
    assert_eq!(
        (project_changes.enabled, project_changes.turned_off_by_app),
        sample.project_changes,
        "version {version}: Read project changes"
    );
    assert_eq!(
        alerting(&conn),
        sample.alerting,
        "version {version}: alerts"
    );
    assert_eq!(marked_done(&conn), sample.done, "version {version}: done");

    let exported = serde_json::to_value(build(&conn, summary.preferences).unwrap()).unwrap();
    let exported = &exported["accounts"][0];
    let file: Value = serde_json::from_str(sample.text).unwrap();
    let file = &file["accounts"][0];
    let mut threads = list(file, "threads");
    if version < 5 {
        for thread in &mut threads {
            thread["reminderAt"] = json!(null);
            thread["reminderSeenAt"] = json!(null);
            thread["neverReadBefore"] = json!(false);
        }
    }
    assert_eq!(
        list(exported, "threads"),
        threads,
        "version {version}: threads"
    );
    for field in ["attentionEvents", "newsBookmarks"] {
        assert_eq!(
            list(exported, field),
            list(file, field),
            "version {version}: {field}"
        );
    }
    assert_eq!(
        off_rules(exported),
        off_rules(file),
        "version {version}: rules that are Off"
    );
}

#[test]
fn should_import_a_version_1_backup_with_the_same_effect() {
    check_version(1);
}

#[test]
fn should_import_a_version_3_backup_with_the_same_effect() {
    check_version(3);
}

#[test]
fn should_import_a_version_4_backup_with_the_same_effect() {
    check_version(4);
}

#[test]
fn should_import_a_version_5_backup_with_the_same_effect() {
    check_version(5);
}

#[test]
fn should_import_a_version_6_backup_with_the_same_effect() {
    check_version(6);
}

#[test]
fn should_import_a_version_7_backup_with_the_same_effect() {
    check_version(7);
}

fn check_version(version: u32) {
    let samples = samples();
    check(samples.iter().find(|s| s.version == version).unwrap());
}

#[test]
fn should_have_a_complete_sample_of_the_current_version() {
    let samples = samples();
    let current = samples.last().unwrap();
    assert_eq!(
        current.version, BACKUP_VERSION,
        "Add a sample of version {BACKUP_VERSION} to src/backup/samples/ and to samples()."
    );

    let file: Value = serde_json::from_str(current.text).unwrap();
    let written = serde_json::to_value(read(current.version, current.text)).unwrap();

    assert_eq!(
        file, written,
        "The sample has to hold every field an export writes."
    );
}
