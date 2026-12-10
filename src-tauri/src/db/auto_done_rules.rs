use chrono::{DateTime, SecondsFormat, Utc};
use rusqlite::{Connection, params};

use crate::dto::AutoDoneRule;

/// One On rule and when it was turned on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AutoDoneRuleRow {
    pub rule: AutoDoneRule,
    /// RFC 3339. Only threads that update after this time are marked Done.
    pub enabled_at: String,
}

/// The rules that are On, in rule-name order. A rule with no row is Off.
pub fn list(conn: &Connection) -> rusqlite::Result<Vec<AutoDoneRuleRow>> {
    let mut stmt = conn.prepare("SELECT rule, enabled_at FROM auto_done_rule ORDER BY rule")?;
    stmt.query_map([], |row| {
        let rule: String = row.get(0)?;
        Ok(AutoDoneRuleRow {
            rule: rule
                .parse()
                .expect("auto_done_rule rows are written through `set`"),
            enabled_at: row.get(1)?,
        })
    })?
    .collect()
}

/// Turns a rule On or Off. A rule that is already On keeps its original `enabled_at`.
pub fn set(
    conn: &Connection,
    rule: AutoDoneRule,
    enabled: bool,
    now: DateTime<Utc>,
) -> rusqlite::Result<()> {
    if enabled {
        conn.execute(
            "INSERT INTO auto_done_rule (rule, enabled_at) VALUES (?1, ?2)
             ON CONFLICT (rule) DO NOTHING",
            params![
                rule.as_str(),
                now.to_rfc3339_opts(SecondsFormat::Secs, true)
            ],
        )?;
    } else {
        conn.execute(
            "DELETE FROM auto_done_rule WHERE rule = ?1",
            params![rule.as_str()],
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use chrono::TimeZone;

    use super::*;
    use crate::db::test_support::temp_db;

    fn at(day: u32) -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 1, day, 0, 0, 0).unwrap()
    }

    #[test]
    fn should_keep_the_first_enabled_at_when_turned_on_twice() {
        let (_dir, conn) = temp_db();
        set(&conn, AutoDoneRule::YourPrMerged, true, at(1)).unwrap();
        set(&conn, AutoDoneRule::YourPrMerged, true, at(2)).unwrap();
        assert_eq!(
            list(&conn).unwrap(),
            [AutoDoneRuleRow {
                rule: AutoDoneRule::YourPrMerged,
                enabled_at: "2026-01-01T00:00:00Z".to_owned(),
            }]
        );
    }

    #[test]
    fn should_reset_enabled_at_when_turned_off_then_on() {
        let (_dir, conn) = temp_db();
        set(&conn, AutoDoneRule::OtherPrClosed, true, at(1)).unwrap();
        set(&conn, AutoDoneRule::OtherPrClosed, false, at(2)).unwrap();
        assert!(list(&conn).unwrap().is_empty());
        set(&conn, AutoDoneRule::OtherPrClosed, true, at(3)).unwrap();
        assert_eq!(list(&conn).unwrap()[0].enabled_at, "2026-01-03T00:00:00Z");
    }
}
