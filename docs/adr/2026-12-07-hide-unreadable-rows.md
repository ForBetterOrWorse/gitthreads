---
date: 2026-12-07
status: accepted
---

# ADR: Hide unreadable conversation rows

## Context

A conversation can hold a row the reader's token cannot read. An example is a cross-reference from a repository in an organization that requires SSO the token has not been authorized for, or an organization that restricts OAuth apps. GitHub's GraphQL API answers with the rest of the data, sets that timeline node to `null`, and adds an error typed `FORBIDDEN` whose `path` points into the node, such as `["repository", "pullRequest", "timelineItems", "nodes", 4, "source"]`. `CrossReferencedEvent.source` is non-null in the schema, so GitHub nulls the whole node rather than the field.

The GraphQL client failed any response with errors. One unreadable row therefore showed the whole thread as no access, or as blocked by an organization when the message named an OAuth restriction (the error states of `2026-12-05-thread-error-states.md`). The normalizer already drops null timeline nodes, so the data GitHub sent was enough to show everything else.

The exact shape GitHub returns comes from the GraphQL spec and has not been seen on a real thread.

## Decision

1. **The conversation queries accept a path-scoped `FORBIDDEN` or `NOT_FOUND` error.** `GitHubClient::graphql_conversation` (`src-tauri/src/github/graphql.rs`) keeps the response's data when every error has one of those types and a `path` below a subject node (`repository.issue`, `repository.pullRequest`, `repository.discussion`, or `repository.object`) that the data still holds. The issue, pull request, discussion, and commit conversation fetches use it (`fetch_page` and `fetch_commit` in `src-tauri/src/conversation/fetch.rs`).
2. **The unreadable row is hidden**, as GitHub's own page hides a cross-reference the reader cannot access. There is no placeholder row.
3. **Every other error still fails the whole fetch.** That covers an untyped error, an error with no `path`, `data: null`, and a null subject node. A conversation is saved, so accepting a temporary error would leave a hole that lasts until the thread updates.
4. **The other queries stay strict.** PR checks, `PullRequestHead`, and `DeleteRef` use `graphql`, and the activity-check batches scope errors per alias on their own.

## Alternatives considered

- **Fail the whole conversation.** One unreadable row hides every readable one and shows an access error the reader cannot fix for the thread itself.
- **A placeholder row**, such as "Referenced from a repository you can't access". It tells the reader only that something hidden exists. It costs UI copy, a glossary entry, a new item kind beside those in `2026-12-03-conversation-timeline-items.md`, and a `CONVERSATION_FORMAT` bump that refetches every opened thread.
- **Accept untyped path-scoped errors too.** They are often temporary, such as a timeout on one node, and the saved copy would keep the hole.

## Consequences

- A thread with an unreadable cross-reference loads with the rest of its timeline.
- The saved copy leaves the row out until the thread next updates, even after the token gains access.
- The reader gets no sign that a row is missing.

## Revisit when

A maintainer sees the real response on a thread and it differs from the spec's shape, or GitHub's page starts to show a placeholder for such rows.
