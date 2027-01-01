# GitHub API notes

Response shapes and header formats that `src-tauri/examples/api_probe.rs` recorded from live calls on 2026-11-16, using a classic token that had only the `notifications` scope. Example values are fake. Use this doc instead of calling the API again. The mock server and the parsers build on it.

## Conditional requests: use the ETag

Poll with `If-None-Match: <ETag>`. `If-Modified-Since` never returns `304` on the notifications list.

| Request                   | Validator                            | Repeat status | Rate-limit cost of the repeat |
| ------------------------- | ------------------------------------ | ------------- | ----------------------------- |
| `?all=true&per_page=50`   | `If-Modified-Since: <Last-Modified>` | `200`         | 1                             |
| `?all=true&per_page=50`   | `If-None-Match: <ETag>`              | `304`         | 0                             |
| `?per_page=50` (no `all`) | `If-Modified-Since: <Last-Modified>` | `200`         | 1                             |
| `?per_page=50` (no `all`) | `If-None-Match: <ETag>`              | `304`         | 0                             |

- The probe sent each repeat seconds after the first call, with the value from the first response, so the list had not changed.
- On these two URLs the `ETag` is strong, with no `W/` prefix. It is a quoted 64-character lowercase hex string, for example `"3f2a9c...e1"`. Send it back verbatim, quotes included.
- The `ETag` differs between the `all=true` and plain URLs, so it is tied to the exact query.
- The done listing, `?all=true&is_done=true&per_page=50`, returns a weak `ETag` (`W/"..."`), and a repeat with that value verbatim in `If-None-Match` returns `304` (observed 2026-12-04). Its rate-limit cost was not recorded. GitHub documents that a `304` to an authorized conditional request costs nothing ([best practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api), checked 2026-12-23), but this is unmeasured for this URL.

## Done threads: read the `is_done=true` listing

Observed on 2026-12-04 with a classic token, after marking a thread done through `DELETE /notifications/threads/{id}`:

| Query                                       | Lists the done thread? |
| ------------------------------------------- | ---------------------- |
| `GET /notifications?all=true`               | Yes, `unread: false`   |
| `GET /notifications?all=true&is_done=false` | Yes (filter ignored)   |
| `GET /notifications?all=true&is_done=true`  | Yes                    |
| github.com inbox (web)                      | No                     |

