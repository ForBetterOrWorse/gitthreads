//! Deleting the head branch of a merged or closed pull request. The pull request is fetched fresh (never from
//! the cache) and the mutation runs only when every safety rule holds. Success clears `branch`
//! in the cached conversation.

use std::time::Duration;

use jiff::Timestamp;
use rusqlite::{Connection, params};
use secrecy::SecretString;
use serde::Deserialize;
use serde_json::{Value, json};

use super::fetch::{self, FetchEnv, auth_error, forbidden_unless_oauth, lookup, with_fresh_token};
use crate::auth::refresh::{Auth, AuthError};
use crate::db::account;
use crate::db::conversations::{self, FetchThread};
use crate::db::log_failure;
use crate::db::threads;
use crate::diagnostics::event::DbOp;
use crate::dto::{
    BranchRefusal, Conversation, ConversationError, DeleteBranchError, DeleteBranchFailure,
    DeleteBranchProgress, DeleteBranchesSummary, RefusedBranch, SubjectType,
};
use crate::github::graphql::{DELETE_REF, PULL_REQUEST_HEAD};
use crate::github::head_branch::{HeadBranchFields, Keep};
use crate::github::limits::RequestError;
use crate::links::{is_github_url, thread_html_url};
use crate::state::lock_db;
use crate::sync::auto_done;

/// The event that reports each finished pull request of a bulk run.
pub const DELETE_BRANCHES_PROGRESS_EVENT: &str = "delete-branches-progress";

const FALLBACK_URL: &str = "https://github.com/";

/// GitHub asks for at least a second between requests that change data.
const PAUSE_BETWEEN_DELETES: Duration = Duration::from_secs(1);

fn refused(reason: BranchRefusal, url: &str) -> DeleteBranchError {
    DeleteBranchError {
        failure: DeleteBranchFailure::Refused { reason },
        pull_request_url: url.to_owned(),
    }
}

fn request_failed(failure: ConversationError, url: &str) -> DeleteBranchError {
    DeleteBranchError {
        failure: DeleteBranchFailure::Request { error: failure },
        pull_request_url: url.to_owned(),
    }
}

/// A failed deletion, with the branch name once the fresh fetch has shown it.
struct Failed {
    error: DeleteBranchError,
    branch: Option<String>,
}

impl From<DeleteBranchError> for Failed {
    fn from(error: DeleteBranchError) -> Self {
        Self {
            error,
            branch: None,
        }
    }
}

/// GitHub's own message becomes `GithubDenied` where it gave one, except an organization's OAuth
/// App restriction, which `OrgBlocked` names for a user signed in with OAuth. A missing ref is the
/// branch being gone. Response bodies never pass through.
fn map_error(failure: RequestError, url: &str, auth: &Auth, account_id: i64) -> DeleteBranchError {
    let denied = |message: String| refused(BranchRefusal::GithubDenied { message }, url);
    match failure {
        RequestError::NotFound => refused(BranchRefusal::BranchGone, url),
        RequestError::Forbidden(message) => {
            let classified = fetch::map_error(RequestError::Forbidden(message.clone()));
            match forbidden_unless_oauth(classified, auth, account_id) {
                ConversationError::Restricted { org } => {
                    refused(BranchRefusal::OrgBlocked { org }, url)
                }
                _ => denied(message),
            }
        }
        RequestError::GraphQl { messages, .. } if !messages.is_empty() => {
            denied(messages.join("; "))
        }
        other => request_failed(fetch::map_error(other), url),
    }
}

fn thread_url(thread: &FetchThread) -> String {
    thread_html_url(
        &thread.repo_html_url,
        thread.subject_type,
        thread.subject_url.as_deref(),
        thread.subject_number,
        thread.subject_html_url.as_deref(),
    )
    .unwrap_or_else(|_| FALLBACK_URL.to_owned())
}

#[derive(Debug, Deserialize)]
struct HeadData {
    repository: Option<HeadRepositoryField>,
}

#[derive(Debug, Deserialize)]
struct HeadRepositoryField {
    #[serde(rename = "pullRequest")]
    pull_request: Option<PullRequestHead>,
}

/// What the safety rules read from a pull request: its state and head branch, with none
/// of the timeline.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PullRequestHead {
    url: Option<String>,
    state: String,
    merged: bool,
    #[serde(flatten)]
    head: HeadBranchFields,
}

/// Which pull requests a deletion accepts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Accepts {
    /// The user pressed Delete branch on one pull request, whose box says when its commits are
    /// unmerged.
    MergedOrClosed,
    /// A bulk run promises to delete merged branches only, so it never drops unmerged commits.
    MergedOnly,
}

/// The ref id to delete, or the reason the branch must stay.
fn check(pull_request: &PullRequestHead, accepts: Accepts) -> Result<&str, BranchRefusal> {
    if !pull_request.merged {
        match accepts {
            Accepts::MergedOnly => return Err(BranchRefusal::NotMerged),
            Accepts::MergedOrClosed if !pull_request.state.eq_ignore_ascii_case("CLOSED") => {
                return Err(BranchRefusal::StillOpen);
            }
            Accepts::MergedOrClosed => {}
        }
    }
    pull_request
        .head
        .facts()
        .check()
        .map(|head_ref| head_ref.id.as_str())
        .map_err(|keep| match keep {
            Keep::Gone => BranchRefusal::BranchGone,
            Keep::NewCommits => BranchRefusal::NewCommits,
            Keep::DefaultBranch => BranchRefusal::DefaultBranch,
            Keep::Protected => BranchRefusal::Protected,
            Keep::NoAccess => BranchRefusal::NoAccess,
        })
}

/// Sets `branch: null` in the stored payload, when a row exists. A failure only leaves a stale
/// cache that the next revalidation corrects.
fn clear_cached_branch(env: &FetchEnv<'_>, thread_id: &str) {
    let db = lock_db(env.db);
    let Some(conn) = db.as_ref() else { return };
    let Ok(Some(_)) = log_failure(DbOp::Read, account::get(conn)) else {
        return;
    };
    let Ok(Some(stored)) = log_failure(DbOp::Read, conversations::get(conn, thread_id)) else {
        return;
    };
    let Ok(mut conversation) = serde_json::from_str::<Conversation>(&stored.payload_json) else {
        return;
    };
    conversation.branch = None;
    if let Ok(payload) = serde_json::to_string(&conversation) {
        let saved = conversations::put(
            conn,
            thread_id,
            &stored.fetched_for_updated_at,
            stored.format,
            &payload,
            // Nothing was fetched, so the signed links in the payload are as old as before.
            stored.fetched_at,
        );
        let _ = log_failure(DbOp::Write, saved);
    }
}

/// The thread and the notifications of its row that are in the inbox, each of which gets what was
/// learned about the branch. The thread itself may be a bookmarked Done one.
fn branch_holders(conn: &Connection, thread_id: &str) -> rusqlite::Result<Vec<String>> {
    let mut ids = threads::live_row_ids(conn, thread_id)?;
    if !ids.iter().any(|id| id == thread_id) {
        ids.push(thread_id.to_owned());
    }
    Ok(ids)
}

/// Stores that the branch is gone (so no longer deletable) and lets auto-done decide, in one
/// transaction. Returns whether the pull request was queued as Done. A failure leaves the row for
/// the next branch or activity check to correct, because the branch is already deleted on GitHub.
fn store_branch_gone(env: &FetchEnv<'_>, thread_id: &str) -> bool {
    let mut db = lock_db(env.db);
    let Some(conn) = db.as_mut() else {
        return false;
    };
    if !matches!(log_failure(DbOp::Read, account::get(conn)), Ok(Some(_))) {
        return false;
    }
    log_failure(DbOp::Write, queue_after_delete(conn, thread_id)).unwrap_or(false)
}

