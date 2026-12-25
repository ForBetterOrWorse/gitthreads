use std::collections::HashMap;

use rusqlite::{Connection, params};

use crate::dto::{AlertRule, AlertScope, AttentionCategory};

pub const NEED_ATTENTION: &str = "need-attention";
pub const YOUR_PRS: &str = "your-prs";
pub const YOUR_ISSUES: &str = "your-issues";
pub const BOOKMARKED: &str = "bookmarked";
pub const VIEWER: &str = "viewer";
pub const ORGANIZATIONS: &str = "organizations";
pub const PEOPLE: &str = "people";
pub const REMINDERS: &str = "reminders";

pub const GROUP_KEYS: [&str; 8] = [
    NEED_ATTENTION,
    YOUR_PRS,
    YOUR_ISSUES,
    BOOKMARKED,
    VIEWER,
    ORGANIZATIONS,
    PEOPLE,
    REMINDERS,
];

fn rule(scope: AlertScope, key: &str, enabled: bool) -> AlertRule {
    AlertRule {
        scope,
        key: key.to_owned(),
        enabled,
    }
}

/// The rules every group and category row has when nothing is stored, in nav order. Need attention
/// and Reminders are On and every other group is Off. Every category that can alert is On.
pub fn defaults() -> Vec<AlertRule> {
    let groups = GROUP_KEYS.into_iter().map(|key| {
        let is_on = key == NEED_ATTENTION || key == REMINDERS;
        rule(AlertScope::Group, key, is_on)
    });
    let categories = AttentionCategory::ALL
        .into_iter()
        .filter(|category| category.is_alertable())
        .map(|category| rule(AlertScope::Category, category.as_str(), true));
    groups.chain(categories).collect()
}

/// Whether a rule key fits its scope. Group and category keys are fixed (a category only when it can
/// alert); owners and repos are any login or `owner/name`.
pub fn is_valid_key(scope: AlertScope, key: &str) -> bool {
    match scope {
        AlertScope::Group => GROUP_KEYS.contains(&key),
        AlertScope::Category => key
            .parse::<AttentionCategory>()
            .is_ok_and(AttentionCategory::is_alertable),
        AlertScope::Owner => !key.is_empty(),
        AlertScope::Repo => key
            .split_once('/')
            .is_some_and(|(owner, name)| !owner.is_empty() && !name.is_empty()),
    }
}

/// Every group and category rule with defaults applied, then every stored `owner` and
/// `repo` rule in key order. An owner or repo with no row is On.
pub fn list(conn: &Connection) -> rusqlite::Result<Vec<AlertRule>> {
    let mut stmt =
        conn.prepare("SELECT scope, key, enabled FROM alert_rule ORDER BY scope, key")?;
    let stored = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, bool>(2)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let overrides: HashMap<(&str, &str), bool> = stored
        .iter()
        .map(|(scope, key, enabled)| ((scope.as_str(), key.as_str()), *enabled))
        .collect();
    let mut rules = defaults();
    for rule in &mut rules {
        if let Some(enabled) = overrides.get(&(rule.scope.as_str(), rule.key.as_str())) {
            rule.enabled = *enabled;
        }
    }
    for (scope, key, enabled) in &stored {
        let scope: AlertScope = scope
            .parse()
            .expect("alert_rule rows are written through `set`");
        if matches!(scope, AlertScope::Owner | AlertScope::Repo) {
            rules.push(rule(scope, key, *enabled));
        }
    }
    Ok(rules)
}

/// Stores one rule. The caller has validated the key.
pub fn set(conn: &Connection, scope: AlertScope, key: &str, enabled: bool) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO alert_rule (scope, key, enabled) VALUES (?1, ?2, ?3)
         ON CONFLICT (scope, key) DO UPDATE SET enabled = excluded.enabled",
        params![scope.as_str(), key, enabled],
    )?;
    Ok(())
}

/// Stores every rule, or none. The caller has validated the keys.
pub fn set_all(conn: &Connection, rules: &[AlertRule]) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    for rule in rules {
        set(&tx, rule.scope, &rule.key, rule.enabled)?;
    }
    tx.commit()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::test_support::temp_db;

    fn enabled_of(rules: &[AlertRule], scope: AlertScope, key: &str) -> Option<bool> {
        rules
            .iter()
            .find(|rule| rule.scope == scope && rule.key == key)
            .map(|rule| rule.enabled)
    }

    #[test]
    fn should_list_every_group_and_category_row_with_defaults_when_nothing_is_stored() {
        let (_dir, conn) = temp_db();
        let rules = list(&conn).unwrap();
        for key in GROUP_KEYS {
            assert_eq!(
                enabled_of(&rules, AlertScope::Group, key),
                Some(key == NEED_ATTENTION || key == REMINDERS)
            );
        }
        for category in AttentionCategory::ALL {
            assert_eq!(
                enabled_of(&rules, AlertScope::Category, category.as_str()),
                category.is_alertable().then_some(true),
                "{category:?}"
            );
        }
    }

    #[test]
    fn should_override_a_default_in_either_direction() {
        let (_dir, conn) = temp_db();
        set(&conn, AlertScope::Category, "assign", false).unwrap();
        set(&conn, AlertScope::Group, YOUR_PRS, true).unwrap();
        set(&conn, AlertScope::Group, NEED_ATTENTION, false).unwrap();
        let rules = list(&conn).unwrap();
        assert_eq!(rules.len(), 14);
        assert_eq!(
            enabled_of(&rules, AlertScope::Category, "assign"),
            Some(false)
        );
        assert_eq!(enabled_of(&rules, AlertScope::Group, YOUR_PRS), Some(true));
        assert_eq!(
            enabled_of(&rules, AlertScope::Group, NEED_ATTENTION),
            Some(false)
        );
    }

    #[test]
    fn should_list_stored_owner_and_repo_rules_after_the_defaults() {
        let (_dir, conn) = temp_db();
        set(&conn, AlertScope::Repo, "acme/web", true).unwrap();
        set(&conn, AlertScope::Owner, "acme", false).unwrap();
        let rules = list(&conn).unwrap();
        assert_eq!(&rules[..14], defaults().as_slice());
        assert_eq!(
            rules[14..],
            [
                rule(AlertScope::Owner, "acme", false),
                rule(AlertScope::Repo, "acme/web", true),
            ]
        );
    }

    #[test]
    fn should_keep_one_row_per_rule_when_set_again() {
        let (_dir, conn) = temp_db();
        set(&conn, AlertScope::Owner, "acme", true).unwrap();
        set(&conn, AlertScope::Owner, "acme", false).unwrap();
        let rows: i64 = conn
            .query_row("SELECT COUNT(*) FROM alert_rule", [], |row| row.get(0))
            .unwrap();
        assert_eq!(rows, 1);
        assert_eq!(
            enabled_of(&list(&conn).unwrap(), AlertScope::Owner, "acme"),
            Some(false)
        );
    }
}
