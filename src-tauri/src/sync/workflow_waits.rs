use std::sync::atomic::AtomicBool;
use std::time::Duration;

use secrecy::SecretString;
use tokio::sync::watch;

use super::activity_check::{CheckError, MIN_BUDGET, record_run_failure, with_db};
use crate::db::{log_failure, threads};
use crate::diagnostics::event::{CheckKind, DbOp};
use crate::error::AppError;
use crate::github::GitHubClient;
use crate::github::graphql::WorkflowWaits;
use crate::state::{ClosableDb, lock_db};

/// The least time between two workflow wait checks. GitHub sends no notification when a workflow
/// starts to wait for approval or stops waiting.
pub const CHECK_INTERVAL: Duration = Duration::from_secs(5 * 60);

#[derive(Debug, Default)]
pub struct WorkflowWaitRun {
    /// Whether the request went out, even if it failed.
    pub sent: bool,
    /// Whether the inbox changed.
    pub changed: bool,
    pub error: Option<CheckError>,
}

/// Asks GitHub which of the user's pull requests wait for workflow approval and stores the answer
/// while `shown` still says the Your PRs row is on. Sends nothing while the GraphQL budget is below
/// `MIN_BUDGET`.
pub async fn run_workflow_wait_check(
    client: &GitHubClient,
    token: &SecretString,
    db: &ClosableDb,
    stopped: &AtomicBool,
    shown: &watch::Receiver<Option<bool>>,
) -> WorkflowWaitRun {
    let mut run = WorkflowWaitRun::default();
    if client
        .graphql_remaining()
        .is_some_and(|remaining| remaining < MIN_BUDGET)
    {
        return run;
    }
    let answer = client.workflow_waits(token).await;
    run.sent = true;
    match answer
        .map_err(CheckError::Request)
        .and_then(|found| store(db, stopped, shown, &found))
    {
        Ok(changed) => run.changed = changed,
        Err(error) => run.error = Some(error),
    }
    record_run_failure(CheckKind::WorkflowWait, run.error.as_ref());
    run
}

fn store(
    db: &ClosableDb,
    stopped: &AtomicBool,
    shown: &watch::Receiver<Option<bool>>,
    found: &WorkflowWaits,
) -> Result<bool, CheckError> {
    with_db(db, stopped, |conn| {
        // Read under the database lock: the row can be turned off while the request is in flight,
        // and the waits that turning it off ended must stay ended.
        if *shown.borrow() != Some(true) {
            return Ok(false);
        }
        let tx = conn.transaction()?;
        let changed = threads::store_workflow_waits(&tx, &found.waits, found.complete)?;
        tx.commit()?;
        Ok(changed)
    })
}

/// Records whether the sidebar's Your PRs row is on. Off also ends every stored wait at once.
/// Returns whether that changed the inbox.
pub fn set_your_prs_shown(
    sender: &watch::Sender<Option<bool>>,
    db: &ClosableDb,
    shown: bool,
) -> Result<bool, AppError> {
    // A repeated report is no change, so a page that loads again does not make the check due.
    // Set before the database lock is taken, so a check that stores after this sees it.
    sender.send_if_modified(|current| current.replace(shown) != Some(shown));
    if shown {
        return Ok(false);
    }
    let mut db = lock_db(db);
    // Signed out, the database is closed and holds nothing to end.
    let Some(conn) = db.as_mut() else {
        return Ok(false);
    };
    let ended = (|| {
        let tx = conn.transaction()?;
        let changed = threads::store_workflow_waits(&tx, &[], true)?;
        tx.commit()?;
        Ok(changed)
    })();
    Ok(log_failure(DbOp::Write, ended)?)
}