/// Stores that the branch stays, so the thread leaves the deletable count. A failure leaves the
/// row for the next check to correct, and the fresh check before every deletion still refuses it.
fn store_not_deletable(env: &FetchEnv<'_>, thread_id: &str) {
    let db = lock_db(env.db);
    let Some(conn) = db.as_ref() else { return };
    if !matches!(log_failure(DbOp::Read, account::get(conn)), Ok(Some(_))) {
        return;
    }
    let updated = branch_holders(conn, thread_id).and_then(|ids| {
        for id in ids {
            conn.execute(
                "UPDATE thread SET head_branch_deletable = 0 WHERE id = ?1",
                params![id],
            )?;
        }
        Ok(())
    });
    let _ = log_failure(DbOp::Write, updated);
}

fn queue_after_delete(conn: &mut Connection, thread_id: &str) -> rusqlite::Result<bool> {
    let tx = conn.transaction()?;
    for id in branch_holders(&tx, thread_id)? {
        tx.execute(
            "UPDATE thread SET head_branch_exists = 0, head_branch_deletable = 0 WHERE id = ?1",
            params![id],
        )?;
    }
    let rules = auto_done::AutoDoneRules::load(&tx)?;
    let queued = !rules.is_empty()
        && auto_done::apply(
            &tx,
            thread_id,
            &rules,
            auto_done::Trigger::UserAction,
            Timestamp::now(),
        )?;
    tx.commit()?;
    Ok(queued)
}

/// Deletes the head branch. Returns whether auto-done queued the pull request as Done because of
/// it, so the caller can wake the action queue and refresh the list.
pub async fn delete_branch(env: &FetchEnv<'_>, thread_id: &str) -> Result<bool, DeleteBranchError> {
    delete_one(env, thread_id, Accepts::MergedOrClosed)
        .await
        .map_err(|failed| failed.error)
}

async fn delete_one(env: &FetchEnv<'_>, thread_id: &str, accepts: Accepts) -> Result<bool, Failed> {
    let found = lookup(env.db, thread_id)
        .map_err(|failure| Failed::from(request_failed(failure, FALLBACK_URL)))?;
    let account_id = found.account_id;
    let thread = found.thread;
    let url = thread_url(&thread);
    let number = match (thread.subject_type, thread.subject_number) {
        (SubjectType::PullRequest, Some(number)) => number,
        _ => return Err(refused(BranchRefusal::NotAPullRequest, &url).into()),
    };
    // One `401` budget covers the fresh fetch and the mutation. A refused mutation deleted
    // nothing, so running both again with the new token is safe and re-checks the rules.
    with_fresh_token(
        env,
        |failure: AuthError| Failed::from(request_failed(auth_error(failure), &url)),
        |failed: &Failed| {
            failed.error.failure
                == DeleteBranchFailure::Request {
                    error: ConversationError::SessionEnded,
                }
        },
        |token| {
            let (thread, url) = (&thread, url.clone());
            async move {
                delete_with_token(env, thread, account_id, number, accepts, url, &token).await
            }
        },
    )
    .await?;
    clear_cached_branch(env, thread_id);
    Ok(store_branch_gone(env, thread_id))
}

/// What a request failure does to a bulk run: `None` skips the pull request, because its thread
/// left the inbox, and `Some` ends the run, because every further request would meet the same
/// trouble or the app can't tell it won't.
fn ends_the_run(error: ConversationError) -> Option<ConversationError> {
    match error {
        ConversationError::Gone => None,
        ConversationError::NotFound
        | ConversationError::Forbidden
        | ConversationError::Restricted { .. } => {
            unreachable!("a missing, denied, or restricted request becomes a refusal first")
        }
        stopping => Some(stopping),
    }
}

/// Whether the attempt sent a request to GitHub.
fn sent_a_request(result: &Result<bool, Failed>) -> bool {
    !matches!(
        result,
        Err(Failed {
            error: DeleteBranchError {
                failure: DeleteBranchFailure::Refused {
                    reason: BranchRefusal::NotAPullRequest,
                },
                ..
            },
            ..
        }) | Err(Failed {
            error: DeleteBranchError {
                failure: DeleteBranchFailure::Request {
                    error: ConversationError::Gone,
                },
                ..
            },
            ..
        })
    )
}

/// Deletes the head branches of merged pull requests one at a time, each through the same fresh
/// check as `delete_branch`, so the rules stay in one place. The cached conversation never decides,
/// because it also shows no branch when the user couldn't delete it at the time. A second passes
/// between one pull request's requests and the next's. Offline, a rate limit, a rejected token, a
/// server error, any other failed request, or an unreadable sign-in ends the run: the id that hit
/// it and every later id come back in `not_tried`, so a retry can pass them all again. A thread
/// that left the inbox is skipped with no result. What a run learns is stored: a gone branch
/// (counted as new activity for auto-done) and a refused branch both leave the deletable count.
/// `on_progress` hears each finished pull request. The flag is whether auto-done queued any pull
/// request as Done.
pub async fn delete_merged_branches(
    env: &FetchEnv<'_>,
    thread_ids: &[String],
    mut on_progress: impl FnMut(&DeleteBranchProgress),
) -> (DeleteBranchesSummary, bool) {
    let mut summary = DeleteBranchesSummary {
        deleted: Vec::new(),
        already_gone: Vec::new(),
        refused: Vec::new(),
        skipped: Vec::new(),
        stopped: None,
        not_tried: Vec::new(),
    };
    let mut queued_done = false;
    let mut request_sent = false;
    for (index, thread_id) in thread_ids.iter().enumerate() {
        let thread = match lookup(env.db, thread_id) {
            Ok(found) => found.thread,
            Err(error) => {
                if let Some(stopped) = ends_the_run(error) {
                    summary.stopped = Some(stopped);
                    summary.not_tried = thread_ids[index..].to_vec();
                    break;
                }
                summary.skipped.push(thread_id.clone());
                on_progress(&DeleteBranchProgress::Skipped {
                    thread_id: thread_id.clone(),
                });
                continue;
            }
        };
        if request_sent {
            env.sleeper.sleep(PAUSE_BETWEEN_DELETES).await;
        }
        let result = delete_one(env, thread_id, Accepts::MergedOnly).await;
        request_sent = sent_a_request(&result);
        let failed = match result {
            Ok(queued) => {
                queued_done |= queued;
                summary.deleted.push(thread_id.clone());
                on_progress(&DeleteBranchProgress::Deleted {
                    thread_id: thread_id.clone(),
                });
                continue;
            }
            Err(failed) => failed,
        };
        match failed.error.failure {
            DeleteBranchFailure::Refused {
                reason: BranchRefusal::BranchGone,
            } => {
                queued_done |= store_branch_gone(env, thread_id);
                summary.already_gone.push(thread_id.clone());
                on_progress(&DeleteBranchProgress::AlreadyGone {
                    thread_id: thread_id.clone(),
                });
            }
            DeleteBranchFailure::Refused { reason } => {
                store_not_deletable(env, thread_id);
                let refused = RefusedBranch {
                    thread_id: thread_id.clone(),
                    owner: thread.repo_owner.clone(),
                    repo: thread.repo_name.clone(),
                    branch: failed.branch,
                    reason,
                };
                on_progress(&DeleteBranchProgress::Refused {
                    refused: refused.clone(),
                });
                summary.refused.push(refused);
            }
            DeleteBranchFailure::Request { error } => {
                if let Some(stopped) = ends_the_run(error) {
                    summary.stopped = Some(stopped);
                    summary.not_tried = thread_ids[index..].to_vec();
                    break;
                }
                summary.skipped.push(thread_id.clone());
                on_progress(&DeleteBranchProgress::Skipped {
                    thread_id: thread_id.clone(),
                });
            }
        }
    }
    (summary, queued_done)
}