- `all=true` lists a done thread the same as a thread that is only read, so the absence of a thread from it says nothing about Done.
- The REST docs say `is_done=false` excludes done threads. GitHub ignores it, so there is no listing of only the threads that are not done. [Community discussion #152852](https://github.com/orgs/community/discussions/152852) reports the same.
- `is_done=true` lists only done threads.
- Done does not change the thread's `updated_at`, so a thread marked done keeps its place in both listings.
- Not checked against the API: new activity on a done thread takes it out of the `is_done=true` listing and moves its `updated_at`. GitHub's web inbox moves such a thread back to the inbox, and the app assumes the API matches.

The app reads both listings in every sync, so a quiet poll sends two conditional requests: the done listing's page 1, then `all=true` page 1, each with its own stored `ETag`.

## Authentication: classic tokens only

- The REST notifications endpoints accept only a personal access token (classic), with the `notifications` or `repo` scope. GitHub does not support fine-grained tokens or GitHub App tokens for notifications ([REST notifications docs](https://docs.github.com/en/rest/activity/notifications), checked 2026-11-16).
- The GraphQL API has no notifications query.
- With only the `notifications` scope, `GET /notifications` lists threads from private repositories too (titles included). Reading their conversations needs `repo`.

## 1. `GET /user`

- `github-authentication-token-expiration`: present on a token with an expiry. Format `YYYY-MM-DD HH:MM:SS UTC`, for example `2026-11-23 07:00:00 UTC`. Absent on a token without an expiry.
- `x-oauth-scopes`: the token's scopes. With one scope it is the bare name (`notifications`). GitHub's docs separate multiple scopes with a comma and a space (`notifications, read:org, repo`). The probe token had one scope, so the probe did not observe the separator.
- Body fields used: `id` (number), `login` (string), `avatar_url` (string). Also present: `name`, `html_url`, `type`, `node_id`, `created_at`, `updated_at`, and the `*_url` links. `bio`, `company`, `email`, `location`, `twitter_username`, and `hireable` can be `null`.
- An avatar address on `avatars.githubusercontent.com` takes an `s` query parameter, the size in pixels. Without it, GitHub serves pictures of up to 460 by 460 (checked 2026-12-23). The app sets it with `sizedAvatarUrl`.

## 2. `GET /notifications?all=true&per_page=50`

Headers:

| Header                  | Format                                                             | Example                                                                                                    |
| ----------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `Last-Modified`         | HTTP date                                                          | `Mon, 16 Nov 2026 07:00:00 GMT`                                                                            |
| `X-Poll-Interval`       | seconds                                                            | `60`                                                                                                       |
| `Link`                  | RFC 8288, with `rel="next"` and `rel="last"` when more pages exist | `<https://api.github.com/notifications?all=true&per_page=50&page=2>; rel="next", <...&page=9>; rel="last"` |
| `x-ratelimit-remaining` | integer                                                            | `4998`                                                                                                     |

The response also carries a strong `ETag`. For conditional repeats, see "Conditional requests: use the ETag".

Body: an array of up to 50 threads.

```json
{
  "id": "1234567890",
  "unread": true,
  "reason": "review_requested",
  "updated_at": "2026-11-16T06:30:00Z",
  "last_read_at": null,
  "subject": {
    "title": "Fix the thing",
    "url": "https://api.github.com/repos/octo-org/octo-repo/pulls/42",
    "latest_comment_url": "https://api.github.com/repos/octo-org/octo-repo/issues/comments/987",
    "type": "PullRequest"
  },
  "repository": {
    "id": 1,
    "node_id": "R_xxx",
    "name": "octo-repo",
    "full_name": "octo-org/octo-repo",
    "private": true,
    "html_url": "https://github.com/octo-org/octo-repo",
    "description": null,
    "fork": false,
    "owner": { "login": "octo-org", "id": 2, "type": "Organization", "avatar_url": "https://avatars.githubusercontent.com/u/2?v=4", "html_url": "https://github.com/octo-org" }
  },
  "url": "https://api.github.com/notifications/threads/1234567890",
  "subscription_url": "https://api.github.com/notifications/threads/1234567890/subscription"
}
```

- `last_read_at`: `null` or an ISO 8601 string. `repository.description`: `null` or a string. `subject.latest_comment_url`: `null` or a string.
- `repository` also carries the standard `*_url` template links, and `owner` its `*_url` links, `node_id`, `gravatar_id`, `site_admin`, and `user_view_type`.

## 3. Notification subjects

From one page of 50:

| `subject.type` | Count | `subject.url` null | `latest_comment_url` null |
| -------------- | ----- | ------------------ | ------------------------- |
| `Issue`        | 6     | 0                  | 0                         |
| `PullRequest`  | 44    | 0                  | 9                         |

- Reasons seen: `author`, `comment`, `review_requested`, `state_change`, `subscribed`.
- `latest_comment_url` is `null` on some pull requests (no comments yet), so parsers treat it as optional.
- `Discussion`, `Release`, and `Commit` threads were not in the sample. GitHub doesn't document their shapes; these come from public code that reads real notifications (checked 2026-12-04):
  - `Discussion`: `subject.url` is `null`. The app reads the number from `subject.url` when one is present, and otherwise finds the discussion with the `FindDiscussion` search by title. The mock produces discussions with `subject.url: null`.
  - `Release`: `subject.url` is always `https://api.github.com/repos/{owner}/{repo}/releases/{id}`.
  - `Commit`: `subject.url` is `https://api.github.com/repos/{owner}/{repo}/commits/{sha}`, and `latest_comment_url` is `null` or a commit comment at `https://api.github.com/repos/{owner}/{repo}/comments/{id}`.
- A user's own merge moves the pull request's `updated_at` but not the `updated_at` of its notification (one pull request, observed 2026-12-24: unchanged more than 3 minutes after the merge).
- Editing a comment on an issue or pull request moves its `updatedAt`. Editing an inline review comment or a discussion comment can leave the `updatedAt` of the pull request or discussion as it was (public repositories, observed 2027-01-01: 11 of 12 discussions had an edit newer than their `updatedAt`).

### CI notifications (`CheckSuite`)

Captured from a test repository (observed 2026-12-04):

- `subject.type` is `"CheckSuite"` and the reason is `ci_activity`. `subject.url` and `subject.latest_comment_url` are `null`. No field carries a run id, and the thread id is the notification id.
- The title reads `<workflow name> workflow run[, Attempt #<n>] <outcome> for <branch> branch`. The captured title is `Example CI workflow run failed for feature/example branch`. GitHub does not document titles. Public code that parses real titles (checked 2026-12-04) shows the rest: `, Attempt #<n>` on a re-run, and the outcomes `succeeded`, `failed`, `failed at startup`, `cancelled`, and `skipped`. `failed at startup` is the run conclusion `startup_failure`, not `failure`.
- GitHub's docs don't list the `is:` filters of the Actions run search. It takes a run conclusion: `is:success`, `is:failure`, `is:startup_failure`, `is:cancelled`, and `is:skipped` each list only runs with that conclusion (checked 2026-12-04 on a public repo).
- GitHub opens one thread per failed run, so two failed runs of the same workflow on a branch give two threads with identical titles.
- A run that failed at startup has no check runs, so a commit's checks say nothing about it (8 of 8 such runs on 4 public repositories, checked 2026-12-24).
- The notification arrives about 22 seconds after the run's `updated_at`. The run matching allows more than that (`docs/adr/2026-12-04-ci-run-matching.md`).
- It is delivered only when the user has "On GitHub" turned on for Actions in their notification settings.

Who is notified, from [Notifications for workflow runs](https://docs.github.com/en/actions/concepts/workflows-and-actions/notifications-for-workflow-runs) (checked 2026-12-04):

- A user is notified about workflow runs they triggered, which the run's `triggering_actor` records. The run matching requires it to be the signed-in user.
- A scheduled workflow notifies the user who created it, or the user who last changed its cron syntax, or the user who re-enabled it. That user need not be the run's `triggering_actor`, so such a notification shows the fallback.

A run's `event` names what started it, such as `push`, `pull_request`, or `schedule`. `head_sha` is the head commit of the pull request on a `pull_request` run, so a `push` run and a `pull_request` run of one push share it. Its `pull_requests` array is not a reliable link: on a public repository, `schedule` and `issues` runs each listed 27 pull requests (checked 2026-12-24).

GraphQL answers which pull request a commit belongs to. `Commit.associatedPullRequests` returns the merged pull request that brought the commit to the default branch, and open pull requests when the commit is not on the default branch (GitHub's GraphQL reference for `Commit`, checked 2026-12-24). `Repository.pullRequests(headRefName:)` finds the ones on a branch.

### Security advisories (`RepositoryAdvisory`)

A repository security advisory, such as a privately reported vulnerability, has its own subject type. GitHub's inbox filters list it as `is:repository-advisory` (checked 2026-12-24). `subject.url` is `null`, and the reason is that of an ordinary thread, such as `comment` or `state_change`, not `security_alert`. The title doesn't hold the advisory's `GHSA-...` id, though GitHub's own inbox shows it (seen in the app and on github.com, 2026-12-27).

The app finds the id with `GET /repos/{owner}/{repo}/security-advisories?sort=updated&direction=desc&per_page=100`, by comparing each `summary` with the notification's title. From [GitHub's docs](https://docs.github.com/en/rest/security-advisories/repository-advisories) (checked 2026-12-27): `ghsa_id`, `summary`, and `html_url` are always present. An unpublished advisory is listed only for the repository's administrators and security managers and for the advisory's collaborators. A classic token needs `repo` or `repository_advisories:read` for one. Not yet checked against live GitHub: that a notification's title equals the `summary`.

### Deployment review requests (`WorkflowRun`)

A deployment that waits for the user's review has subject type `WorkflowRun` and reason `approval_requested`. `subject.url` is `null`. The title reads `<login> requested your review to deploy to an environment`, and names neither the environment nor the run. GitHub's own inbox adds the workflow name and run number, but not the environment (seen in the app and on github.com, 2026-12-28).

Checked on public repositories without a token (2026-12-28):

- **Timing.** Seven notifications each came 22 to 26 seconds after the `created_at` of the run's deployment job (checked through 2026-12-30). GitHub creates a job when the jobs it needs are done, so for a protected environment that is when it starts to wait. The job's `status` is `waiting` until it starts.
- **While it waits,** `GET .../actions/runs/{id}/pending_deployments` names the environment. `current_user_can_approve` says whether the review is the user's. `reviewers` can be empty, as when an app guards the environment.
- **After the review,** `pending_deployments` is empty and `GET .../actions/runs/{id}/approvals` names the environment. An environment with a wait timer adds an entry by `github-actions[bot]` for each job, so an entry by a bot is not a review. A run that only had a timer sent no notification.
- **The `actor` filter of `GET .../actions/runs`** matches `actor`, who started the run first, not `triggering_actor`.
- **A re-run** creates its jobs again, with a new `created_at`, and sends a new notification with the same timing (checked 2026-12-30).

Not yet checked against live GitHub: who the title names when someone other than the first requester re-runs a run.

## 4. Release notes over REST

`GET /repos/{owner}/{repo}/releases/{id}` (probed with `releases/latest` on a public repo) with `Accept: application/vnd.github.html+json`:

- `body_html` is present and non-empty. `body` (Markdown) is absent with this `Accept`.
- Fields used: `body_html`, `name`, `tag_name`, `html_url`, `author { login avatar_url }`, `published_at`, `draft`, `prerelease`.
- The GraphQL `ReleaseNotes` fallback is not needed.

## 5. GraphQL conversations

Probed on a public repository. Each query cost `1` point (`rateLimit { cost }`).

- By GitHub's documented formula, `PullRequestConversation` costs 1 point: 62 requests (the timeline page, 30 each for `onBehalfOf(first: 10)` and `comments(first: 50)`, and `rules(first: 100)`) divided by 100 and rounded, with at most 1,930 nodes. The `commit { statusCheckRollup { state } }` on each `PullRequestCommit` node adds one single-object field per commit node (up to 30 per page), not a connection, so it adds no requests and the estimate stays 62 requests and 1 point. `IssueConversation` costs 1 point with 100 nodes (checked 2026-12-04, [rate limits and query limits](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api)).
- GitHub ends a request that takes more than 10 seconds to process and returns `502` or `504`. A timeout also takes extra points from the primary rate limit for the next hour (checked 2026-12-04, same page). A heavy GraphQL query can instead come back with an untyped error, "Something went wrong while executing your query. This may be the result of a timeout", and GitHub staff advise smaller pages for it (reported in [community discussion #24631](https://github.com/orgs/community/discussions/24631), checked 2026-12-04). Page sizes stay small for that reason: `PullRequestConversation` and `DiscussionConversation` read 30 parents per page, because each parent nests up to 50 review comments or replies, all with `bodyHTML`.
- **Rate limits.** A rate-limited request can answer `200`. GitHub documents an error message with `x-ratelimit-remaining: 0` for the primary limit, and an error message, sometimes with `retry-after`, for a secondary limit. It promises no error `type` ([rate limits and query limits](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api), checked 2026-12-23). The app reads an error typed `RATE_LIMITED` as a limit, and also one typed `RATE_LIMIT` (with `code: "graphql_rate_limit"`), a spelling that comes only from public bug reports from 2026 and has not been observed by the app (checked 2026-12-23). Without either type, the headers or the message count only when `data` is null or absent, because the request that spends the last point still returns data.
- `IssueConversation`: `bodyHTML` present and non-empty. On an issue with no comments or state events, `timelineItems.nodes` is `[]` and `pageInfo.endCursor` is `null`.
- **Issue status.** `Issue.status { name }` is `null` or one of GitHub's fixed statuses, and `Draft` is one of them. The app matches the name, because the schema gives no category key for a draft. GitHub calls the field a public preview that can change, and a removed field fails every query that names it. The timeline has no event for a status change. From `schema.docs.graphql` and the REST issue docs (checked 2026-12-24). The field has not been queried against live GitHub, and neither source says whether it needs a token scope.
- `PullRequestConversation` on a merged PR: `bodyHTML` present. Timeline `__typename` values seen: `IssueComment`, `PullRequestReview`, `MergedEvent`, `ClosedEvent`. A review with no inline comments has `comments.nodes: []`.
- **`headRef` is `null` when the head branch is already deleted**, while `headRefName` and `headRefOid` stay set. Delete-branch logic treats `headRef: null` as "branch gone".
- `headRepository { nameWithOwner viewerPermission defaultBranchRef { name } }` was present. For a pull request from a fork, `headRepository` is the fork, and a viewer with no role in the fork gets `READ` (a public fork) or `null`. Only `WRITE`, `MAINTAIN`, and `ADMIN` can delete a branch. Not yet checked against a live fork pull request.
- **Timeline item facts.** The query files hold the fields the app reads. From GitHub's public schema, `schema.docs.graphql`, and public pages (checked 2026-12-03), these facts shape the queries and the parser:
  - **Commit times.** GitHub exposes no push time for a commit (`pushedDate` is deprecated), so `committedDate` is the only time. A commit made before an approval but pushed after it sorts by GitHub's timeline order, not by that date.
  - **Commit authors.** `author.user` is `null` when the commit email matches no account.
  - **Which side is this conversation.** `ConnectedEvent`, `DisconnectedEvent`, and the duplicate events name two items, and either one can be the conversation itself. The app compares their `id` with the conversation's `id`.
  - **Null other side.** GitHub returns `null` for an item, project, commit, or comment that is gone or that the viewer can't see. The app drops a row that needs it.
  - **Open value lists.** `lockReason`, `minimizedReason`, and `previousReviewState` can gain values. The app keeps the row when it meets a value it does not know. An unknown `blockDuration` drops its row.
  - **Aliases.** The queries alias a field that two types share with different shapes, such as `commit` and `subject`.
  - **Issue or pull request only.** The schema lists some types on both unions although only one can have them. A pull request cannot be transferred, pinned, or converted to a discussion, and GitHub documents issue dependencies for issues only.
  - **Restored branches.** `HeadRefRestoredEvent` has no field of its own, so the query reads `pullRequest { headRefName }`.
  - **Dismissed reviews.** The review's own row is a separate timeline node whose `state` reads `DISMISSED`. The app joins the two by `review.id` and stores the previous state on the review.
  - **Project closers.** `ClosedEvent.closer` can be a `ProjectV2`. The query has no fragment for it, so the row shows no closer.
  - **Project events need `read:project`.** One field without the scope fails the whole query with `INSUFFICIENT_SCOPES`, even for a thread without the event. Counting them with `timelineItems(itemTypes: [...])` needs no extra scope (both observed 2026-12-19, with `totalCount`).
  - **Filtered counts.** Read `filteredCount`, not `totalCount`, to count timeline items of some types. On a pull request, `totalCount` ignores `itemTypes` and counts the whole timeline ([github/docs#47100](https://github.com/github/docs/issues/47100)). The schema's descriptions don't say so. `filteredCount` is not yet observed with the app's own scopes.
  - **Merged rows.** GitHub writes the base repository's owner before the branch name ("into react:main"). The app shows the branch name alone.
  - **The close of a merge.** GitHub records a merge as a `MergedEvent` and a `ClosedEvent`, and its page shows only the merge. The close can be a second later (observed 2026-12-29), so match the two by order, not by time.
- **Partial errors.** Per the GraphQL spec, a field the token cannot read comes back as `null` with an error whose `path` names it, next to the rest of the data. A non-null field passes the `null` up to its nearest nullable parent. `CrossReferencedEvent.source` is non-null, so an unreadable source nulls the whole node in `timelineItems.nodes`, while the error's `path` still ends at `"source"`: `{"type": "FORBIDDEN", "path": ["repository", "pullRequest", "timelineItems", "nodes", 4, "source"], "message": "..."}`. The app keeps such data only for `FORBIDDEN` or `NOT_FOUND` errors scoped below the subject node, and fails on any other error ([Conversations](architecture.md#conversations); `docs/adr/2026-12-07-hide-unreadable-rows.md`). This shape is not yet observed live. Record the real response, with its date, when a maintainer sees one.
- On public issues, `bodyHTML` serves uploaded images and videos from `private-user-images.githubusercontent.com` at a signed address (observed 2026-12-24), which the CSP `img-src` list covers. The signed address answered 404 a little after 5 minutes, while `https://github.com/user-attachments/assets/<uuid>` kept working, for a private repository only when signed in to GitHub (observed 2026-12-23).

### Timeline types: shown and excluded

The conversation queries pass an explicit `itemTypes` list, so GitHub returns only the listed types. A type GitHub adds later is never requested, and a new member of a union the parser reads (`ReferencedSubject`, `IssueOrPullRequest`, `Closer`) has no fragment, so its row is dropped. A maintainer repeats the audit below when the [API change watch](#api-change-watch) reports a GraphQL change.

The rule for every type: a type gets a row if GitHub's page draws it as its own row. A type is excluded if GitHub's page does not draw it, or if what it shows is already in the pane.

#### Audit steps

These steps read only public files, so they need no token and no call to the GitHub API.

1. Fetch the public schema into a new, empty directory: `https://docs.github.com/public/fpt/schema.docs.graphql`. Keep the scripts you write in a different directory, and pass the schema path as an argument.
2. List both enums with `awk '/^enum <Name> /,/^}/' schema.docs.graphql`, for `PullRequestTimelineItemsItemType` and `IssueTimelineItemsItemType`. Keep the lines that match `^\s+[A-Z0-9_]+$`. The pattern must include digits, or the `PROJECT_V2` values drop out.
3. List the members of the `PullRequestTimelineItems` and `IssueTimelineItems` unions, and of `ReferencedSubject`, `IssueOrPullRequest`, and `Closer`. Run this Node script with the repo root and the schema path as arguments. It loads `graphql` from the repo's `node_modules`:

   ```js
   import { createRequire } from 'node:module';
   import { readFileSync } from 'node:fs';
   import { join } from 'node:path';

   const [repoRoot, schemaPath] = process.argv.slice(2);
   const require = createRequire(join(repoRoot, 'package.json'));
   const { buildSchema } = require('graphql');
   const sdl = readFileSync(schemaPath, 'utf8');
   const schema = buildSchema(sdl, { assumeValid: true });
   for (const name of ['PullRequestTimelineItems', 'IssueTimelineItems', 'ReferencedSubject', 'IssueOrPullRequest', 'Closer']) {
     const members = schema
       .getType(name)
       .getTypes()
       .map((type) => type.name);
     console.log(`${name}: ${members.sort().join(' ')}`);
   }
   ```

4. Match each enum value to a union member (`PROJECT_V2_ITEM_STATUS_CHANGED_EVENT` is `ProjectV2ItemStatusChangedEvent`). An enum value with no union member cannot be parsed, so it is excluded until the union gets a member.
5. Diff the enum values against `itemTypes` in `src-tauri/src/github/queries/PullRequestConversation.graphql` and `IssueConversation.graphql`, and against the table in "Excluded types". A value in neither is a type the app does not handle yet: run steps 7 and 8 for it. Every value in `itemTypes` has a fragment in the same file.
6. Check that every member of `ReferencedSubject`, `IssueOrPullRequest`, and `Closer` that the parser reads has a fragment in the query that selects the union. A member with no fragment comes back as `{ __typename }` and the row is dropped.
7. For a new type, open a public github.com thread that has one, signed out and with no token. Check whether GitHub's page draws the type as its own row. If no public thread shows the type, say so when you record the decision in step 8.
8. Add the type to `itemTypes` and a fragment to the query, or add it to "Excluded types" with its reason and the date of the check.
9. Validate each query file offline against the schema from step 1, built as in step 3: `validate(schema, parse(queryText))`, using `parse` and `validate` from `graphql`.

The public schema does not say which scopes a type needs, so offline validation passes a query that GitHub refuses. A field that needs a scope outside the app's base list (`notifications`, `read:org`, `repo`) fails the whole query, so a maintainer checks a new type with a token that has only those scopes before adding it. A type that needs another scope, such as the project event types with `read:project`, goes in the optional project part of the query and is checked in both shapes.

The unions the parser reads have these members: `ReferencedSubject` is `Issue` or `PullRequest`, `IssueOrPullRequest` is `Issue` or `PullRequest`, and `Closer` is `Commit`, `ProjectV2`, or `PullRequest` (checked 2026-12-03).

#### Rules for rows

- An event whose other side is hidden or deleted has no row. GitHub returns `null` for that side (a reference from a private repository the viewer cannot read, or from a deleted issue), and the parser drops the item. GitHub's page is expected to hide such references from a viewer without access. A signed-out check cannot confirm this, because a hidden reference looks the same as one that never existed. Where GitHub's page draws a generic row for a type instead, the row uses GitHub's wording for that case.

#### Excluded types

The `itemTypes` lists in the query files say which types the app shows. The project event types sit in the optional project part of each query. These types are left out:

| Item type                            | Reason                                                                                                                                                                                                           |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SUBSCRIBED_EVENT`                   | GitHub does not draw it. It was not in the page data of about 170 old public issue threads (checked 2026-12-03).                                                                                                 |
| `MENTIONED_EVENT`                    | GitHub does not draw it. It was not in the same sample. A "mentioned this" row on GitHub is a cross-reference.                                                                                                   |
| `UNSUBSCRIBED_EVENT`                 | GitHub does not draw it. It was not in the same sample.                                                                                                                                                          |
| `ARCHIVED_EVENT`                     | The enum has the value, but neither union has an object type for it, so there are no fields to read. Check again in each audit.                                                                                  |
| `UNARCHIVED_EVENT`                   | Same as `ARCHIVED_EVENT`.                                                                                                                                                                                        |
| `PULL_REQUEST_REVIEW_THREAD`         | A thread already shows inside its review row. On about 60 thread rows across 10 public pull requests, every thread sat inside a review row, and GitHub draws no row of its own for it (checked 2026-12-03).      |
| `PULL_REQUEST_COMMIT_COMMENT_THREAD` | GitHub's pull request timeline does not draw commit comments, and its API stopped returning them (GitHub changelog, 2022-08-03).                                                                                 |
| `PULL_REQUEST_REVISION_MARKER`       | GitHub draws "new changes since you last viewed" only for a signed-in viewer after their own review, and signed-out pages draw none (checked 2026-12-03). The commits it points at are already rows in the pane. |
| `ADDED_TO_PROJECT_EVENT`             | Classic project event. GitHub retired classic projects, the schema marks the fields deprecated, and no public thread showed one (checked 2026-12-03).                                                            |
| `REMOVED_FROM_PROJECT_EVENT`         | Classic project event. Same reason as `ADDED_TO_PROJECT_EVENT`.                                                                                                                                                  |
| `MOVED_COLUMNS_IN_PROJECT_EVENT`     | Classic project event. Same reason as `ADDED_TO_PROJECT_EVENT`.                                                                                                                                                  |
| `CONVERTED_NOTE_TO_ISSUE_EVENT`      | Classic project event. Same reason as `ADDED_TO_PROJECT_EVENT`.                                                                                                                                                  |

#### Known limitations

These details are not in the schema, so no query can add them:

- The "as code owners" and "due to automatic review settings" wording on review requests. `ReviewRequestedEvent` has only `actor`, `requestedReviewer`, `createdAt`, `id`, and `pullRequest`.
- The check summary on the merged row ("21 checks passed"). It is page status, not a timeline field.

These details are in the schema, and the app leaves them out:

- Whether a review thread is resolved. `PullRequestReviewThreads` does not select `isResolved`, so an inline comment never shows a resolved mark. The field is a scalar on a node the query already reads, so selecting it would add no cost.

### Review threads (`PullRequestReviewThreads`)

GitHub's timeline leaves out a review that holds only a reply to an inline comment. On a public pull request, `reviews` listed such a review and the timeline did not, in both GraphQL and REST (observed 2026-12-24). The app reads replies from `reviewThreads(first: 30, after) { pageInfo nodes { comments(first: 50) { nodes } } }`, where a thread's first comment is the one the others answer. It is sent only when the timeline returned an inline review comment. A thread shows at most its first 50 comments.

The activity check finds these replies in `reviews(last: 15) { nodes { id state body comments(last: 10) { nodes { replyTo { id } } } } }`, next to its timeline. It relies on three things, seen in GraphQL on one public pull request (observed 2026-12-24):

- `reviews` lists a review that holds only a reply.
- `reviews` is in time order, so `last` returns the newest.
- Such a review has the state `COMMENTED`, an empty body, and `replyTo` set on its comments.

If one of them stops holding, the check misses replies sent on their own. Every other review still comes from the timeline, and a review found in both places counts once.

### Pull request head (`PullRequestHead`)

Delete branch reads the pull request's state and head branch with `PullRequestHead`: `url`, `state`, `merged`, `headRefOid`, `headRef { id name target { oid } }`, and `headRepository { viewerPermission defaultBranchRef { name } }`. It selects no timeline, so it has nothing to page (its one connection, `rules`, is read once) and stays far from the 10-second limit that `PullRequestConversation` can reach. It costs 1 point.

### Pull request checks (`PullRequestChecks`)

Probed on two repositories with GitHub Actions and a third-party app (observed 2026-12-05). The query reads `statusCheckRollup { state contexts(first: 100) { totalCount nodes { ... on CheckRun {...} ... on StatusContext {...} } } }` of a pull request.

- The query takes `$owner`, `$name`, and `$number`, and reads `repository.pullRequest.statusCheckRollup`. It also reads `headRefOid` (not observed on this query), which matches the result to a commit in the timeline. Each node of `contexts(first: 100)` is a `CheckRun` (`name status conclusion startedAt completedAt detailsUrl isRequired(pullRequestNumber:) checkSuite { workflowRun { event workflow { name } } }`) or a `StatusContext` (`context state targetUrl createdAt isRequired(pullRequestNumber:)`). `contexts.totalCount` says when a pull request has more than the 100 read.
- It cost 1 point (`rateLimit { cost }`) on every call, observed without the `stack` fields. With them, GitHub's formula still gives 1 point (see [Connection counts](#connection-counts)). The app runs it when a pull request conversation opens, and again when the open pull request updates.
- `statusCheckRollup` is `null` when the head commit has no checks.
- The rollup `state` seen was `FAILURE` and `PENDING`. A cancelled required check gave `FAILURE`, so the overall result comes from the rollup and not from the individual checks.
- `contexts.nodes` mixes `CheckRun` and `StatusContext` entries. One pull request had 7 check runs and 1 status context.
- A `CheckRun` seen as `COMPLETED` had the conclusions `SUCCESS`, `FAILURE`, `SKIPPED`, `NEUTRAL`, and `CANCELLED`. A running one has `status: IN_PROGRESS`, `conclusion: null`, and `completedAt: null`. A skipped check has `startedAt` equal to `completedAt`. Re-running one job changes only that check's `startedAt` and `completedAt`. The other checks keep their times.
- A check from a third-party app has `checkSuite.workflowRun: null` and `checkSuite.app.name` set. Its `detailsUrl` points off github.com, and so does the `targetUrl` of its `StatusContext`.
- The rollup holds only what has reported. A required check that hasn't is found by comparing names with the base branch's rules: `baseRef.refUpdateRule.requiredStatusCheckContexts` for classic branch protection, and `RequiredStatusChecksParameters.requiredStatusChecks` in `baseRef.rules` for rulesets (GitHub's public GraphQL schema, read 2026-12-28, not observed on the API).
- `stack { number baseRefName entries(first: 100) { nodes { position pullRequest {...} } } }` is `null` on a pull request that is in no stack. `position` 1 is closest to the base branch, and an entry's `pullRequest` can be `null` (GitHub's public GraphQL schema, read 2026-12-28, not observed on the API).
- Merge requirements for every pull request in a stack come from the base branch of the bottom one ([about stacked pull requests](https://docs.github.com/en/pull-requests/get-started/about-stacked-prs), checked 2026-12-28). So the app also compares names with the rules of the `baseRef` at `position` 1. Whether `isRequired(pullRequestNumber:)` follows the same rule is undocumented.
- `autoMergeRequest` is `null` while auto-merge is off. On its own it covers only auto-merge turned on for that pull request, and `autoMergeRequest(includeStack: true)` returns the request that covers it from higher in the stack (GitHub's public GraphQL schema, read 2026-12-29, not observed on the API). The app passes `includeStack` only inside `stack`, so a sign-in that can't read the stack still gets the checks.
- GitHub's docs name no permission for the stack fields (checked 2026-12-28). `graphql_checks` in `src-tauri/src/github/graphql.rs` keeps the answer when every error is at or below `repository.pullRequest.stack`. A missing scope refuses the whole query instead, as with project events, so the app then asks again without the stack. Either way, a sign-in that can't read the stack still gets the checks.
- `isRequired(pullRequestNumber:)` was `false` on every context of a repository with no required checks, and `true` on all five of a repository that requires them.
- A GitHub Actions check's label on the PR page is `<workflow name> / <check name> (<event>)`. The workflow name is `checkSuite.workflowRun.workflow.name`, and the event is `checkSuite.workflowRun.event`.
- Not captured: `QUEUED`, `WAITING`, `REQUESTED`, and `PENDING` statuses, the conclusions `TIMED_OUT`, `STARTUP_FAILURE`, `ACTION_REQUIRED`, and `STALE`, `StatusContext` states other than `SUCCESS`, a null rollup, and more than 100 contexts.

### Workflow approval waits (`WorkflowWaits`)

Observed 2027-01-01:

- A run held for a maintainer's approval is a check suite with `status: COMPLETED`, `conclusion: ACTION_REQUIRED`, and no check runs.
- When every workflow of a commit waits, its `statusCheckRollup` is `null`, so the combined check result can't show the wait.
- `viewer.pullRequests(first: 50, states: OPEN)` with each head commit's check suites cost 1 point (`rateLimit { cost }`). With `first: 100` it cost 2.
- Not observed: how soon GitHub reports a wait, or how soon an approval clears it.

### Issue and pull request details

`CommentRevisions` reads the versions of an edited text through `userContentEdits`, newest first. `diff` is the whole Markdown text of a version, despite its name, and the last one is the text as first posted when `includesCreatedEdit` is true (public repositories, observed 2027-01-01).

`IssueDetails` and `PullRequestDetails` fill the details drawer. From GitHub's public schema, `schema.docs.graphql` (checked 2026-12-31):

- `latestReviews` leaves out reviewers with a pending request. `latestOpinionatedReviews` keeps an approval or a request for changes visible after the same person comments.
- `closedByPullRequestsReferences` returns only open pull requests unless `includeClosedPrs` is true, so a merged pull request that closed the issue needs it.
- A `Team` avatar is nullable while a user's is not, so the query aliases the team's fields.
- The project fields need `read:project`, so they are sent only while Read project changes is on. `projectItems` includes archived items by default, and the app leaves them out.
- An enterprise team asked for a review is left out of the reviewers. The schema does not say which scope `EnterpriseTeam.name` needs, and one missing scope would refuse the details of every pull request.
- Neither query has been run against live GitHub.

## 6. `FindDiscussion`

`search(type: DISCUSSION, first: 5, query: "repo:<owner>/<name> in:title \"<title>\"")` returned one node with an exact title match, fields `number`, `title`, `updatedAt`. Cost `1` point.

## 7. Discussion, commit, and release conversations

The conversation parsers run against the mock server and `wiremock` fixtures shaped like it. No live call was made for them. Values below are fake.

- `DiscussionConversation` (`repository.discussion`): `title`, `number`, `url`, `bodyHTML`, `createdAt`, `closed`, `author { login avatarUrl }`, and `comments(first: 30, after) { pageInfo nodes }`. Each comment has `id`, `bodyHTML`, `createdAt`, `author`, and `replies(first: 50) { totalCount nodes }`; replies have the same fields without `replies`. The mock omits `totalCount`, so `truncated` is never true in mock mode.
- `CommitConversation` (`repository.object(oid)` with `... on Commit`): `messageHeadline`, `messageBodyHTML`, `url`, `committedDate`, `author { user { login avatarUrl } }` (`user` is null when the author has no GitHub account), `comments(first: 100) { nodes { id bodyHTML createdAt author { login avatarUrl } } }`. The mock sends comments with `author { login }` only and no `id`. The app handles the gaps this way:
  - A missing avatar falls back to `https://github.com/{login}.png`.
  - A missing id falls back to `commit-{index}`.
  - An `object` that is not a commit matches no fragment and comes back as `{}`. The app treats that as not found.
- Commit comments are one page of 100. The contract has no `after` variable for `CommitConversation`.
- Release over REST: `GET /repos/o/r/releases/9` with `Accept: application/vnd.github.html+json` returns `name`, `tag_name`, `html_url`, `body_html`, `author { login avatar_url }` (snake case), `published_at`, `draft`, `prerelease`. `name` can be null or empty, so the title falls back to `tag_name`. The app stores `html_url` in `thread.subject_html_url` only when it starts with `https://github.com/`.
- A release notification's `subject.url` is `https://api.github.com/repos/o/r/releases/9` with a numeric id, so the app reads the id from the URL path. It refuses `releases/latest` style URLs.
- The app never sets `subject_number` for commits and releases, because the URL's last segment is not a thread number. Their `Conversation.number` is null.

## 8. Comment URLs in activity checks

This section follows GitHub's public GraphQL schema ([`schema.docs.graphql`](https://docs.github.com/public/fpt/schema.docs.graphql), checked 2026-12-04).

- `IssueComment`, `PullRequestReview`, `PullRequestReviewComment`, and `DiscussionComment` (comments and replies) have a `url` field, a scalar, so selecting it adds no cost.
- `AssignedEvent`, `ReviewRequestedEvent`, and `ReopenedEvent` have no `url`.
- Fragment shapes the app accepts:
  - `#issuecomment-<digits>`: issue and pull request comments.
  - `#pullrequestreview-<digits>`: reviews.
  - `#discussion_r<digits>`: review comments.
  - `#discussioncomment-<digits>`: discussion comments and replies.

  The app drops any other fragment. It stores only the fragment and appends it to the page it builds from stored fields, so the host and path never come from `url`. GitHub ignores a fragment it does not recognize.

## 9. Bot accounts

GitHub marks a GitHub App account, such as Dependabot, Renovate, or GitHub Actions, as a bot. The app reads it from the author of a thread and of each conversation item (checked 2026-12-14).

- GraphQL: an `Actor` field such as `author` resolves to `__typename: "Bot"` for a GitHub App account and `"User"` for a person. A machine user, a normal account run by a script, is a `User`. Bot logins in GraphQL have no `[bot]` suffix (`dependabot`).
- REST: a user object has `"type": "Bot"`, and the login has the suffix (`dependabot[bot]`). The app strips the suffix, so a bot's login reads the same from both APIs.
- `author` is `null` for a deleted account, which GitHub shows as `ghost`. The app treats it as not a bot.

## API change watch

The app's tests run against the mock server, which does not model GitHub's API versions or schema, so a change on GitHub's side leaves CI green. A monthly workflow, "GitHub API watch", fills that gap for both APIs. It reads only public files from the `github/docs` repository and never calls `api.github.com`, so it needs no token. When either API changed in a way that touches the app, it opens one pull request titled "chore: GitHub API changes for review". The report on both APIs is the pull request body. Merging the pull request advances the recorded markers. The decision is in `docs/adr/2026-12-06-api-change-watch.md`.

### Sources

All files are under `https://raw.githubusercontent.com/github/docs/main/`.

| API     | File                                          | Use                                                                                       |
| ------- | --------------------------------------------- | ----------------------------------------------------------------------------------------- |
| GraphQL | `src/graphql/data/fpt/changelog.json`         | The dated list of schema changes and upcoming changes.                                    |
| REST    | `src/rest/lib/config.json`                    | `api-versions.fpt`: the versions GitHub supports.                                         |
| REST    | `src/rest/data/fpt-<version>/<category>.json` | The endpoint descriptions of one version. Each category maps subcategories to operations. |

An operation in a description has `verb`, `requestPath`, `parameters` (`name`, `in`, `required`, `schema`), `statusCodes`, `progAccess`, and `codeExamples[].response.schema`. The check ignores the HTML descriptions. GitHub's REST breaking-change notes (`https://docs.github.com/en/rest/about-the-rest-api/breaking-changes`) are prose, so the script does not read them. A maintainer reads them during a review.

### What each check covers

- **GraphQL.** Changelog entries dated after `graphql.checkedThrough` that name a watched type. A change moves `checkedThrough` to the newest entry's date.
- **REST.** A version in `config.json` newer than `API_VERSION` (`src-tauri/src/github/mod.rs`), and every difference between the recorded snapshot and the newest version's descriptions: an operation removed, a listed parameter removed, moved, retyped, or given a different `required` flag, changed status codes, changed `progAccess`, and a response field removed or retyped. A change writes the new snapshot. For a newer version it also rewrites the `API_VERSION` line. The report lists a newer version as "New version X. The app sends Y.", then each difference.

The REST check reads the descriptions of the newest version. When there is no newer version, that is the version the app sends. REST descriptions carry no dates, so the REST markers are the `API_VERSION` constant and the snapshot instead of a date.

### The watch file

`.github/api-watch.json` has a `graphql` object and a `rest` object. The script writes it as plain two-space JSON, and `.prettierignore` lists it so a reformat does not fight the next run.

| Field                    | Holds                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `graphql.checkedThrough` | The date of the newest changelog entry already handled. Only entries after it are read.                                                                                                                                                                                                                                                                                                        |
| `graphql.schemaNames`    | The two timeline item type enums, the two timeline unions, and the unions the parser reads (`ReferencedSubject`, `IssueOrPullRequest`, `Closer`). Matched in schema changes and upcoming changes.                                                                                                                                                                                              |
| `graphql.upcomingNames`  | Every object and interface type that `PullRequestConversation.graphql` and `IssueConversation.graphql` select fields on, and the review thread types of `PullRequestReviewThreads.graphql`. Matched in upcoming changes only.                                                                                                                                                                  |
| `rest.operations`        | The hand-kept list of every REST call the app makes. Each entry has `verb`, `path`, `category` (the description file that holds it), `parameters` (the query parameters the app sends), and `fields` (the response fields its parser reads). A field path is dotted, and an array is transparent: `jobs.steps.name` reaches into the jobs, then their steps. Body parameters are not recorded. |
| `rest.snapshot`          | What the script recorded last time for each operation: whether it exists, each listed parameter's location, `required` flag, and type, the status codes, `progAccess`, and each listed field's type. An operation that has no `progAccess` in GitHub's data is recorded with every value false.                                                                                                |

When the app adds a REST call or starts reading a new response field, add it to `rest.operations`. Run `pnpm check:api`, which reports it as "not in the snapshot yet". Then run `node scripts/api-watch.mjs --write` to record it. `--write` also advances any other marker that has a pending change, so run it after you have handled those changes.

#### GraphQL matching

GitHub changes its GraphQL schema in place and lists every change in the changelog. Its docs count an added enum value as a "dangerous" change, one that does not break existing queries, and announce a breaking change at least three months ahead, effective on the first day of a quarter (checked 2026-12-03). The conversation queries list their timeline types in an explicit `itemTypes` list, so a type GitHub adds later is never requested, and a new member of a union the parser reads has no fragment and its row is dropped. The watch catches both.

`upcomingNames` is matched in upcoming changes only because GitHub adds fields to types such as `PullRequest` and `Issue` often (14 added fields in five 2026 entries, checked 2026-12-03), and an added field never affects the app. A planned removal of a field the app reads is caught early this way. When a conversation query starts selecting fields on a new type, add the type to `upcomingNames`.

A name matches only inside `<code>` markup, never in prose. The JSON writes some changes as `<code>Type</code>`, upcoming changes as `<code>Type.field</code>`, and some enum and union changes in a malformed shape with the type name after the closing tag (`Enum value 'ARCHIVED_EVENT<code>was added to enum</code>PullRequestTimelineItemsItemType'`). The JSON mixes the well-formed and malformed shapes, sometimes within one entry (checked 2026-12-03). The script matches all three, and `scripts/api-watch-graphql.test.ts` covers each shape.

#### Known gaps

- GitHub publishes free-text strings, such as a notification's `reason` and `subject.type`, as a plain `string` with no list of values (checked 2026-12-06). A new value cannot be detected.
- The descriptions do not record behavior, such as which events produce a notification. The watch cannot catch a change there.
- A REST call that is missing from `rest.operations` is not watched.
- Bumping `API_VERSION` applies the new version's breaking changes to every call at once. CI stays green because the mocks do not model versions, so the review is the only check.

### Running the check

`pnpm check:api` runs `node scripts/api-watch.mjs`, which prints the report and writes nothing. `--write` also updates the watch file and the `API_VERSION` line. `--report <file>` also saves the report to a file. Each check ends as unchanged, changed, or unreadable. A source is unreadable when its fetch fails or its shape does not match what the script expects.

| Result                                | Exit |
| ------------------------------------- | ---- |
| Both unchanged                        | 0    |
| At least one changed                  | 2    |
| None changed, at least one unreadable | 1    |

A missing or malformed `pub const API_VERSION` line in `mod.rs`, or a watch file that fails its shape check, prints "API watch failed: ..." and exits 1.

### The workflow

`.github/workflows/api-watch.yml` runs at 06:00 UTC on the 1st of each month, and on demand from the Actions tab (`workflow_dispatch`).

- A read-only job runs the script. It installs no dependencies.
- While a pull request from this repository's `bot/api-watch` branch is open, the job checks without writing. A fork's pull request from a branch with the same name doesn't count, so it can't silence the watch. It fails only when a source is unreadable, because the open pull request is already the reminder. It never rewrites the branch, so a maintainer's commits on it are safe. Changes newer than the pull request are picked up on the first run after it merges.
- With no such pull request open, a change makes the job save the changes and the report. A second job then opens the pull request. It runs no repository code, accepts only changes to `.github/api-watch.json` and the `API_VERSION` line, and needs only the permissions contents write and pull requests write.
- That second job runs only on `main`, so a manual run from another branch cannot open the pull request.
- The second job overwrites a leftover `bot/api-watch` branch. This is safe because it runs only while no watch pull request is open. A pull request closed without merging leaves the markers unchanged, so the next run reports the same changes again.
- An unreadable source with no other change fails the run, because a passing run would hide that the watch cannot see. An unreadable source alongside a change appears as a "⚠️ Source unreadable" section in the pull request body.
- A failed scheduled run notifies the person who created the workflow or last changed its cron (checked 2026-12-06).
- GitHub disables scheduled workflows in a public repository after 60 days with no repository activity (checked 2026-12-03). If the monthly run stops appearing in the Actions tab, enable the workflow again there.

### Handling a pull request

1. Read both sections of the pull request body.
2. For GraphQL changes, run the audit steps under "Timeline types: shown and excluded" for each named type. Add the type to the queries or record it as excluded. For an upcoming removal of a field the app reads, change the query before the date the change takes effect.
3. For REST changes, read GitHub's breaking-change notes for any new version. Check each listed difference against the code that makes the call.
4. Push code and mock fixes to the pull request branch, wait for CI, and squash-merge, so the marker update and the fixes land as one commit.
5. For a "⚠️ Source unreadable" section, or a failed run, find the source's new path or shape in the `github/docs` repository. Then update the source path or the shape check in the script the section names.

## Rate-limit cost summary

What one send costs. How often the app sends each, and what an hour adds up to, is in [A typical hour](api-usage.md#a-typical-hour).

The "Basis" column says where a price comes from:

- **Measured:** a live call recorded in this doc.
- **Formula:** worked out from GitHub's rules (one REST request counts as one, [REST limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api); GraphQL points come from the [connection count](#connection-counts)) (checked 2026-12-23). Not measured.
- **Unknown:** neither.

| Call                                                                          | Cost                                                                                                                                                                                                                            | Basis    |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `GET /user` (at launch, at sign-in, and on a token change)                    | 1 request                                                                                                                                                                                                                       | Formula  |
| `GET /notifications` page                                                     | 1 request                                                                                                                                                                                                                       | Measured |
| Same, `304` from `If-None-Match` (`If-Modified-Since` never gets one)         | 0                                                                                                                                                                                                                               | Measured |
| Same, `304` on the `is_done=true` listing                                     | 0, as GitHub documents. Unmeasured ("Conditional requests")                                                                                                                                                                     | Formula  |
| `PATCH` and `DELETE /notifications/threads/{id}`                              | 1 request                                                                                                                                                                                                                       | Formula  |
| `PUT /notifications/threads/{id}/subscription`                                | 1 request                                                                                                                                                                                                                       | Formula  |
| `GET /user/teams?per_page=100` page                                           | 1 request, at each launch and after a server error until a fetch succeeds                                                                                                                                                       | Formula  |
| `GET /users/{login}[bot]`                                                     | 1 request                                                                                                                                                                                                                       | Formula  |
| `GET /repos/{owner}/{repo}/actions/runs?branch=&status=completed&per_page=30` | 1 request per branch that a pull request uses in a CI link lookup, and per open of a CI thread with no stored match                                                                                                             | Formula  |
| `GET /repos/{owner}/{repo}/actions/runs/{id}/attempts/{n}/jobs?per_page=100`  | 1 request per open of a CI thread with one matching run                                                                                                                                                                         | Formula  |
| `GET /repos/{owner}/{repo}/security-advisories?per_page=100`                  | 1 request per repository in an advisory lookup                                                                                                                                                                                  | Formula  |
| `GET /repos/{owner}/{repo}/actions/runs?actor=&created=&per_page=100`         | 1 request per deployment lookup, plus the jobs, `pending_deployments`, and `approvals` of the runs that fit                                                                                                                     | Formula  |
| Release `GET`                                                                 | 1 request                                                                                                                                                                                                                       | Formula  |
| `PullRequestConversation`, one page                                           | 1 point                                                                                                                                                                                                                         | Measured |
| `PullRequestReviewThreads`, one page                                          | 1 point                                                                                                                                                                                                                         | Formula  |
| `IssueConversation`, one page                                                 | 1 point                                                                                                                                                                                                                         | Measured |
| `DiscussionConversation`, one page                                            | 1 point                                                                                                                                                                                                                         | Formula  |
| `CommitConversation`                                                          | 1 point                                                                                                                                                                                                                         | Formula  |
| `FindDiscussion`                                                              | 1 point                                                                                                                                                                                                                         | Measured |
| `PullRequestChecks`                                                           | 1 point                                                                                                                                                                                                                         | Formula  |
| `PullRequestDetails`                                                          | 1 point                                                                                                                                                                                                                         | Formula  |
| `CommentRevisions`                                                            | 1 point                                                                                                                                                                                                                         | Measured |
| `IssueDetails`                                                                | 1 point                                                                                                                                                                                                                         | Formula  |
| `PullRequestHead`                                                             | 1 point                                                                                                                                                                                                                         | Formula  |
| `ActivityBatch`, up to 10 threads                                             | 1 to 5 points: 1 to 4 for up to 9 pull requests, and 4 or 5 for a full batch of 10                                                                                                                                              | Formula  |
| `ActivityPages`, up to 10 threads                                             | 1 to 5 points: 5 for a full batch of pull requests                                                                                                                                                                              | Formula  |
| `StateBatch`, up to 100 threads                                               | 1 or 2 points: 1 for up to 74 threads, 2 for 76 to 100                                                                                                                                                                          | Formula  |
| `BranchBatch`, up to 100 pull requests                                        | 1 point                                                                                                                                                                                                                         | Formula  |
| `CheckStatusBatch`, up to 100 pull requests                                   | 1 point                                                                                                                                                                                                                         | Formula  |
| `WorkflowWaits`, 50 pull requests                                             | 1 point                                                                                                                                                                                                                         | Measured |
| `BranchPullRequestsBatch`, up to 100 branches                                 | 1 point                                                                                                                                                                                                                         | Formula  |
| `CommitPullRequests`                                                          | 1 point                                                                                                                                                                                                                         | Formula  |
| `DeleteRef`                                                                   | Unknown: the mutation does not ask for `rateLimit`                                                                                                                                                                              | Unknown  |
| OAuth device code, token poll, and token refresh                              | Nothing from the user's allowance. OAuth token requests have a limit of their own, for the whole OAuth app ([REST limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api), checked 2026-12-23) | Formula  |

### Connection counts

GitHub prices a query by the number of requests needed to fill its connections, assuming each parent connection returns its limit. It divides that number by 100, rounds, and charges at least 1 point ([rate limits and query limits](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api), checked 2026-12-23). The counts below come from the files in `src-tauri/src/github/queries/` and the batch queries built in `src-tauri/src/github/graphql.rs`. They count only connections with `first` or `last`.

| Query                      | Connections                                                                                                                                                             | Requests          | Points |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | ------ |
| `PullRequestConversation`  | Timeline page (1), `onBehalfOf` and `comments` on each of 30 items (60), `rules` (1), `labels` (1)                                                                      | 63                | 1      |
| `PullRequestReviewThreads` | Thread page (1), `comments` on each of 30 threads (30)                                                                                                                  | 31                | 1      |
| `IssueConversation`        | Timeline page (1), `labels` (1)                                                                                                                                         | 2                 | 1      |
| `DiscussionConversation`   | Comment page (1), `replies` on each of 30 comments (30), `labels` (1)                                                                                                   | 32                | 1      |
| `ActivityBatch`            | Per issue or pull request: `timelineItems` (1), `comments` on each of 25 items (25), `reviews` (1), `comments` on each of 15 reviews (15), `commits`, `labels`, `rules` | 45, so 450 for 10 | 4 or 5 |
| `ActivityBatch`            | Per discussion: `comments` (1), `replies` on each of 10 comments (10)                                                                                                   | 11, so 110 for 10 | 1      |
| `ActivityPages`            | Per thread: one page of 50 top-level items (1), and a comment or reply list on each (50)                                                                                | 51, so 510 for 10 | 5      |
| `StateBatch`               | `labels` and `rules`, per pull request                                                                                                                                  | Up to 200         | 1 or 2 |
| `BranchBatch`              | `rules`, per pull request                                                                                                                                               | Up to 100         | 1      |
| `CheckStatusBatch`         | `commits`, per pull request                                                                                                                                             | Up to 100         | 1      |
| `WorkflowWaits`            | `pullRequests` (1), and `commits` and `checkSuites` for each of 50 pull requests (100)                                                                                  | 101               | 1      |
| `BranchPullRequestsBatch`  | `pullRequests`, per branch                                                                                                                                              | Up to 100         | 1      |
| `PullRequestChecks`        | `contexts` (1), `rules` of the base branch (1), `entries` of the stack (1), and `rules` on each of 100 entries (100)                                                    | 103               | 1      |
| `PullRequestDetails`       | `assignedActors`, `reviewRequests`, `latestReviews`, `latestOpinionatedReviews`, `projectItems`, `closingIssuesReferences`                                              | 6                 | 1      |
| `CommentRevisions`         | `userContentEdits`                                                                                                                                                      | 1                 | 1      |
| `IssueDetails`             | `assignedActors`, `projectItems`, `closedByPullRequestsReferences`                                                                                                      | 3                 | 1      |

`CommitPullRequests`, `CommitConversation`, `PullRequestHead`, and `FindDiscussion` read one connection each.

A full `ActivityBatch` of 10 pull requests (450 requests) and a `StateBatch` of 75 (150) fall on a rounding boundary, so either whole number is possible.

A batch query sends both the issue and the pull request selection for each thread, because it cannot tell which one a number is. So an issue may be priced like a pull request, and the pull request count is the figure to plan with.
