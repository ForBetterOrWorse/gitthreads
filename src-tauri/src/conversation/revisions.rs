//! The past versions of a post, comment, or review. They are fetched from GitHub when the user
//! asks for them and never stored.

use serde::Deserialize;
use serde_json::json;

use super::fetch::{
    FetchEnv, auth_error, forbidden_unless_oauth, is_unauthorized, lookup, map_error,
    with_fresh_token,
};
use super::normalize::RawEditor;
use crate::dto::{CommentRevision, CommentRevisions, ConversationError};
use crate::github::graphql::COMMENT_REVISIONS;

#[derive(Debug, Deserialize)]
struct RevisionsData {
    node: Option<RawComment>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawComment {
    /// Whether GitHub kept the text as first posted.
    includes_created_edit: bool,
    user_content_edits: Option<RawRevisions>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawRevisions {
    total_count: usize,
    nodes: Option<Vec<Option<RawRevision>>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawRevision {
    edited_at: String,
    /// Despite its name, the whole text of this version. `None` when someone deleted the version.
    diff: Option<String>,
    editor: Option<RawEditor>,
}

fn parse(comment: RawComment) -> CommentRevisions {
    let Some(edits) = comment.user_content_edits else {
        return CommentRevisions {
            revisions: Vec::new(),
            has_original: false,
        };
    };
    let revisions: Vec<CommentRevision> = edits
        .nodes
        .into_iter()
        .flatten()
        .flatten()
        .map(|raw| CommentRevision {
            edited_at: raw.edited_at,
            editor: raw.editor.map(|editor| editor.login),
            text: raw.diff,
        })
        .collect();
    CommentRevisions {
        has_original: comment.includes_created_edit && revisions.len() == edits.total_count,
        revisions,
    }
}

/// The versions of the comment with the node id `comment_id`, always from GitHub. A `401` refreshes
/// an OAuth token once and asks again. The read is safe to repeat.
pub async fn fetch_comment_revisions(
    env: &FetchEnv<'_>,
    thread_id: &str,
    comment_id: &str,
) -> Result<CommentRevisions, ConversationError> {
    let found = lookup(env.db, thread_id)?;
    with_fresh_token(env, auth_error, is_unauthorized, |token| async move {
        env.github
            .graphql_conversation::<RevisionsData>(
                "CommentRevisions",
                COMMENT_REVISIONS,
                json!({"id": comment_id}),
                &token,
            )
            .await
            .map_err(map_error)
            .and_then(|data| data.node.ok_or(ConversationError::NotFound))
            .map(parse)
            .map_err(|error| forbidden_unless_oauth(error, env.auth, found.account_id))
    })
    .await
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    #[test]
    fn should_claim_the_original_only_when_github_returned_it() {
        let edit = |text: Value| json!({"editedAt": "2026-12-05T10:00:00Z", "diff": text, "editor": {"login": "ann"}});
        // Whether GitHub kept the original, how many versions exist, and whether the answer has the original.
        let cases = [(true, 2, true), (false, 2, false), (true, 101, false)];
        for (kept, total, expected) in cases {
            let comment = json!({
                "includesCreatedEdit": kept,
                "userContentEdits": {"totalCount": total, "nodes": [edit(json!("new")), edit(Value::Null)]},
            });

            let answer = parse(serde_json::from_value(comment).unwrap());

            assert_eq!(answer.has_original, expected, "{kept} {total}");
            let texts: Vec<_> = answer.revisions.iter().map(|r| r.text.as_deref()).collect();
            assert_eq!(texts, [Some("new"), None]);
        }
    }
}
