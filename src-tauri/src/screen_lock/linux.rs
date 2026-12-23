//! The lock state from `LockedHint` on the user's logind session, which the desktop sets.

use zbus::blocking::{Connection, Proxy};
use zbus::zvariant::OwnedObjectPath;

const SERVICE: &str = "org.freedesktop.login1";
const SESSION_INTERFACE: &str = "org.freedesktop.login1.Session";
const LOCKED_HINT: &str = "LockedHint";

pub struct Session {
    session: Proxy<'static>,
}

impl Session {
    /// Finds the user's session on the system bus.
    pub fn connect() -> zbus::Result<Self> {
        let connection = Connection::system()?;
        // logind sends no signals on `session/auto`, so it only names the session to follow.
        // `GetSessionByPID` can't, because it fails for an app the user's service manager started.
        let id: String = Proxy::new(
            &connection,
            SERVICE,
            "/org/freedesktop/login1/session/auto",
            SESSION_INTERFACE,
        )?
        .get_property("Id")?;
        let path: OwnedObjectPath = Proxy::new(
            &connection,
            SERVICE,
            "/org/freedesktop/login1",
            "org.freedesktop.login1.Manager",
        )?
        .call("GetSession", &(id,))?;
        let session = Proxy::new(&connection, SERVICE, path, SESSION_INTERFACE)?;
        Ok(Self { session })
    }

    /// Calls `on_change` with the current state and then with each change. Returns when the
    /// state can no longer be read.
    pub fn follow(&self, on_change: &dyn Fn(bool)) {
        // Subscribes before the first read, so no change falls between them.
        let changes = self.session.receive_property_changed::<bool>(LOCKED_HINT);
        let Ok(locked) = self.session.get_property::<bool>(LOCKED_HINT) else {
            return;
        };
        on_change(locked);
        for change in changes {
            let Ok(locked) = change.get() else {
                return;
            };
            on_change(locked);
        }
    }
}