async fn delete_with_token(
    env: &FetchEnv<'_>,
    thread: &FetchThread,
    account_id: i64,
    number: i64,
    accepts: Accepts,
    mut url: String,
    token: &SecretString,
) -> Result<(), Failed> {
    let data: HeadData = env
        .github
        .graphql(
            "PullRequestHead",
            PULL_REQUEST_HEAD,
            json!({
                "owner": thread.repo_owner,
                "name": thread.repo_name,
                "number": number,
            }),
            token,
        )
        .await
        .map_err(|failure| Failed::from(map_error(failure, &url, env.auth, account_id)))?;
    let pull_request = data
        .repository
        .and_then(|repository| repository.pull_request)
        .ok_or_else(|| Failed::from(refused(BranchRefusal::NoPullRequest, &url)))?;
    if let Some(fresh) = pull_request
        .url
        .as_deref()
        .filter(|fresh| is_github_url(fresh))
    {
        fresh.clone_into(&mut url);
    }
    let branch = pull_request
        .head
        .head_ref
        .as_ref()
        .map(|head_ref| head_ref.name.clone());
    let failed = |error: DeleteBranchError| Failed {
        error,
        branch: branch.clone(),
    };

    let ref_id = check(&pull_request, accepts).map_err(|reason| failed(refused(reason, &url)))?;
    env.github
        .graphql::<Value>("DeleteRef", DELETE_REF, json!({"refId": ref_id}), token)
        .await
        .map_err(|failure| failed(map_error(failure, &url, env.auth, account_id)))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;
    use std::time::Duration;

    use rusqlite::params;
    use serde_json::{Value, json};
    use wiremock::matchers::{body_partial_json, header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    use super::*;
    use crate::auth::credentials::FileStore;
    use crate::auth::credentials::{Credential, CredentialError, CredentialStore};
    use crate::auth::refresh::test_support::{
        ACCOUNT_ID, auth, auth_at, oauth_expiring_in, rotated_pair_reply,
    };
    use crate::conversation::fetch::cached;
    use crate::conversation::normalize::CONVERSATION_FORMAT;
    use crate::db::test_support::{YOUR_PR_MERGED, add_auto_done_rule, temp_db};
    use crate::diagnostics::event::OfflineCause;
    use crate::diagnostics::test_log::lines_on_this_thread;
    use crate::dto::{Account, ConversationBranch, ConversationKind, ConversationState};
    use crate::github::test_support::mock_client;
    use crate::state::ClosableDb;
    use crate::sync::poller::{SleepFuture, Sleeper, TokioSleeper};
    use std::sync::Arc;

    /// Answers at once and records each wait, so a test reads the pause without waiting for it.
    #[derive(Default)]
    struct RecordingSleeper {
        waits: Mutex<Vec<Duration>>,
    }

    impl Sleeper for RecordingSleeper {
        fn sleep(&self, duration: Duration) -> SleepFuture {
            self.waits.lock().unwrap().push(duration);
            Box::pin(std::future::ready(()))
        }
    }

    impl RecordingSleeper {
        fn waits(&self) -> Vec<Duration> {
            self.waits.lock().unwrap().clone()
        }
    }

    struct UnreadableToken;

    impl CredentialStore for UnreadableToken {
        fn get(&self, _: i64) -> Result<Option<Credential>, CredentialError> {
            Err(CredentialError::Read)
        }
        fn set(&self, _: i64, _: &Credential) -> Result<(), CredentialError> {
            Ok(())
        }
        fn delete(&self, _: i64) -> Result<(), CredentialError> {
            Ok(())
        }
    }

    struct FixedToken;

    impl CredentialStore for FixedToken {
        fn get(&self, _: i64) -> Result<Option<Credential>, CredentialError> {
            Ok(Some(Credential::pat("ghp_mock")))
        }
        fn set(&self, _: i64, _: &Credential) -> Result<(), CredentialError> {
            Ok(())
        }
        fn delete(&self, _: i64) -> Result<(), CredentialError> {
            Ok(())
        }
    }

    fn refused_with(reason: BranchRefusal) -> DeleteBranchFailure {
        DeleteBranchFailure::Refused { reason }
    }

    #[test]
    fn should_record_a_database_error_and_nothing_when_signed_out() {
        let (_dir, db) = db_with_thread("PullRequest", Some(7));
        let github = mock_client("http://127.0.0.1:9");
        let auth = auth(Arc::new(FixedToken));
        let env = FetchEnv {
            github: &github,
            auth: &auth,
            db: &db,
            sleeper: &TokioSleeper,
        };
        let run = |sql: &str| lock_db(&db).as_ref().unwrap().execute_batch(sql).unwrap();
        let store_both = || {
            assert!(!store_branch_gone(&env, "t1"));
            store_not_deletable(&env, "t1");
        };

        run("PRAGMA query_only = 1");
        assert_eq!(
            lines_on_this_thread(store_both),
            ["WARN db.failed op=write kind=read_only"; 2]
        );

        run("PRAGMA query_only = 0; DELETE FROM account");
        assert_eq!(lines_on_this_thread(store_both), [""; 0]);

        run("DROP TABLE account");
        assert_eq!(
            lines_on_this_thread(store_both),
            ["WARN db.failed op=read kind=other"; 2]
        );
    }

    #[test]
    fn should_map_each_request_error_to_its_kind() {
        let resume_at = "2026-11-16T06:00:00Z".parse::<Timestamp>().unwrap();
        let request = |error| DeleteBranchFailure::Request { error };
        let denied = |message: &str| {
            refused_with(BranchRefusal::GithubDenied {
                message: message.to_owned(),
            })
        };
        let other = || {
            request(ConversationError::Other {
                message: fetch::REASON_GENERIC.to_owned(),
            })
        };
        let cases = [
            (
                "offline",
                RequestError::Offline(OfflineCause::Connect),
                request(ConversationError::Offline),
            ),
            (
                "not found is the branch being gone",
                RequestError::NotFound,
                refused_with(BranchRefusal::BranchGone),
            ),
            (
                "forbidden keeps GitHub's message",
                RequestError::Forbidden("Protected branch".to_owned()),
                denied("Protected branch"),
            ),
            (
                "graphql keeps GitHub's messages",
                RequestError::untyped_graphql(&["One", "Two"]),
                denied("One; Two"),
            ),
            (
                "graphql without messages is a server error",
                RequestError::untyped_graphql(&[]),
                request(ConversationError::ServerError),
            ),
            (
                "rate limited",
                RequestError::RateLimited { resume_at },
                request(ConversationError::RateLimited {
                    resume_at: "2026-11-16T06:00:00Z".to_owned(),
                }),
            ),
            (
                "unauthorized ends the session",
                RequestError::Unauthorized,
                request(ConversationError::SessionEnded),
            ),
            (
                "http 5xx is a server error",
                RequestError::Http {
                    status: 500,
                    message: "secret".to_owned(),
                },
                request(ConversationError::ServerError),
            ),
            (
                "other http",
                RequestError::Http {
                    status: 422,
                    message: "secret".to_owned(),
                },
                other(),
            ),
        ];
        for (label, input, expected) in cases {
            let mapped = map_error(input, PR_URL, &auth(Arc::new(FixedToken)), ACCOUNT_ID);

            assert_eq!(mapped.failure, expected, "{label}");
            assert_eq!(mapped.pull_request_url, PR_URL, "{label}");
        }
    }

    const UPDATED: &str = "2026-11-16T06:00:00Z";
    const PR_URL: &str = "https://github.com/o/r/pull/7";

    fn db_with_thread(subject_type: &str, number: Option<i64>) -> (tempfile::TempDir, ClosableDb) {
        let (dir, conn) = temp_db();
        account::upsert(
            &conn,
            &Account {
                id: 1,
                login: "octo".to_owned(),
                avatar_url: "https://a/1".to_owned(),
            },
        )
        .unwrap();
        conn.execute(
            "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, subject_type, subject_title, subject_number, reason,
                unread_remote, updated_at, activity_at)
             VALUES ('t1', 'o/r', 'o', 'r', 0, 'https://github.com/o/r', ?1, 'Title', ?2,
                'author', 0, ?3, ?3)",
            params![subject_type, number, UPDATED],
        )
        .unwrap();
        (dir, Mutex::new(Some(conn)))
    }

    fn cache_conversation(db: &ClosableDb) {
        let conversation = Conversation {
            thread_id: "t1".to_owned(),
            kind: ConversationKind::PullRequest,
            title: "Title".to_owned(),
            number: Some(7),
            state: Some(ConversationState::Merged),
            close_reason: None,
            html_url: PR_URL.to_owned(),
            labels: Vec::new(),
            items: Vec::new(),
            branch: Some(ConversationBranch {
                name: "feature".to_owned(),
                ref_id: "REF_stale".to_owned(),
                repo_name_with_owner: "o/r".to_owned(),
            }),
            ci_run: None,
            project_events: None,
            replies_missing: false,
            fetched_for_updated_at: UPDATED.to_owned(),
        };
        let guard = lock_db(db);
        conversations::put(
            guard.as_ref().unwrap(),
            "t1",
            UPDATED,
            CONVERSATION_FORMAT,
            &serde_json::to_string(&conversation).unwrap(),
            0,
        )
        .unwrap();
    }

    fn pull_request(overrides: Value) -> Value {
        let mut base = json!({
            "id": "PR_1", "title": "Title", "number": 7, "state": "MERGED", "isDraft": false, "merged": true,
            "url": PR_URL, "bodyHTML": "<p>b</p>", "createdAt": "2026-11-14T09:00:00Z",
            "author": {"login": "carol", "avatarUrl": "https://a/carol"},
            "headRefOid": "abc123",
            "headRef": {"id": "REF_fresh", "name": "feature", "target": {"oid": "abc123"}},
            "headRepository": {"nameWithOwner": "o/r", "viewerPermission": "WRITE", "defaultBranchRef": {"name": "main"}},
            "timelineItems": {"pageInfo": {"hasNextPage": false, "endCursor": null}, "nodes": []},
        });
        for (key, value) in overrides.as_object().unwrap() {
            base[key] = value.clone();
        }
        json!({"data": {"repository": {"pullRequest": base}}})
    }

    async fn mount_fetch(server: &MockServer, body: Value) {
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(
                json!({"operationName": "PullRequestHead"}),
            ))
            .respond_with(ResponseTemplate::new(200).set_body_json(body))
            .mount(server)
            .await;
    }

    async fn mount_delete(server: &MockServer, body: Value) {
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(json!({"operationName": "DeleteRef"})))
            .respond_with(ResponseTemplate::new(200).set_body_json(body))
            .mount(server)
            .await;
    }

    async fn requests_named(server: &MockServer, operation: &str) -> Vec<Value> {
        server
            .received_requests()
            .await
            .unwrap()
            .iter()
            .filter_map(|request| serde_json::from_slice::<Value>(&request.body).ok())
            .filter(|body| body["operationName"] == operation)
            .collect()
    }

    async fn run(server: &MockServer, db: &ClosableDb) -> Result<bool, DeleteBranchError> {
        let github = mock_client(&server.uri());
        let env = FetchEnv {
            github: &github,
            auth: &auth(Arc::new(FixedToken)),
            db,
            sleeper: &TokioSleeper,
        };
        delete_branch(&env, "t1").await
    }

    #[tokio::test]
    async fn should_delete_with_the_fresh_ref_id_and_clear_the_cached_branch() {
        let server = MockServer::start().await;
        mount_fetch(&server, pull_request(json!({}))).await;
        mount_delete(
            &server,
            json!({"data": {"deleteRef": {"clientMutationId": null}}}),
        )
        .await;
        let (_dir, db) = db_with_thread("PullRequest", Some(7));
        cache_conversation(&db);

        run(&server, &db).await.unwrap();

        let mutations = requests_named(&server, "DeleteRef").await;
        assert_eq!(mutations.len(), 1);
        assert_eq!(mutations[0]["variables"], json!({"refId": "REF_fresh"}));
        let stored = cached(&db, "t1").unwrap().unwrap();
        assert_eq!(stored.branch, None);
        assert_eq!(stored.title, "Title");
    }

    #[tokio::test]
    async fn should_store_the_gone_branch_and_queue_the_users_merged_pull_request_only_with_a_rule_on()
     {
        for (rule_on, expect_queued) in [(true, true), (false, false)] {
            let server = MockServer::start().await;
            mount_fetch(&server, pull_request(json!({}))).await;
            mount_delete(
                &server,
                json!({"data": {"deleteRef": {"clientMutationId": null}}}),
            )
            .await;
            let (_dir, db) = db_with_thread("PullRequest", Some(7));
            {
                let guard = lock_db(&db);
                let conn = guard.as_ref().unwrap();
                conn.execute(
                    "UPDATE thread SET is_author = 1, subject_state = 'merged',
                        head_branch_exists = 1 WHERE id = 't1'",
                    [],
                )
                .unwrap();
                if rule_on {
                    add_auto_done_rule(
                        conn,
                        YOUR_PR_MERGED,
                        "2026-11-10T00:00:00Z".parse::<Timestamp>().unwrap(),
                    );
                }
            }

            let queued = run(&server, &db).await.unwrap();

            let guard = lock_db(&db);
            let conn = guard.as_ref().unwrap();
            let branch_exists: Option<i64> = conn
                .query_row(
                    "SELECT head_branch_exists FROM thread WHERE id = 't1'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            let in_queue: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM action_queue WHERE thread_id = 't1' AND want_done = 1",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(branch_exists, Some(0), "rule on: {rule_on}");
            assert_eq!(queued, expect_queued, "rule on: {rule_on}");
            assert_eq!(in_queue, i64::from(expect_queued), "rule on: {rule_on}");
        }
    }

    #[tokio::test]
    async fn should_queue_a_merged_pull_request_last_updated_before_the_rule_was_turned_on() {
        let server = MockServer::start().await;
        mount_fetch(&server, pull_request(json!({}))).await;
        mount_delete(
            &server,
            json!({"data": {"deleteRef": {"clientMutationId": null}}}),
        )
        .await;
        let (_dir, db) = db_with_thread("PullRequest", Some(7));
        {
            let guard = lock_db(&db);
            let conn = guard.as_ref().unwrap();
            conn.execute(
                "UPDATE thread SET is_author = 1, subject_state = 'merged',
                    head_branch_exists = 1, updated_at = '2026-11-01T00:00:00Z'
                 WHERE id = 't1'",
                [],
            )
            .unwrap();
            add_auto_done_rule(
                conn,
                YOUR_PR_MERGED,
                "2026-11-10T00:00:00Z".parse::<Timestamp>().unwrap(),
            );
        }

        let queued = run(&server, &db).await.unwrap();

        let guard = lock_db(&db);
        let conn = guard.as_ref().unwrap();
        let in_queue: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM action_queue WHERE thread_id = 't1' AND want_done = 1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(queued);
        assert_eq!(in_queue, 1);
    }

    #[tokio::test]
    async fn should_refresh_once_and_recheck_before_deleting_after_a_401_on_an_oauth_token() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/login/oauth/access_token"))
            .respond_with(ResponseTemplate::new(200).set_body_json(rotated_pair_reply()))
            .expect(1)
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(header("authorization", "Bearer gho_old"))
            .and(body_partial_json(json!({"operationName": "DeleteRef"})))
            .respond_with(ResponseTemplate::new(401))
            .mount(&server)
            .await;
        mount_fetch(&server, pull_request(json!({}))).await;
        mount_delete(
            &server,
            json!({"data": {"deleteRef": {"clientMutationId": null}}}),
        )
        .await;
        let (_dir, db) = db_with_thread("PullRequest", Some(7));
        cache_conversation(&db);
        let store_dir = tempfile::tempdir().unwrap();
        let store = Arc::new(FileStore::in_dir(store_dir.path()));
        store.set(ACCOUNT_ID, &oauth_expiring_in(28_000)).unwrap();
        let auth = auth_at(&server.uri(), store as Arc<dyn CredentialStore>);
        let github = mock_client(&server.uri());
        let env = FetchEnv {
            github: &github,
            auth: &auth,
            db: &db,
            sleeper: &TokioSleeper,
        };

        delete_branch(&env, "t1").await.unwrap();

        let tokens = |operation: &'static str| {
            let server = &server;
            async move {
                server
                    .received_requests()
                    .await
                    .unwrap()
                    .iter()
                    .filter(|request| {
                        serde_json::from_slice::<Value>(&request.body)
                            .is_ok_and(|body| body["operationName"] == operation)
                    })
                    .map(|request| {
                        request.headers["authorization"]
                            .to_str()
                            .unwrap()
                            .to_owned()
                    })
                    .collect::<Vec<_>>()
            }
        };
        assert_eq!(
            tokens("PullRequestHead").await,
            vec!["Bearer gho_old", "Bearer gho_new"]
        );
        assert_eq!(
            tokens("DeleteRef").await,
            vec!["Bearer gho_old", "Bearer gho_new"]
        );
        assert_eq!(cached(&db, "t1").unwrap().unwrap().branch, None);
    }

    #[tokio::test]
    async fn should_delete_the_branch_of_a_pull_request_closed_without_merging() {
        let server = MockServer::start().await;
        mount_fetch(
            &server,
            pull_request(json!({"merged": false, "state": "CLOSED"})),
        )
        .await;
        mount_delete(
            &server,
            json!({"data": {"deleteRef": {"clientMutationId": null}}}),
        )
        .await;
        let (_dir, db) = db_with_thread("PullRequest", Some(7));

        run(&server, &db).await.unwrap();

        assert_eq!(requests_named(&server, "DeleteRef").await.len(), 1);
    }

    #[tokio::test]
    async fn should_delete_when_no_conversation_is_cached() {
        let server = MockServer::start().await;
        mount_fetch(&server, pull_request(json!({}))).await;
        mount_delete(
            &server,
            json!({"data": {"deleteRef": {"clientMutationId": null}}}),
        )
        .await;
        let (_dir, db) = db_with_thread("PullRequest", Some(7));

        run(&server, &db).await.unwrap();

        assert_eq!(requests_named(&server, "DeleteRef").await.len(), 1);
        assert_eq!(cached(&db, "t1").unwrap(), None);
    }

    #[tokio::test]
    async fn should_refuse_without_a_mutation_when_the_rules_fail() {
        let cases = [
            (
                "still open",
                pull_request(json!({"merged": false, "state": "OPEN"})),
                BranchRefusal::StillOpen,
            ),
            (
                "branch already gone",
                pull_request(json!({"headRef": null})),
                BranchRefusal::BranchGone,
            ),
            (
                "commits pushed after the merge",
                pull_request(json!({"headRefOid": "older"})),
                BranchRefusal::NewCommits,
            ),
            (
                "default branch",
                pull_request(json!({"headRef": {
                    "id": "REF_main", "name": "main", "target": {"oid": "abc123"},
                }})),
                BranchRefusal::DefaultBranch,
            ),
            (
                "branch protection forbids deletion",
                pull_request(json!({"headRef": {
                    "id": "REF_1", "name": "feature", "target": {"oid": "abc123"},
                    "refUpdateRule": {"allowsDeletions": false},
                }})),
                BranchRefusal::Protected,
            ),
            (
                "a ruleset forbids deletion",
                pull_request(json!({"headRef": {
                    "id": "REF_1", "name": "feature", "target": {"oid": "abc123"},
                    "rules": {"nodes": [{"type": "DELETION"}]},
                }})),
                BranchRefusal::Protected,
            ),
        ];
        for (label, body, reason) in cases {
            let server = MockServer::start().await;
            mount_fetch(&server, body).await;
            mount_delete(
                &server,
                json!({"data": {"deleteRef": {"clientMutationId": null}}}),
            )
            .await;
            let (_dir, db) = db_with_thread("PullRequest", Some(7));
            cache_conversation(&db);

            let failure = run(&server, &db).await.unwrap_err();

            assert_eq!(failure.failure, refused_with(reason), "{label}");
            assert_eq!(failure.pull_request_url, PR_URL, "{label}");
            assert!(
                requests_named(&server, "DeleteRef").await.is_empty(),
                "{label}"
            );
            assert!(
                cached(&db, "t1").unwrap().unwrap().branch.is_some(),
                "{label}"
            );
        }
    }

    #[tokio::test]
    async fn should_refuse_a_thread_that_is_not_a_pull_request_without_any_request() {
        let server = MockServer::start().await;
        let (_dir, db) = db_with_thread("Issue", Some(7));

        let failure = run(&server, &db).await.unwrap_err();

        assert_eq!(
            failure.failure,
            refused_with(BranchRefusal::NotAPullRequest)
        );
        assert_eq!(failure.pull_request_url, "https://github.com/o/r/issues/7");
        assert!(server.received_requests().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn should_refuse_a_pull_request_with_no_number_without_any_request() {
        let server = MockServer::start().await;
        let (_dir, db) = db_with_thread("PullRequest", None);

        let failure = run(&server, &db).await.unwrap_err();

        assert_eq!(
            failure.failure,
            refused_with(BranchRefusal::NotAPullRequest)
        );
        assert!(server.received_requests().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn should_return_githubs_message_and_the_pull_request_url_on_a_graphql_error() {
        let server = MockServer::start().await;
        mount_fetch(&server, pull_request(json!({}))).await;
        mount_delete(
            &server,
            json!({"data": null, "errors": [{
                "type": "FORBIDDEN",
                "message": "Resource not accessible by personal access token",
            }]}),
        )
        .await;
        let (_dir, db) = db_with_thread("PullRequest", Some(7));
        cache_conversation(&db);

        let failure = run(&server, &db).await.unwrap_err();

        assert_eq!(
            failure.failure,
            refused_with(BranchRefusal::GithubDenied {
                message: "Resource not accessible by personal access token".to_owned(),
            })
        );
        assert_eq!(failure.pull_request_url, PR_URL);
        assert!(cached(&db, "t1").unwrap().unwrap().branch.is_some());
    }

    #[tokio::test]
    async fn should_return_a_generic_other_error_for_an_http_error_without_the_body() {
        let server = MockServer::start().await;
        mount_fetch(&server, pull_request(json!({}))).await;
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(json!({"operationName": "DeleteRef"})))
            .respond_with(ResponseTemplate::new(422).set_body_string("secret internal trace"))
            .mount(&server)
            .await;
        let (_dir, db) = db_with_thread("PullRequest", Some(7));

        let failure = run(&server, &db).await.unwrap_err();

        assert_eq!(
            failure.failure,
            DeleteBranchFailure::Request {
                error: ConversationError::Other {
                    message: fetch::REASON_GENERIC.to_owned(),
                },
            }
        );
        assert!(!format!("{failure:?}").contains("secret"));
    }

    #[tokio::test]
    async fn should_return_an_offline_request_error_when_the_network_is_down() {
        let (_dir, db) = db_with_thread("PullRequest", Some(7));
        let github = mock_client("http://127.0.0.1:1");
        let env = FetchEnv {
            github: &github,
            auth: &auth(Arc::new(FixedToken)),
            db: &db,
            sleeper: &TokioSleeper,
        };

        let failure = delete_branch(&env, "t1").await.unwrap_err();

        assert_eq!(
            failure.failure,
            DeleteBranchFailure::Request {
                error: ConversationError::Offline,
            }
        );
        assert_eq!(failure.pull_request_url, "https://github.com/o/r/pull/7");
    }

    fn add_thread(db: &ClosableDb, id: &str, number: i64) {
        let guard = lock_db(db);
        guard
            .as_ref()
            .unwrap()
            .execute(
                "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                    repo_html_url, subject_type, subject_title, subject_number, reason,
                    unread_remote, updated_at, activity_at)
                 VALUES (?1, 'o', 'o', 'r', 0, 'https://github.com/o/r', 'PullRequest', 'Title',
                    ?2, 'author', 0, ?3, ?3)",
                params![id, number, UPDATED],
            )
            .unwrap();
    }

    /// Answers the fresh fetch for one pull request number, with a head ref id of `REF_<number>`.
    async fn mount_fetch_for(server: &MockServer, number: i64, overrides: Value) {
        let mut overrides = overrides;
        overrides["number"] = json!(number);
        if overrides.get("headRef").is_none() {
            overrides["headRef"] = json!({
                "id": format!("REF_{number}"), "name": "feature", "target": {"oid": "abc123"},
            });
        }
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(json!({
                "operationName": "PullRequestHead",
                "variables": {"number": number},
            })))
            .respond_with(ResponseTemplate::new(200).set_body_json(pull_request(overrides)))
            .mount(server)
            .await;
    }

    async fn mount_delete_for(server: &MockServer, ref_id: &str, response: ResponseTemplate) {
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(json!({
                "operationName": "DeleteRef",
                "variables": {"refId": ref_id},
            })))
            .respond_with(response)
            .mount(server)
            .await;
    }

    fn deleted_ok() -> ResponseTemplate {
        ResponseTemplate::new(200)
            .set_body_json(json!({"data": {"deleteRef": {"clientMutationId": null}}}))
    }

    async fn run_many(server: &MockServer, db: &ClosableDb, ids: &[&str]) -> DeleteBranchesSummary {
        run_many_with(server, db, ids, Arc::new(FixedToken)).await.0
    }

    async fn run_many_with(
        server: &MockServer,
        db: &ClosableDb,
        ids: &[&str],
        credentials: Arc<dyn CredentialStore>,
    ) -> (
        DeleteBranchesSummary,
        Vec<DeleteBranchProgress>,
        Vec<Duration>,
    ) {
        let github = mock_client(&server.uri());
        let sleeper = RecordingSleeper::default();
        let env = FetchEnv {
            github: &github,
            auth: &auth(credentials),
            db,
            sleeper: &sleeper,
        };
        let ids: Vec<String> = ids.iter().map(|id| (*id).to_owned()).collect();
        let mut progress = Vec::new();
        let (summary, _) =
            delete_merged_branches(&env, &ids, |event| progress.push(event.clone())).await;
        (summary, progress, sleeper.waits())
    }

    fn ids(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| (*value).to_owned()).collect()
    }

    #[tokio::test]
    async fn should_sort_each_pull_request_into_deleted_gone_or_refused_and_move_on() {
        let server = MockServer::start().await;
        let (_dir, db) = db_with_thread("PullRequest", Some(1));
        add_thread(&db, "t2", 2);
        add_thread(&db, "t3", 3);
        add_thread(&db, "t4", 4);
        mount_fetch_for(&server, 1, json!({})).await;
        mount_delete_for(&server, "REF_1", deleted_ok()).await;
        mount_fetch_for(&server, 2, json!({"headRef": null})).await;
        mount_fetch_for(&server, 3, json!({})).await;
        mount_delete_for(
            &server,
            "REF_3",
            ResponseTemplate::new(200).set_body_json(json!({"data": null, "errors": [{
                "type": "FORBIDDEN", "message": "Cannot delete a protected branch",
            }]})),
        )
        .await;
        mount_fetch_for(&server, 4, json!({})).await;
        mount_delete_for(&server, "REF_4", deleted_ok()).await;

        let summary = run_many(&server, &db, &["t1", "t2", "t3", "t4"]).await;

        assert_eq!(
            summary,
            DeleteBranchesSummary {
                deleted: ids(&["t1", "t4"]),
                already_gone: ids(&["t2"]),
                refused: vec![RefusedBranch {
                    thread_id: "t3".to_owned(),
                    owner: "o".to_owned(),
                    repo: "r".to_owned(),
                    branch: Some("feature".to_owned()),
                    reason: BranchRefusal::GithubDenied {
                        message: "Cannot delete a protected branch".to_owned(),
                    },
                }],
                skipped: Vec::new(),
                stopped: None,
                not_tried: Vec::new(),
            }
        );
        assert_eq!(requests_named(&server, "DeleteRef").await.len(), 3);
    }

    fn stored(db: &ClosableDb, id: &str) -> (Option<i64>, Option<i64>, bool) {
        let guard = lock_db(db);
        let conn = guard.as_ref().unwrap();
        let (exists, deletable) = conn
            .query_row(
                "SELECT head_branch_exists, head_branch_deletable FROM thread WHERE id = ?1",
                params![id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        let queued = conn
            .query_row(
                "SELECT COUNT(*) FROM action_queue WHERE thread_id = ?1 AND want_done = 1",
                params![id],
                |row| row.get::<_, i64>(0),
            )
            .unwrap()
            == 1;
        (exists, deletable, queued)
    }

    #[tokio::test]
    async fn should_store_what_a_bulk_run_learns_about_each_branch() {
        let server = MockServer::start().await;
        let (_dir, db) = db_with_thread("PullRequest", Some(1));
        for (id, number) in [("t2", 2), ("t3", 3), ("t4", 4)] {
            add_thread(&db, id, number);
        }
        {
            let guard = lock_db(&db);
            let conn = guard.as_ref().unwrap();
            conn.execute(
                "UPDATE thread SET is_author = 1, subject_state = 'merged',
                    head_branch_exists = 1, head_branch_deletable = 1",
                [],
            )
            .unwrap();
            add_auto_done_rule(
                conn,
                YOUR_PR_MERGED,
                "2026-11-10T00:00:00Z".parse::<Timestamp>().unwrap(),
            );
        }
        // t1: the branch is gone. t2: a rule refuses. t3: GitHub refuses. t4: deleted.
        mount_fetch_for(&server, 1, json!({"headRef": null})).await;
        mount_fetch_for(
            &server,
            2,
            json!({"headRef": {
                "id": "REF_2", "name": "feature", "target": {"oid": "abc123"},
                "refUpdateRule": {"allowsDeletions": false},
            }}),
        )
        .await;
        mount_fetch_for(&server, 3, json!({})).await;
        mount_delete_for(
            &server,
            "REF_3",
            ResponseTemplate::new(200).set_body_json(json!({"data": null, "errors": [{
                "type": "FORBIDDEN", "message": "Cannot delete a protected branch",
            }]})),
        )
        .await;
        mount_fetch_for(&server, 4, json!({})).await;
        mount_delete_for(&server, "REF_4", deleted_ok()).await;
        let github = mock_client(&server.uri());
        let env = FetchEnv {
            github: &github,
            auth: &auth(Arc::new(FixedToken)),
            db: &db,
            sleeper: &RecordingSleeper::default(),
        };

        let (summary, queued_done) =
            delete_merged_branches(&env, &ids(&["t1", "t2", "t3", "t4"]), |_| {}).await;

        assert_eq!(summary.already_gone, ids(&["t1"]));
        assert_eq!(summary.deleted, ids(&["t4"]));
        assert_eq!(
            summary
                .refused
                .iter()
                .map(|refused| refused.thread_id.as_str())
                .collect::<Vec<_>>(),
            ["t2", "t3"]
        );
        assert!(queued_done);
        // (head_branch_exists, head_branch_deletable, queued as Done)
        assert_eq!(stored(&db, "t1"), (Some(0), Some(0), true));
        assert_eq!(stored(&db, "t2"), (Some(1), Some(0), false));
        assert_eq!(stored(&db, "t3"), (Some(1), Some(0), false));
        assert_eq!(stored(&db, "t4"), (Some(0), Some(0), true));
    }

    #[tokio::test]
    async fn should_store_the_branch_result_on_every_notification_of_the_row() {
        // (the head ref's deletion rule, the branch columns and queued Done of each notification)
        let cases = [
            (json!(null), (Some(0), Some(0), true)),
            (json!({"allowsDeletions": false}), (Some(1), Some(0), false)),
        ];
        for (rule, expected) in cases {
            let server = MockServer::start().await;
            let (_dir, db) = db_with_thread("CheckSuite", None);
            add_thread(&db, "t2", 2);
            {
                let guard = lock_db(&db);
                let conn = guard.as_ref().unwrap();
                // Two runs of pull request 1, which has no notification of its own.
                conn.execute_batch(
                    "UPDATE thread SET repo_full_name = 'o/r', subject_type = 'CheckSuite',
                        subject_number = NULL, ci_pr_number = 1, ci_pr_checked_for = updated_at,
                        is_author = 1, subject_state = 'merged', head_branch_exists = 1,
                        head_branch_deletable = 1",
                )
                .unwrap();
                add_auto_done_rule(
                    conn,
                    YOUR_PR_MERGED,
                    "2026-11-10T00:00:00Z".parse::<Timestamp>().unwrap(),
                );
            }
            mount_fetch_for(
                &server,
                1,
                json!({"headRef": {
                    "id": "REF_1", "name": "feature", "target": {"oid": "abc123"},
                    "refUpdateRule": rule,
                }}),
            )
            .await;
            mount_delete_for(&server, "REF_1", deleted_ok()).await;

            run_many(&server, &db, &["t1"]).await;

            assert_eq!(stored(&db, "t1"), expected, "{rule}");
            assert_eq!(stored(&db, "t2"), expected, "{rule}");
        }
    }

    #[tokio::test]
    async fn should_stop_on_a_rate_limit_and_leave_the_failing_and_later_ids_not_tried() {
        let server = MockServer::start().await;
        let (_dir, db) = db_with_thread("PullRequest", Some(1));
        add_thread(&db, "t2", 2);
        add_thread(&db, "t3", 3);
        mount_fetch_for(&server, 1, json!({})).await;
        mount_delete_for(&server, "REF_1", deleted_ok()).await;
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(json!({
                "operationName": "PullRequestHead",
                "variables": {"number": 2},
            })))
            .respond_with(ResponseTemplate::new(429).insert_header("retry-after", "30"))
            .mount(&server)
            .await;
        mount_fetch_for(&server, 3, json!({})).await;
        mount_delete_for(&server, "REF_3", deleted_ok()).await;

        let summary = run_many(&server, &db, &["t1", "t2", "t3"]).await;

        assert_eq!(summary.deleted, ids(&["t1"]));
        assert_eq!(summary.not_tried, ids(&["t2", "t3"]));
        assert!(matches!(
            summary.stopped,
            Some(ConversationError::RateLimited { .. })
        ));
        assert!(summary.refused.is_empty() && summary.already_gone.is_empty());
        assert_eq!(requests_named(&server, "DeleteRef").await.len(), 1);
    }

    #[tokio::test]
    async fn should_delete_a_live_branch_that_the_saved_conversation_does_not_show() {
        let server = MockServer::start().await;
        mount_fetch_for(&server, 7, json!({})).await;
        mount_delete_for(&server, "REF_7", deleted_ok()).await;
        let (_dir, db) = db_with_thread("PullRequest", Some(7));
        cache_conversation(&db);
        clear_cached_branch(
            &FetchEnv {
                github: &mock_client(&server.uri()),
                auth: &auth(Arc::new(FixedToken)),
                db: &db,
                sleeper: &TokioSleeper,
            },
            "t1",
        );

        let summary = run_many(&server, &db, &["t1"]).await;

        assert_eq!(summary.deleted, ids(&["t1"]));
        assert!(summary.already_gone.is_empty());
        assert_eq!(requests_named(&server, "DeleteRef").await.len(), 1);
    }

    #[tokio::test]
    async fn should_keep_the_fetch_time_when_clearing_the_cached_branch() {
        let server = MockServer::start().await;
        let (_dir, db) = db_with_thread("PullRequest", Some(7));
        cache_conversation(&db);
        {
            let guard = lock_db(&db);
            let conn = guard.as_ref().unwrap();
            let stored = conversations::get(conn, "t1").unwrap().unwrap();
            conversations::put(
                conn,
                "t1",
                UPDATED,
                CONVERSATION_FORMAT,
                &stored.payload_json,
                1_000,
            )
            .unwrap();
        }

        clear_cached_branch(
            &FetchEnv {
                github: &mock_client(&server.uri()),
                auth: &auth(Arc::new(FixedToken)),
                db: &db,
                sleeper: &TokioSleeper,
            },
            "t1",
        );

        let guard = lock_db(&db);
        let stored = conversations::get(guard.as_ref().unwrap(), "t1")
            .unwrap()
            .unwrap();
        let conversation: Conversation = serde_json::from_str(&stored.payload_json).unwrap();
        assert_eq!(conversation.branch, None);
        assert_eq!(stored.fetched_at, 1_000);
    }

    fn server_failure() -> ResponseTemplate {
        ResponseTemplate::new(500).set_body_string("secret internal trace")
    }

    fn http_failure() -> ResponseTemplate {
        ResponseTemplate::new(422).set_body_string("secret internal trace")
    }

    fn unauthorized_failure() -> ResponseTemplate {
        ResponseTemplate::new(401)
    }

    #[tokio::test]
    async fn should_stop_on_a_failure_that_will_repeat_and_leave_the_rest_not_tried() {
        let cases = [
            (
                "server error on the check",
                server_failure as fn() -> ResponseTemplate,
                false,
                ConversationError::ServerError,
            ),
            (
                "server error on the delete",
                server_failure,
                true,
                ConversationError::ServerError,
            ),
            (
                "other http error on the check",
                http_failure,
                false,
                ConversationError::Other {
                    message: fetch::REASON_GENERIC.to_owned(),
                },
            ),
            (
                "other http error on the delete",
                http_failure,
                true,
                ConversationError::Other {
                    message: fetch::REASON_GENERIC.to_owned(),
                },
            ),
            (
                "unauthorized on the check",
                unauthorized_failure,
                false,
                ConversationError::SessionEnded,
            ),
        ];
        for (label, failure, on_delete, expected) in cases {
            let server = MockServer::start().await;
            let (_dir, db) = db_with_thread("PullRequest", Some(1));
            add_thread(&db, "t2", 2);
            add_thread(&db, "t3", 3);
            mount_fetch_for(&server, 1, json!({})).await;
            mount_delete_for(&server, "REF_1", deleted_ok()).await;
            if on_delete {
                mount_fetch_for(&server, 2, json!({})).await;
                mount_delete_for(&server, "REF_2", failure()).await;
            } else {
                Mock::given(method("POST"))
                    .and(path("/graphql"))
                    .and(body_partial_json(json!({
                        "operationName": "PullRequestHead",
                        "variables": {"number": 2},
                    })))
                    .respond_with(failure())
                    .mount(&server)
                    .await;
            }
            mount_fetch_for(&server, 3, json!({})).await;
            mount_delete_for(&server, "REF_3", deleted_ok()).await;

            let summary = run_many(&server, &db, &["t1", "t2", "t3"]).await;

            assert_eq!(summary.deleted, ids(&["t1"]), "{label}");
            assert_eq!(summary.stopped, Some(expected), "{label}");
            assert_eq!(summary.not_tried, ids(&["t2", "t3"]), "{label}");
            assert!(summary.refused.is_empty(), "{label}");
            assert_eq!(
                requests_named(&server, "DeleteRef").await.len(),
                if on_delete { 2 } else { 1 },
                "{label}"
            );
        }
    }

    #[tokio::test]
    async fn should_stop_when_the_saved_sign_in_cannot_be_read() {
        let server = MockServer::start().await;
        let (_dir, db) = db_with_thread("PullRequest", Some(1));
        add_thread(&db, "t2", 2);

        let (summary, _, _) =
            run_many_with(&server, &db, &["t1", "t2"], Arc::new(UnreadableToken)).await;

        assert_eq!(summary.stopped, Some(ConversationError::SignInUnreadable));
        assert_eq!(summary.not_tried, ids(&["t1", "t2"]));
        assert!(summary.deleted.is_empty() && summary.refused.is_empty());
    }

    #[tokio::test]
    async fn should_skip_a_thread_that_left_the_inbox_without_a_result() {
        let server = MockServer::start().await;
        let (_dir, db) = db_with_thread("PullRequest", Some(1));
        add_thread(&db, "t3", 3);
        mount_fetch_for(&server, 1, json!({})).await;
        mount_delete_for(&server, "REF_1", deleted_ok()).await;
        mount_fetch_for(&server, 3, json!({})).await;
        mount_delete_for(&server, "REF_3", deleted_ok()).await;

        let (summary, progress, _) =
            run_many_with(&server, &db, &["t1", "gone", "t3"], Arc::new(FixedToken)).await;

        assert_eq!(summary.skipped, ids(&["gone"]));
        assert_eq!(summary.deleted, ids(&["t1", "t3"]));
        assert_eq!(summary.stopped, None);
        assert!(summary.refused.is_empty() && summary.already_gone.is_empty());
        assert!(progress.contains(&DeleteBranchProgress::Skipped {
            thread_id: "gone".to_owned()
        }));
    }

    #[tokio::test]
    async fn should_pause_a_second_between_pull_requests_that_sent_requests() {
        let server = MockServer::start().await;
        let (_dir, db) = db_with_thread("PullRequest", Some(1));
        add_thread(&db, "t2", 2);
        add_thread(&db, "t3", 3);
        for number in 1..=3 {
            mount_fetch_for(&server, number, json!({})).await;
            mount_delete_for(&server, &format!("REF_{number}"), deleted_ok()).await;
        }

        let (_, _, waits) =
            run_many_with(&server, &db, &["t1", "t2", "t3"], Arc::new(FixedToken)).await;

        assert_eq!(waits, vec![Duration::from_secs(1); 2]);
    }

    const RESTRICTION: &str = "Although you appear to have the correct authorization credentials, the `acme-org` organization has enabled OAuth App access restrictions, meaning that data access to third-parties is limited.";

    fn oauth_store() -> (tempfile::TempDir, Arc<dyn CredentialStore>) {
        let dir = tempfile::tempdir().unwrap();
        let store = Arc::new(FileStore::in_dir(dir.path()));
        store.set(ACCOUNT_ID, &oauth_expiring_in(28_000)).unwrap();
        (dir, store)
    }

    async fn mount_restricted_delete(server: &MockServer) {
        mount_fetch(server, pull_request(json!({}))).await;
        mount_delete(
            server,
            json!({"data": null, "errors": [{"type": "FORBIDDEN", "message": RESTRICTION}]}),
        )
        .await;
    }

    #[tokio::test]
    async fn should_name_the_organization_when_an_oauth_sign_in_is_blocked_from_deleting() {
        let server = MockServer::start().await;
        mount_restricted_delete(&server).await;
        let (_dir, db) = db_with_thread("PullRequest", Some(7));
        let (_store_dir, store) = oauth_store();
        let github = mock_client(&server.uri());
        let env = FetchEnv {
            github: &github,
            auth: &auth_at(&server.uri(), store),
            db: &db,
            sleeper: &RecordingSleeper::default(),
        };

        let failure = delete_branch(&env, "t1").await.unwrap_err();

        assert_eq!(
            failure.failure,
            refused_with(BranchRefusal::OrgBlocked {
                org: Some("acme-org".to_owned())
            })
        );
    }

    #[tokio::test]
    async fn should_give_a_classic_token_githubs_message_for_the_same_restriction() {
        let server = MockServer::start().await;
        mount_restricted_delete(&server).await;
        let (_dir, db) = db_with_thread("PullRequest", Some(7));

        let failure = run(&server, &db).await.unwrap_err();

        assert_eq!(
            failure.failure,
            refused_with(BranchRefusal::GithubDenied {
                message: RESTRICTION.to_owned()
            })
        );
    }

    #[tokio::test]
    async fn should_refuse_a_blocked_organization_in_a_bulk_run_and_move_on() {
        let server = MockServer::start().await;
        let (_dir, db) = db_with_thread("PullRequest", Some(1));
        add_thread(&db, "t2", 2);
        mount_fetch_for(&server, 1, json!({})).await;
        mount_delete_for(
            &server,
            "REF_1",
            ResponseTemplate::new(200).set_body_json(json!({"data": null, "errors": [{
                "type": "FORBIDDEN", "message": RESTRICTION,
            }]})),
        )
        .await;
        mount_fetch_for(&server, 2, json!({})).await;
        mount_delete_for(&server, "REF_2", deleted_ok()).await;
        let (_store_dir, store) = oauth_store();

        let (summary, _, _) = run_many_with(&server, &db, &["t1", "t2"], store).await;

        assert_eq!(summary.deleted, ids(&["t2"]));
        assert_eq!(
            summary.refused,
            vec![RefusedBranch {
                thread_id: "t1".to_owned(),
                owner: "o".to_owned(),
                repo: "r".to_owned(),
                branch: Some("feature".to_owned()),
                reason: BranchRefusal::OrgBlocked {
                    org: Some("acme-org".to_owned())
                },
            }]
        );
    }

    #[tokio::test]
    async fn should_report_each_pull_request_as_it_finishes() {
        let server = MockServer::start().await;
        let (_dir, db) = db_with_thread("PullRequest", Some(1));
        add_thread(&db, "t2", 2);
        add_thread(&db, "t3", 3);
        mount_fetch_for(&server, 1, json!({})).await;
        mount_delete_for(&server, "REF_1", deleted_ok()).await;
        mount_fetch_for(&server, 2, json!({"headRef": null})).await;
        mount_fetch_for(&server, 3, json!({"merged": false, "state": "CLOSED"})).await;

        let (summary, progress, _) = run_many_with(
            &server,
            &db,
            &["t1", "t2", "t3", "missing"],
            Arc::new(FixedToken),
        )
        .await;

        assert_eq!(
            progress,
            vec![
                DeleteBranchProgress::Deleted {
                    thread_id: "t1".to_owned()
                },
                DeleteBranchProgress::AlreadyGone {
                    thread_id: "t2".to_owned()
                },
                DeleteBranchProgress::Refused {
                    refused: summary.refused[0].clone()
                },
                DeleteBranchProgress::Skipped {
                    thread_id: "missing".to_owned()
                },
            ]
        );
        assert_eq!(
            summary.refused,
            vec![RefusedBranch {
                thread_id: "t3".to_owned(),
                owner: "o".to_owned(),
                repo: "r".to_owned(),
                branch: Some("feature".to_owned()),
                reason: BranchRefusal::NotMerged,
            }]
        );
    }
}
