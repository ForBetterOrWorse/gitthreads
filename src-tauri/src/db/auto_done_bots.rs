use chrono::{DateTime, SecondsFormat, Utc};
use rusqlite::{Connection, params};

use crate::dto::AutoDoneRule;

/// A bot with its own switches, and which of them are On.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AutoDoneBotRow {
    /// Normalized login, such as `dependabot`.
    pub login: String,
    /// The On switches in rule-name order, each with its `enabled_at` (RFC 3339).
    pub rules: Vec<(AutoDoneRule, String)>,
}

/// The listed bots in the order they were added. A switch with no row is Off.
pub fn list(conn: &Connection) -> rusqlite::Result<Vec<AutoDoneBotRow>> {
    let mut bots: Vec<AutoDoneBotRow> = conn
        .prepare("SELECT login FROM auto_done_bot ORDER BY added_at, rowid")?
        .query_map([], |row| {
            Ok(AutoDoneBotRow {
                login: row.get(0)?,
                rules: Vec::new(),
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    let mut stmt = conn
        .prepare("SELECT login, rule, enabled_at FROM auto_done_bot_rule ORDER BY login, rule")?;
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
        ))
    })?;
    for row in rows {
        let (login, rule, enabled_at) = row?;
        let bot = bots
            .iter_mut()
            .find(|bot| bot.login == login)
            .expect("auto_done_bot_rule rows are written for listed bots");
        bot.rules.push((
            rule.parse()
                .expect("auto_done_bot_rule rows are written through `set` and `add`"),
            enabled_at,
        ));
    }
    Ok(bots)
}

/// Lists a bot with every switch Off. Returns false, and changes nothing, when the bot is already
/// listed. It opens no transaction, so a caller that already holds one can use it.
pub fn insert(conn: &Connection, login: &str, now: DateTime<Utc>) -> rusqlite::Result<bool> {
    let added = conn.execute(
        "INSERT INTO auto_done_bot (login, added_at) VALUES (?1, ?2)
         ON CONFLICT (login) DO NOTHING",
        params![login, now.to_rfc3339_opts(SecondsFormat::Secs, true)],
    )?;
    Ok(added > 0)
}

/// Lists a bot. Each Bots switch that is On starts On for the bot, with the same `enabled_at`.
/// A bot already listed is left as it is.
pub fn add(conn: &Connection, login: &str, now: DateTime<Utc>) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    if insert(&tx, login, now)? {
        tx.execute(
            "INSERT INTO auto_done_bot_rule (login, rule, enabled_at)
             SELECT ?1, rule, enabled_at FROM auto_done_rule WHERE rule LIKE 'bot-%'",
            params![login],
        )?;
    }
    tx.commit()
}

/// Unlists a bot and its switches. Its threads go back to the Bots switches.
pub fn remove(conn: &Connection, login: &str) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "DELETE FROM auto_done_bot_rule WHERE login = ?1",
        params![login],
    )?;
    tx.execute("DELETE FROM auto_done_bot WHERE login = ?1", params![login])?;
    tx.commit()
}

