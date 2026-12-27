//! What the user lets AI agents read through the MCP server.

use rusqlite::{Connection, params};

/// Off until the user turns it on.
pub fn allows_security_advisories(conn: &Connection) -> rusqlite::Result<bool> {
    conn.query_row("SELECT agents_read_advisories FROM account", [], |row| {
        row.get(0)
    })
}

pub fn set_allows_security_advisories(conn: &Connection, allowed: bool) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE account SET agents_read_advisories = ?1",
        params![allowed],
    )?;
    Ok(())
}