/// Turns one of a listed bot's switches On or Off. A switch that is already On keeps its
/// original `enabled_at`.
pub fn set(
    conn: &Connection,
    login: &str,
    rule: AutoDoneRule,
    enabled: bool,
    now: DateTime<Utc>,
) -> rusqlite::Result<()> {
    assert!(rule.is_bot_rule(), "{rule:?} is not a Bots switch");
    if enabled {
        conn.execute(
            "INSERT INTO auto_done_bot_rule (login, rule, enabled_at) VALUES (?1, ?2, ?3)
             ON CONFLICT (login, rule) DO NOTHING",
            params![
                login,
                rule.as_str(),
                now.to_rfc3339_opts(SecondsFormat::Secs, true)
            ],
        )?;
    } else {
        conn.execute(
            "DELETE FROM auto_done_bot_rule WHERE login = ?1 AND rule = ?2",
            params![login, rule.as_str()],
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use chrono::TimeZone;

    use super::*;
    use crate::db::auto_done_rules;
    use crate::db::test_support::temp_db;

    fn at(day: u32) -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 1, day, 0, 0, 0).unwrap()
    }

    #[test]
    fn should_copy_only_the_on_bots_switches_with_their_original_enabled_at() {
        let (_dir, conn) = temp_db();
        auto_done_rules::set(&conn, AutoDoneRule::BotPrMerged, true, at(1)).unwrap();
        auto_done_rules::set(&conn, AutoDoneRule::BotIssueClosed, true, at(2)).unwrap();
        auto_done_rules::set(&conn, AutoDoneRule::OtherPrMerged, true, at(3)).unwrap();
        auto_done_rules::set(&conn, AutoDoneRule::YourPrMerged, true, at(3)).unwrap();
        add(&conn, "dependabot", at(10)).unwrap();
        assert_eq!(
            list(&conn).unwrap(),
            [AutoDoneBotRow {
                login: "dependabot".to_owned(),
                rules: vec![
                    (
                        AutoDoneRule::BotIssueClosed,
                        "2026-01-02T00:00:00Z".to_owned()
                    ),
                    (AutoDoneRule::BotPrMerged, "2026-01-01T00:00:00Z".to_owned()),
                ],
            }]
        );
    }

    #[test]
    fn should_list_bots_in_the_order_they_were_added() {
        let (_dir, conn) = temp_db();
        add(&conn, "renovate", at(1)).unwrap();
        add(&conn, "dependabbot", at(2)).unwrap();
        let logins: Vec<String> = list(&conn)
            .unwrap()
            .into_iter()
            .map(|bot| bot.login)
            .collect();
        assert_eq!(logins, ["renovate", "dependabbot"]);
    }

    #[test]
    fn should_leave_a_listed_bot_unchanged_when_added_again() {
        let (_dir, conn) = temp_db();
        auto_done_rules::set(&conn, AutoDoneRule::BotPrMerged, true, at(1)).unwrap();
        add(&conn, "renovate", at(2)).unwrap();
        auto_done_rules::set(&conn, AutoDoneRule::BotPrMerged, false, at(3)).unwrap();
        auto_done_rules::set(&conn, AutoDoneRule::BotPrClosed, true, at(3)).unwrap();
        add(&conn, "renovate", at(4)).unwrap();
        let bots = list(&conn).unwrap();
        assert_eq!(bots.len(), 1);
        assert_eq!(
            bots[0].rules,
            [(AutoDoneRule::BotPrMerged, "2026-01-01T00:00:00Z".to_owned())]
        );
    }

    #[test]
    fn should_leave_no_rule_rows_when_a_bot_is_removed() {
        let (_dir, conn) = temp_db();
        auto_done_rules::set(&conn, AutoDoneRule::BotPrMerged, true, at(1)).unwrap();
        add(&conn, "renovate", at(2)).unwrap();
        add(&conn, "dependabot", at(2)).unwrap();
        remove(&conn, "renovate").unwrap();
        let rows: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM auto_done_bot_rule WHERE login = 'renovate'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(rows, 0);
        let bots = list(&conn).unwrap();
        assert_eq!(bots.len(), 1);
        assert_eq!(bots[0].login, "dependabot");
        assert_eq!(bots[0].rules.len(), 1);
    }

    #[test]
    fn should_keep_the_first_enabled_at_and_reset_after_turning_off() {
        let (_dir, conn) = temp_db();
        add(&conn, "renovate", at(1)).unwrap();
        set(&conn, "renovate", AutoDoneRule::BotPrClosed, true, at(2)).unwrap();
        set(&conn, "renovate", AutoDoneRule::BotPrClosed, true, at(3)).unwrap();
        assert_eq!(list(&conn).unwrap()[0].rules[0].1, "2026-01-02T00:00:00Z");
        set(&conn, "renovate", AutoDoneRule::BotPrClosed, false, at(4)).unwrap();
        assert!(list(&conn).unwrap()[0].rules.is_empty());
        set(&conn, "renovate", AutoDoneRule::BotPrClosed, true, at(5)).unwrap();
        assert_eq!(list(&conn).unwrap()[0].rules[0].1, "2026-01-05T00:00:00Z");
    }

    #[test]
    #[should_panic(expected = "is not a Bots switch")]
    fn should_reject_a_switch_that_is_not_a_bots_switch() {
        let (_dir, conn) = temp_db();
        set(&conn, "renovate", AutoDoneRule::OtherPrMerged, true, at(1)).unwrap();
    }
}
