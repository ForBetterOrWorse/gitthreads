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
- The done listing, `?all=true&is_done=true&per_page=50`, returns a weak `ETag` (`W/"..."`), and a repeat with that value verbatim in `If-None-Match` returns `304` (observed 2026-12-04). Its rate-limit cost was not recorded.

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

The app reads both listings in every sync, so a quiet poll costs two requests: the done listing's page 1, then `all=true` page 1, each with its own stored `ETag`.

## Authentication: classic tokens only

- The REST notifications endpoints accept only a personal access token (classic), with the `notifications` or `repo` scope. GitHub does not support fine-grained tokens or GitHub App tokens for notifications ([REST notifications docs](https://docs.github.com/en/rest/activity/notifications), checked 2026-11-16).
- The GraphQL API has no notifications query.
- With only the `notifications` scope, `GET /notifications` lists threads from private repositories too (titles included). Reading their conversations needs `repo`.

## 1. `GET /user`

- `github-authentication-token-expiration`: present on a token with an expiry. Format `YYYY-MM-DD HH:MM:SS UTC`, for example `2026-11-23 07:00:00 UTC`. Absent on a token without an expiry.
- `x-oauth-scopes`: the token's scopes. With one scope it is the bare name (`notifications`). GitHub's docs separate multiple scopes with a comma and a space (`notifications, read:org, repo`). The probe token had one scope, so the probe did not observe the separator.
- Body fields used: `id` (number), `login` (string), `avatar_url` (string). Also present: `name`, `html_url`, `type`, `node_id`, `created_at`, `updated_at`, and the `*_url` links. `bio`, `company`, `email`, `location`, `twitter_username`, and `hireable` can be `null`.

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

### CI notifications (`CheckSuite`)

Captured from a test repository (observed 2026-12-04):

- `subject.type` is `"CheckSuite"` and the reason is `ci_activity`. `subject.url` and `subject.latest_comment_url` are `null`. No field carries a run id, and the thread id is the notification id.
- The title reads `<workflow name> workflow run[, Attempt #<n>] <outcome> for <branch> branch`. The captured title is `Example CI workflow run failed for feature/example branch`. GitHub does not document titles. Public code that parses real titles (checked 2026-12-04) shows the rest: `, Attempt #<n>` on a re-run, and the outcomes `succeeded`, `failed`, `failed at startup`, `cancelled`, and `skipped`. `failed at startup` is the run conclusion `startup_failure`, not `failure`.
- GitHub's docs don't list the `is:` filters of the Actions run search. It takes a run conclusion: `is:success`, `is:failure`, `is:startup_failure`, `is:cancelled`, and `is:skipped` each list only runs with that conclusion (checked 2026-12-04 on a public repo).
- GitHub opens one thread per failed run, so two failed runs of the same workflow on a branch give two threads with identical titles.
- The notification arrives about 22 seconds after the run's `updated_at`. The run matching allows 2 minutes (`docs/adr/2026-12-04-ci-run-matching.md`).
- It is delivered only when the user has "On GitHub" turned on for Actions in their notification settings.

Who is notified, from [Notifications for workflow runs](https://docs.github.com/en/actions/concepts/workflows-and-actions/notifications-for-workflow-runs) (checked 2026-12-04):

- A user is notified about workflow runs they triggered, which the run's `triggering_actor` records. The run matching requires it to be the signed-in user.
- A scheduled workflow notifies the user who created it, or the user who last changed its cron syntax, or the user who re-enabled it. That user need not be the run's `triggering_actor`, so such a notification shows the fallback.

#### Linking a run to its pull request

Observed 2026-12-05 on test repositories, from `GET /repos/{owner}/{repo}/actions/runs?branch=<branch>&status=completed&per_page=30` and the pull request search below:

- `workflow_runs[].pull_requests` is an array of `{ id, number, url, head { ref, sha, repo }, base { ref, sha, repo } }`. A `pull_request` run on a same-repo pull request lists that pull request: `head.ref` is the branch, and `base.repo.url` is `https://api.github.com/repos/{owner}/{repo}`.
- GitHub fills the array from the pull requests that are open when the runs are requested. After a pull request merged, every `pull_request` run on its branch listed an empty array. A pull request closed without a merge was not tested.
- Runs from a fork list nothing. Both `pull_request` and `pull_request_target` runs on an open fork pull request have `pull_requests: []`, while `head_repository.full_name` names the fork and `head_repository.owner.login` names the fork's owner. GitHub's issue tracker reports the same gap ([github/docs#22501](https://github.com/github/docs/issues/22501)).
- Seven `push` runs and one `dynamic` run on the default branch list nothing.
- `GET /repos/{owner}/{repo}/pulls?head={fork_owner}:{branch}&state=open` returned exactly the one open pull request from that fork branch, with `head.repo.full_name` set to the fork. It costs one request.
- Not tested: whether a `push` run on a branch with an open pull request lists it, and whether a run that started before the pull request opened lists it afterward. The merged result above suggests the array is computed when the runs are requested. A CI thread whose runs list no pull request has no link and keeps its own row.

## 4. Release notes over REST

`GET /repos/{owner}/{repo}/releases/{id}` (probed with `releases/latest` on a public repo) with `Accept: application/vnd.github.html+json`:

- `body_html` is present and non-empty. `body` (Markdown) is absent with this `Accept`.
- Fields used: `body_html`, `name`, `tag_name`, `html_url`, `author { login avatar_url }`, `published_at`, `draft`, `prerelease`.
- The GraphQL `ReleaseNotes` fallback is not needed.

## 5. GraphQL conversations

Probed on a public repository. Each query cost `1` point (`rateLimit { cost }`).

- By GitHub's documented formula, `PullRequestConversation` costs 1 point: 61 requests (the timeline page of 30, and 30 each for `onBehalfOf(first: 10)` and `comments(first: 50)`) divided by 100 and rounded, with at most 1,830 nodes. The `commit { statusCheckRollup { state } }` on each `PullRequestCommit` node adds one single-object field per commit node (up to 30 per page), not a connection, so it adds no requests and the estimate stays 61 requests and 1 point. `IssueConversation` costs 1 point with 100 nodes (checked 2026-12-04, [rate limits and query limits](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api)).
- GitHub ends a request that takes more than 10 seconds to process and returns `502` or `504`. A timeout also takes extra points from the primary rate limit for the next hour (checked 2026-12-04, same page). A heavy GraphQL query can instead come back with an untyped error, "Something went wrong while executing your query. This may be the result of a timeout", and GitHub staff advise smaller pages for it (reported in [community discussion #24631](https://github.com/orgs/community/discussions/24631), checked 2026-12-04). Page sizes stay small for that reason: `PullRequestConversation` and `DiscussionConversation` read 30 parents per page, because each parent nests up to 50 review comments or replies, all with `bodyHTML`.
- `IssueConversation`: `bodyHTML` present and non-empty. On an issue with no comments or state events, `timelineItems.nodes` is `[]` and `pageInfo.endCursor` is `null`.
- `PullRequestConversation` on a merged PR: `bodyHTML` present. Timeline `__typename` values seen: `IssueComment`, `PullRequestReview`, `MergedEvent`, `ClosedEvent`. A review with no inline comments has `comments.nodes: []`.
- **`headRef` is `null` when the head branch is already deleted**, while `headRefName` and `headRefOid` stay set. Delete-branch logic treats `headRef: null` as "branch gone".
- `headRepository { nameWithOwner viewerPermission defaultBranchRef { name } }` was present. For a pull request from a fork, `headRepository` is the fork, and a viewer with no role in the fork gets `READ` (a public fork) or `null`. Only `WRITE`, `MAINTAIN`, and `ADMIN` can delete a branch. Not yet checked against a live fork pull request.
- Timeline item shapes, from GitHub's public schema, `schema.docs.graphql`:
  - `PullRequestCommit.commit { abbreviatedOid messageHeadline url committedDate statusCheckRollup { state } author { name user { login avatarUrl } } }`. `statusCheckRollup` is `null` for a commit with no checks, and the app shows no mark for it. `author.user` is `null` when the commit email matches no account. GitHub exposes no push time for a commit (`pushedDate` is deprecated), so `committedDate` is the only time, and a commit made before an approval but pushed after it sorts by GitHub's timeline order, not by that date.
  - `HeadRefForcePushedEvent { ref { name } beforeCommit { abbreviatedOid } afterCommit { abbreviatedOid } }`. Each of the three may be `null`.
  - `ConnectedEvent` and `DisconnectedEvent { isCrossRepository source subject }`. `source` and `subject` are each an `Issue` or `PullRequest`, and either one can be the conversation itself, so the app compares their `id` with the conversation's `id`.
  - `CrossReferencedEvent { isCrossRepository willCloseTarget source }`. `source` is an `Issue` or `PullRequest` (`ReferencedSubject`), requested with `__typename` and a fragment per member. A row whose `source` is neither is dropped. This applies to issues and pull requests.
  - `ReferencedEvent { isCrossRepository commitRepository { nameWithOwner } commit { abbreviatedOid messageHeadline url author { name user { login avatarUrl } } } }`. `commit` is nullable, and a row without it is dropped. The query requests it as `referencedCommit: commit`, so it stays apart from a pull request commit's `commit`. This applies to issues and pull requests.
  - `HeadRefDeletedEvent { headRefName }` and `HeadRefRestoredEvent` (no field of its own; the query reads `pullRequest { headRefName }` for the branch name, because GitHub's row names the branch). These apply to pull requests only.
  - `LockedEvent { lockReason }` and `UnlockedEvent`. `lockReason` is `OFF_TOPIC`, `RESOLVED`, `SPAM`, `TOO_HEATED`, or `null`. The app reads a value it does not know as `null`, so a reason GitHub adds later keeps the row. These apply to issues and pull requests.
  - `AutoMergeEnabledEvent`, `AutoSquashEnabledEvent`, and `AutoRebaseEnabledEvent { enabler { login } }`, and `AutoMergeDisabledEvent { disabler { login } reason }`. The merge method follows from the type name. The app shows the user in `enabler` or `disabler` and falls back to `actor` when it is `null`. The query leaves out `reasonCode`. These apply to pull requests only.
  - `TransferredEvent { fromRepository { nameWithOwner } }`, `PinnedEvent`, and `UnpinnedEvent`. The schema lists them for pull requests too, but a pull request cannot be transferred or pinned, so only `IssueConversation` requests them. `fromRepository` is nullable.
  - `AddedToProjectV2Event` and `RemovedFromProjectV2Event { project { title url } }`, `ProjectV2ItemStatusChangedEvent { project { title url } previousStatus status }`, and `ConvertedFromDraftEvent { project { title url } }`. `project` is `null` when the viewer cannot see the project, and the row is dropped. The query leaves out `wasAutomated`. The first three apply to issues and pull requests, and the converted event to issues only. Every field on these types needs the `read:project` scope, so the app requests them only with the Read project changes setting on and that scope granted. Every conversation query also asks `projectEvents: timelineItems(itemTypes: [...]) { totalCount }` over the same item types, which needs no extra scope: a classic token with only `notifications`, `read:org`, and `repo` got `totalCount: 1` and no errors for an issue on a project board (checked 2026-12-19). The app uses the count only for the notice that project changes are hidden.
  - `ParentIssueAddedEvent` and `ParentIssueRemovedEvent { parent }`, and `SubIssueAddedEvent` and `SubIssueRemovedEvent { subIssue }`. Each issue is `{ __typename number title url repository { nameWithOwner } }`, and a `null` issue drops the row. Only `IssueConversation` asks for them.
  - `BlockedByAddedEvent` and `BlockedByRemovedEvent { blockingIssue }`, and `BlockingAddedEvent` and `BlockingRemovedEvent { blockedIssue }`, with the same issue shape and the same `null` rule. `ConvertedToDiscussionEvent { discussion { number title url } }` drops the row when `discussion` is `null`. Only `IssueConversation` asks for these. Both unions list the blocking events, but GitHub's issue dependencies are documented for issues only (checked 2026-12-03).
  - `CommentDeletedEvent { deletedCommentAuthor { login } }` and `UserBlockedEvent { blockDuration blockedUser: subject { login } }`, which both conversation queries request. The query aliases `subject` so it stays apart from the connected event's `subject`. `deletedCommentAuthor` is `null` when the account is gone, and the row reads "deleted a comment". An unknown `blockDuration` or a `null` user drops the row.
  - `DeployedEvent { deployment { environment } }` and `DeploymentEnvironmentChangedEvent { deploymentStatus { environment } }`, which only `PullRequestConversation` requests. A `null` environment drops the row. The query leaves out the deployment `state` and the `ref`, which the row does not show.
  - `IssueCommentPinnedEvent` and `IssueCommentUnpinnedEvent { issueComment { url } }`, which both conversation queries request. A `null` comment, or a URL outside github.com, drops the row.
  - `AddedToMergeQueueEvent { enqueuer { login } }`, `RemovedFromMergeQueueEvent { reason }`, `AddedToStackEvent` and `RemovedFromStackEvent { stackNumber }`, `BaseRefDeletedEvent { baseRefName }`, `BaseRefForcePushedEvent { ref { name } beforeCommit { abbreviatedOid } afterCommit { abbreviatedOid } }`, and `AutomaticBaseChangeSucceededEvent` and `AutomaticBaseChangeFailedEvent { oldBase newBase }`. Only `PullRequestConversation` asks for them. The app shows `enqueuer` as the user of an added row and `actor` for a removal. The query leaves out the merge queue itself, `stackId`, and the removal's `enqueuer` and `beforeCommit`.
  - `IssueTypeAddedEvent` and `IssueTypeRemovedEvent { issueType { name } }`, and `IssueTypeChangedEvent { issueType { name } prevIssueType { name } }`. A `null` type drops the row.
  - `IssueFieldAddedEvent { issueField value options { name } }`, `IssueFieldChangedEvent { issueField previousValue newValue previousOptions { name } newOptions { name } }`, and `IssueFieldRemovedEvent { issueField options { name } }`. `issueField` is the `IssueFields` union, so the query reads `__typename` and `name` on each of its five members (`IssueFieldDate`, `IssueFieldMultiSelect`, `IssueFieldNumber`, `IssueFieldSingleSelect`, `IssueFieldText`). A text, number, or date field carries `value`, and a select field carries its options. The row shows the options' names joined with a comma, or else the value. A field with no name drops the row. The query leaves out the color fields. Only `IssueConversation` asks for them.
  - GitHub's rows on public pull requests read "deleted the X branch", "restored the X branch", "enabled auto-merge" (with no merge method), and "locked and limited conversation to collaborators" (checked 2026-12-03).
  - `PullRequestReview.onBehalfOf(first: 10) { nodes { combinedSlug } }`.
  - `LabeledEvent` and `UnlabeledEvent { label { name } }`; `MilestonedEvent` and `DemilestonedEvent { milestoneTitle }`; `RenamedTitleEvent { previousTitle currentTitle }`; `UnassignedEvent { assignee }`. These apply to issues and pull requests.
  - `BaseRefChangedEvent { previousRefName currentRefName }`, `ReviewRequestRemovedEvent { requestedReviewer }`, and `ReviewDismissedEvent { dismissalMessage previousReviewState pullRequestCommit { commit { abbreviatedOid messageHeadline url } } review { id url author { login } } }`. These apply to pull requests only. `review` can be `null`. `previousReviewState` is kept as GitHub's string, so a state added later does not fail parsing. The dismissed review's own row is a separate timeline node whose `state` reads `DISMISSED`, so the app joins the two by `review.id` and stores the previous state on the review entry.
  - `MarkedAsDuplicateEvent` and `UnmarkedAsDuplicateEvent { isCrossRepository canonical duplicate }`. `canonical` and `duplicate` are each an `Issue` or `PullRequest` (`IssueOrPullRequest`, nullable), requested with `__typename` and a fragment per member. One side is the conversation itself, found by comparing `id` with the conversation's `id`. A row is dropped when its other side is `null` or of another type, or when neither side is this conversation. These apply to issues and pull requests.
  - `ClosedEvent { stateReason closer duplicateOf }`. `closer` is a `Commit` (`abbreviatedOid messageHeadline url repository { nameWithOwner }`), a `PullRequest` (`number title url repository { nameWithOwner }`), or a `ProjectV2`. The query has no fragment for `ProjectV2`, so a project closer reads as no closer and the row keeps its text. `duplicateOf` is read only on `IssueConversation`, and the app keeps it only when `stateReason` is `DUPLICATE`. `closer` applies to issues and pull requests.
  - `MergedEvent { mergeCommit: commit { abbreviatedOid messageHeadline url } mergeRefName }`. The query aliases `commit` so it stays apart from a pull request commit's `commit`. `commit` is nullable.
  - `isMinimized minimizedReason` on `IssueComment`, `PullRequestReview`, `PullRequestReviewComment`, `DiscussionComment` (comments and replies), and `CommitComment`. `isMinimized` is non-null. `minimizedReason` is a nullable string that the schema documents as `abuse`, `off-topic`, `outdated`, `resolved`, `duplicate`, `spam`, or `low-quality` (checked 2026-12-03). The app keeps the reason as GitHub's string, so a value GitHub adds later still shows. The activity queries do not request them. On a public discussion page signed out, GitHub's collapsed line read "This comment was marked as low quality." (checked 2026-12-03).
  - GitHub's merged row on a public pull request reads "merged commit 4c58fc2 into react:main" (checked 2026-12-03). GitHub puts the base repository's owner before the branch name, and the app shows the branch name alone.
- **Partial errors.** Per the GraphQL spec, a field the token cannot read comes back as `null` with an error whose `path` names it, next to the rest of the data. A non-null field passes the `null` up to its nearest nullable parent. `CrossReferencedEvent.source` is non-null, so an unreadable source nulls the whole node in `timelineItems.nodes`, while the error's `path` still ends at `"source"`: `{"type": "FORBIDDEN", "path": ["repository", "pullRequest", "timelineItems", "nodes", 4, "source"], "message": "..."}`. The app keeps such data only for `FORBIDDEN` or `NOT_FOUND` errors scoped below the subject node, and fails on any other error (`docs/architecture.md`, "Conversations"; `docs/adr/2026-12-07-hide-unreadable-rows.md`). This shape is not yet observed live. Record the real response, with its date, when a maintainer sees one.
- This sample showed no image hosts in `bodyHTML`. The CSP `img-src` list stays as designed. Record the hosts if live bodies show others.

### Timeline types: shown and excluded

The conversation queries pass an explicit `itemTypes` list, so GitHub returns only the listed types. A type GitHub adds later is never requested, and a new member of a union the parser reads (`ReferencedSubject`, `IssueOrPullRequest`, `Closer`) has no fragment, so its row is dropped. A maintainer repeats the audit below when the [API change watch](#api-change-watch) reports a GraphQL change.

The rule for every type: a type gets a row if GitHub's page draws it as its own row. A type is excluded if GitHub's page does not draw it, or if what it shows is already in the pane.

#### Audit steps

Agents never use a real token, so none of these steps calls `gh api` or the GitHub API.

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
5. Diff the enum values against `itemTypes` in `src-tauri/src/github/queries/PullRequestConversation.graphql` and `IssueConversation.graphql`, and against the excluded rows in the table below. A value in neither is a type the app does not handle yet: run steps 7 and 8 for it. Every value in `itemTypes` has a fragment in the same file.
6. Check that every member of `ReferencedSubject`, `IssueOrPullRequest`, and `Closer` that the parser reads has a fragment in the query that selects the union. A member with no fragment comes back as `{ __typename }` and the row is dropped.
7. For a new type, open a public github.com thread that has one, signed out and with no token. Check whether GitHub's page draws the type as its own row. Record the date of the check with the result. If no public thread shows the type, say so in its reason.
8. Add the type to `itemTypes` and a fragment to the query, or add it to the excluded rows with its reason.
9. Validate each query file offline against the schema from step 1, built as in step 3: `validate(schema, parse(queryText))`, using `parse` and `validate` from `graphql`.

The public schema does not say which scopes a type needs, so offline validation passes a query that GitHub refuses. A field that needs a scope outside the app's base list (`notifications`, `read:org`, `repo`) fails the whole query, so a maintainer checks a new type with a token that has only those scopes before adding it. A type that needs another scope, such as the project event types with `read:project`, goes in the optional project part of the query and is checked in both shapes.

The current counts are 82 values in `PullRequestTimelineItemsItemType` and 51 in `IssueTimelineItemsItemType`. All 51 issue values are also in the pull request enum. The `PullRequestTimelineItems` union has 80 members and `IssueTimelineItems` has 51. The unions the parser reads have these members: `ReferencedSubject` is `Issue` or `PullRequest`, `IssueOrPullRequest` is `Issue` or `PullRequest`, and `Closer` is `Commit`, `ProjectV2`, or `PullRequest` (checked 2026-12-03).

#### Rules for rows

- An event whose other side is hidden or deleted has no row. GitHub returns `null` for that side (a reference from a private repository the viewer cannot read, or from a deleted issue), and the parser drops the item. GitHub's page is expected to hide such references from a viewer without access. A signed-out check cannot confirm this, because a hidden reference looks the same as one that never existed. Where GitHub's page draws a generic row for a type instead, the row uses GitHub's wording for that case.
- "Applies to" follows the query files: a type is in the issue query, the pull request query, or both. It records where the app requests the type.

#### Type table

One table lists every type the app shows, every type it shows only with a setting on (opt-in), and every type it excludes. Claims about what GitHub's page draws were checked on public threads, signed out.

| Item type                               | Applies to | Status   | Reason                                                                                                                                                                                                                                                                                                         |
| --------------------------------------- | ---------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ISSUE_COMMENT`                         | issue, PR  | shown    | GitHub draws it as a comment.                                                                                                                                                                                                                                                                                  |
| `PULL_REQUEST_REVIEW`                   | PR         | shown    | GitHub draws it as a review, with its inline comments.                                                                                                                                                                                                                                                         |
| `PULL_REQUEST_COMMIT`                   | PR         | shown    | GitHub draws it as a commit row.                                                                                                                                                                                                                                                                               |
| `MERGED_EVENT`                          | PR         | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `CLOSED_EVENT`                          | issue, PR  | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `REOPENED_EVENT`                        | issue, PR  | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `REVIEW_REQUESTED_EVENT`                | PR         | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `REVIEW_REQUEST_REMOVED_EVENT`          | PR         | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `REVIEW_DISMISSED_EVENT`                | PR         | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `ASSIGNED_EVENT`                        | issue, PR  | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `UNASSIGNED_EVENT`                      | issue, PR  | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `LABELED_EVENT`                         | issue, PR  | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `UNLABELED_EVENT`                       | issue, PR  | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `MILESTONED_EVENT`                      | issue, PR  | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `DEMILESTONED_EVENT`                    | issue, PR  | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `RENAMED_TITLE_EVENT`                   | issue, PR  | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `BASE_REF_CHANGED_EVENT`                | PR         | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `HEAD_REF_FORCE_PUSHED_EVENT`           | PR         | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `READY_FOR_REVIEW_EVENT`                | PR         | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `CONVERT_TO_DRAFT_EVENT`                | PR         | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `CONNECTED_EVENT`                       | issue, PR  | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `DISCONNECTED_EVENT`                    | issue, PR  | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `CROSS_REFERENCED_EVENT`                | issue, PR  | shown    | GitHub draws it as a "mentioned this" row with a link to the source (checked 2026-12-03).                                                                                                                                                                                                                      |
| `REFERENCED_EVENT`                      | issue, PR  | shown    | GitHub draws it as a commit reference row ("added a commit that referenced this", checked 2026-12-03).                                                                                                                                                                                                         |
| `HEAD_REF_DELETED_EVENT`                | PR         | shown    | GitHub draws it as its own row ("deleted the X branch", checked 2026-12-03).                                                                                                                                                                                                                                   |
| `HEAD_REF_RESTORED_EVENT`               | PR         | shown    | GitHub draws it as its own row ("restored the X branch", checked 2026-12-03).                                                                                                                                                                                                                                  |
| `LOCKED_EVENT`                          | issue, PR  | shown    | GitHub draws it as its own row (checked 2026-12-03).                                                                                                                                                                                                                                                           |
| `UNLOCKED_EVENT`                        | issue, PR  | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `AUTO_MERGE_ENABLED_EVENT`              | PR         | shown    | GitHub draws it as its own row ("enabled auto-merge", checked 2026-12-03).                                                                                                                                                                                                                                     |
| `AUTO_MERGE_DISABLED_EVENT`             | PR         | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `AUTO_SQUASH_ENABLED_EVENT`             | PR         | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `AUTO_REBASE_ENABLED_EVENT`             | PR         | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `TRANSFERRED_EVENT`                     | issue      | shown    | GitHub draws it as its own row. A pull request cannot be transferred, so only the issue query requests it.                                                                                                                                                                                                     |
| `PINNED_EVENT`                          | issue      | shown    | GitHub draws it as its own row. A pull request cannot be pinned, so only the issue query requests it.                                                                                                                                                                                                          |
| `UNPINNED_EVENT`                        | issue      | shown    | GitHub draws it as its own row. Only the issue query requests it, as for `PINNED_EVENT`.                                                                                                                                                                                                                       |
| `MARKED_AS_DUPLICATE_EVENT`             | issue, PR  | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `UNMARKED_AS_DUPLICATE_EVENT`           | issue, PR  | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `ADDED_TO_PROJECT_V2_EVENT`             | issue, PR  | opt-in   | GitHub draws it as its own row. It needs `read:project`; the app includes it only with the Read project changes setting and that scope. Every field needs the scope, so a query with one blocked field fails as a whole with `INSUFFICIENT_SCOPES`, even for a thread without the event (observed 2026-12-19). |
| `REMOVED_FROM_PROJECT_V2_EVENT`         | issue, PR  | opt-in   | GitHub draws it as its own row. It needs `read:project`; the app includes it only with the Read project changes setting and that scope. Every field needs the scope, so a query with one blocked field fails as a whole with `INSUFFICIENT_SCOPES`, even for a thread without the event (observed 2026-12-19). |
| `PROJECT_V2_ITEM_STATUS_CHANGED_EVENT`  | issue, PR  | opt-in   | GitHub draws it as its own row. It needs `read:project`; the app includes it only with the Read project changes setting and that scope. Every field needs the scope, so a query with one blocked field fails as a whole with `INSUFFICIENT_SCOPES`, even for a thread without the event (observed 2026-12-19). |
| `CONVERTED_FROM_DRAFT_EVENT`            | issue      | opt-in   | GitHub draws it as its own row. It needs `read:project`; the app includes it only with the Read project changes setting and that scope. Every field needs the scope, so a query with one blocked field fails as a whole with `INSUFFICIENT_SCOPES`, even for a thread without the event (observed 2026-12-19). |
| `PARENT_ISSUE_ADDED_EVENT`              | issue      | shown    | GitHub draws it as its own row. Only the issue query requests it.                                                                                                                                                                                                                                              |
| `PARENT_ISSUE_REMOVED_EVENT`            | issue      | shown    | Same as `PARENT_ISSUE_ADDED_EVENT`.                                                                                                                                                                                                                                                                            |
| `SUB_ISSUE_ADDED_EVENT`                 | issue      | shown    | Same as `PARENT_ISSUE_ADDED_EVENT`.                                                                                                                                                                                                                                                                            |
| `SUB_ISSUE_REMOVED_EVENT`               | issue      | shown    | Same as `PARENT_ISSUE_ADDED_EVENT`.                                                                                                                                                                                                                                                                            |
| `ISSUE_TYPE_ADDED_EVENT`                | issue      | shown    | Same as `PARENT_ISSUE_ADDED_EVENT`.                                                                                                                                                                                                                                                                            |
| `ISSUE_TYPE_REMOVED_EVENT`              | issue      | shown    | Same as `PARENT_ISSUE_ADDED_EVENT`.                                                                                                                                                                                                                                                                            |
| `ISSUE_TYPE_CHANGED_EVENT`              | issue      | shown    | Same as `PARENT_ISSUE_ADDED_EVENT`.                                                                                                                                                                                                                                                                            |
| `ISSUE_FIELD_ADDED_EVENT`               | issue      | shown    | Same as `PARENT_ISSUE_ADDED_EVENT`.                                                                                                                                                                                                                                                                            |
| `ISSUE_FIELD_CHANGED_EVENT`             | issue      | shown    | Same as `PARENT_ISSUE_ADDED_EVENT`.                                                                                                                                                                                                                                                                            |
| `ISSUE_FIELD_REMOVED_EVENT`             | issue      | shown    | Same as `PARENT_ISSUE_ADDED_EVENT`.                                                                                                                                                                                                                                                                            |
| `ADDED_TO_MERGE_QUEUE_EVENT`            | PR         | shown    | GitHub draws it as its own row (checked 2026-12-03).                                                                                                                                                                                                                                                           |
| `REMOVED_FROM_MERGE_QUEUE_EVENT`        | PR         | shown    | GitHub draws it as its own row, with its reason when it gives one (checked 2026-12-03).                                                                                                                                                                                                                        |
| `ADDED_TO_STACK_EVENT`                  | PR         | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `REMOVED_FROM_STACK_EVENT`              | PR         | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `BASE_REF_DELETED_EVENT`                | PR         | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `BASE_REF_FORCE_PUSHED_EVENT`           | PR         | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `AUTOMATIC_BASE_CHANGE_SUCCEEDED_EVENT` | PR         | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `AUTOMATIC_BASE_CHANGE_FAILED_EVENT`    | PR         | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `BLOCKED_BY_ADDED_EVENT`                | issue      | shown    | GitHub draws it as its own row. The schema lists it for pull requests too, but GitHub documents issue dependencies for issues only and no public pull request showed one (checked 2026-12-03), so only the issue query requests it.                                                                            |
| `BLOCKED_BY_REMOVED_EVENT`              | issue      | shown    | Same as `BLOCKED_BY_ADDED_EVENT`.                                                                                                                                                                                                                                                                              |
| `BLOCKING_ADDED_EVENT`                  | issue      | shown    | Same as `BLOCKED_BY_ADDED_EVENT`.                                                                                                                                                                                                                                                                              |
| `BLOCKING_REMOVED_EVENT`                | issue      | shown    | Same as `BLOCKED_BY_ADDED_EVENT`.                                                                                                                                                                                                                                                                              |
| `CONVERTED_TO_DISCUSSION_EVENT`         | issue      | shown    | GitHub draws it as its own row. Only issues convert to a discussion, so only the issue query requests it.                                                                                                                                                                                                      |
| `COMMENT_DELETED_EVENT`                 | issue, PR  | shown    | GitHub draws it as its own row (checked 2026-12-03).                                                                                                                                                                                                                                                           |
| `USER_BLOCKED_EVENT`                    | issue, PR  | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `DEPLOYED_EVENT`                        | PR         | shown    | GitHub draws it as its own row (checked 2026-12-03).                                                                                                                                                                                                                                                           |
| `DEPLOYMENT_ENVIRONMENT_CHANGED_EVENT`  | PR         | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `ISSUE_COMMENT_PINNED_EVENT`            | issue, PR  | shown    | GitHub draws it as its own row.                                                                                                                                                                                                                                                                                |
| `ISSUE_COMMENT_UNPINNED_EVENT`          | issue, PR  | shown    | Same as `ISSUE_COMMENT_PINNED_EVENT`.                                                                                                                                                                                                                                                                          |
| `SUBSCRIBED_EVENT`                      | none       | excluded | GitHub does not draw it. It was not in the page data of about 170 old public issue threads (checked 2026-12-03).                                                                                                                                                                                               |
| `MENTIONED_EVENT`                       | none       | excluded | GitHub does not draw it. It was not in the same sample. A "mentioned this" row on GitHub is a cross-reference.                                                                                                                                                                                                 |
| `UNSUBSCRIBED_EVENT`                    | none       | excluded | GitHub does not draw it. It was not in the same sample.                                                                                                                                                                                                                                                        |
| `ARCHIVED_EVENT`                        | none       | excluded | The enum has the value, but neither union has an object type for it, so there are no fields to read. Check again in each audit.                                                                                                                                                                                |
| `UNARCHIVED_EVENT`                      | none       | excluded | Same as `ARCHIVED_EVENT`.                                                                                                                                                                                                                                                                                      |
| `PULL_REQUEST_REVIEW_THREAD`            | none       | excluded | A thread already shows inside its review row. On about 60 thread rows across 10 public pull requests, every thread sat inside a review row, and GitHub draws no row of its own for it (checked 2026-12-03).                                                                                                    |
| `PULL_REQUEST_COMMIT_COMMENT_THREAD`    | none       | excluded | GitHub's pull request timeline does not draw commit comments, and its API stopped returning them (GitHub changelog, 2022-08-03).                                                                                                                                                                               |
| `PULL_REQUEST_REVISION_MARKER`          | none       | excluded | GitHub draws "new changes since you last viewed" only for a signed-in viewer after their own review, and signed-out pages draw none (checked 2026-12-03). The commits it points at are already rows in the pane.                                                                                               |
| `ADDED_TO_PROJECT_EVENT`                | none       | excluded | Classic project event. GitHub retired classic projects, the schema marks the fields deprecated, and no public thread showed one (checked 2026-12-03).                                                                                                                                                          |
| `REMOVED_FROM_PROJECT_EVENT`            | none       | excluded | Classic project event. Same reason as `ADDED_TO_PROJECT_EVENT`.                                                                                                                                                                                                                                                |
| `MOVED_COLUMNS_IN_PROJECT_EVENT`        | none       | excluded | Classic project event. Same reason as `ADDED_TO_PROJECT_EVENT`.                                                                                                                                                                                                                                                |
| `CONVERTED_NOTE_TO_ISSUE_EVENT`         | none       | excluded | Classic project event. Same reason as `ADDED_TO_PROJECT_EVENT`.                                                                                                                                                                                                                                                |

The table has 66 shown types, 4 opt-in types (the project events, which the query includes only with the Read project changes setting), and 12 excluded types, 82 in all, one for each value of `PullRequestTimelineItemsItemType`. With the opt-in types, the issue query has 44 and the pull request query 51. The issue query leaves out 7 of the 51 `IssueTimelineItemsItemType` values: `SUBSCRIBED_EVENT`, `MENTIONED_EVENT`, `UNSUBSCRIBED_EVENT`, and the four classic project events. When a type gets a row, add it as `shown` (or change its excluded row) and fill in "Applies to" from the query files. The "Reason" column for a shown type names where GitHub draws it.

#### Known limitations

These details are not in the schema, so no query can add them:

- The "as code owners" and "due to automatic review settings" wording on review requests. `ReviewRequestedEvent` has only `actor`, `requestedReviewer`, `createdAt`, `id`, and `pullRequest`.
- The check summary on the merged row ("21 checks passed"). It is page status, not a timeline field.

These details are in the schema, and the app leaves them out:

- Whether a review thread is resolved. A pull request conversation reads no `reviewThreads`, so an inline comment never shows a resolved mark. Reading `PullRequest.reviewThreads(first: 100) { nodes { isResolved comments(first: 1) { nodes { id } } } }` raises each pull request conversation page from 2 to 3 points. GitHub's formula adds the requests each connection needs, divides by 100, and rounds (checked 2026-12-03, [rate limits and query limits](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api)). The selection would also repeat on every timeline page, and a pull request with more than 100 threads would need its own paging.

### Pull request head (`PullRequestHead`)

Delete branch reads the pull request's merge state and head branch with `PullRequestHead`: `url`, `merged`, `headRefOid`, `headRef { id name target { oid } }`, and `headRepository { viewerPermission defaultBranchRef { name } }`. It selects no timeline, so it has no connection to page and stays far from the 10-second limit that `PullRequestConversation` can reach. It costs 1 point.

### Pull request checks (`PullRequestChecks`)

Probed on two repositories with GitHub Actions and a third-party app (observed 2026-12-05). The query reads `statusCheckRollup { state contexts(first: 100) { totalCount nodes { ... on CheckRun {...} ... on StatusContext {...} } } }` of a pull request.

- The query takes `$owner`, `$name`, and `$number`, and reads `repository.pullRequest.statusCheckRollup`. Each node of `contexts(first: 100)` is a `CheckRun` (`name status conclusion startedAt completedAt detailsUrl isRequired(pullRequestNumber:) checkSuite { workflowRun { event workflow { name } } app { name } }`) or a `StatusContext` (`context state description targetUrl createdAt isRequired(pullRequestNumber:)`). `contexts.totalCount` says when a pull request has more than the 100 read.
- It cost 1 point (`rateLimit { cost }`) on every call. The app runs it on every open of a pull request conversation.
- `statusCheckRollup` is `null` when the head commit has no checks.
- The rollup `state` seen was `FAILURE` and `PENDING`. A cancelled required check gave `FAILURE`, so the overall result comes from the rollup and not from the individual checks.
- `contexts.nodes` mixes `CheckRun` and `StatusContext` entries. One pull request had 7 check runs and 1 status context.
- A `CheckRun` seen as `COMPLETED` had the conclusions `SUCCESS`, `FAILURE`, `SKIPPED`, `NEUTRAL`, and `CANCELLED`. A running one has `status: IN_PROGRESS`, `conclusion: null`, and `completedAt: null`. A skipped check has `startedAt` equal to `completedAt`. Re-running one job changes only that check's `startedAt` and `completedAt`. The other checks keep their times.
- A check from a third-party app has `checkSuite.workflowRun: null` and `checkSuite.app.name` set. Its `detailsUrl` points off github.com, and so does the `targetUrl` of its `StatusContext`.
- `isRequired(pullRequestNumber:)` was `false` on every context of a repository with no required checks, and `true` on all five of a repository that requires them.
- A GitHub Actions check's label on the PR page is `<workflow name> / <check name> (<event>)`. The workflow name is `checkSuite.workflowRun.workflow.name`, and the event is `checkSuite.workflowRun.event`.
- Not captured: `QUEUED`, `WAITING`, `REQUESTED`, and `PENDING` statuses, the conclusions `TIMED_OUT`, `STARTUP_FAILURE`, `ACTION_REQUIRED`, and `STALE`, `StatusContext` states other than `SUCCESS`, a null rollup, and more than 100 contexts.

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

The app's tests run against the mock server, which does not model GitHub's API versions or schema, so a change on GitHub's side leaves CI green. A monthly workflow, "GitHub API watch", fills that gap for both APIs. It reads only public files from the `github/docs` repository and never calls `api.github.com`, so it needs no token. When either API changed in a way that touches the app, it opens one pull request titled "GitHub API watch: changes to review". The report on both APIs is the pull request body. Merging the pull request advances the recorded markers. The decision is in `docs/adr/2026-12-06-api-change-watch.md`.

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

| Field                    | Holds                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `graphql.checkedThrough` | The date of the newest changelog entry already handled. Only entries after it are read.                                                                                                                                                                                                                                                                                                                                     |
| `graphql.schemaNames`    | The two timeline item type enums, the two timeline unions, and the unions the parser reads (`ReferencedSubject`, `IssueOrPullRequest`, `Closer`). Matched in schema changes and upcoming changes.                                                                                                                                                                                                                           |
| `graphql.upcomingNames`  | Every object and interface type that `PullRequestConversation.graphql` and `IssueConversation.graphql` select fields on. Matched in upcoming changes only.                                                                                                                                                                                                                                                                  |
| `rest.operations`        | The hand-kept list of every REST call the app makes. Each entry has `verb`, `path`, `category` (the description file that holds it), `parameters` (the query parameters the app sends), and `fields` (the response fields its parser reads). A field path is dotted, and an array is transparent: `workflow_runs.pull_requests.head.ref` reaches into the runs, then their pull requests. Body parameters are not recorded. |
| `rest.snapshot`          | What the script recorded last time for each operation: whether it exists, each listed parameter's location, `required` flag, and type, the status codes, `progAccess`, and each listed field's type. An operation that has no `progAccess` in GitHub's data is recorded with every value false.                                                                                                                             |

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

An unchanged REST section reads "No change. Version `<version>`, newest supported." An unchanged GraphQL section reads "No change to watched types since `<date>`. Newest entry `<date>`." An unreadable section starts with "⚠️ Source unreadable:", then the URL, the error, and the script to fix. A missing or malformed `pub const API_VERSION` line in `mod.rs`, or a watch file that fails its shape check, prints "API watch failed: ..." and exits 1.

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

| Call                                                                          | Cost                                                                                                                                                     |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /user`                                                                   | 1 request                                                                                                                                                |
| `GET /notifications` page                                                     | 1 request; `0` for a `304` from `If-None-Match` (a repeat with `If-Modified-Since` still costs 1). The `is_done=true` listing's `304` cost is unmeasured |
| `GET /user/teams?per_page=100` page                                           | 1 request, at each launch and after a server error until a fetch succeeds                                                                                |
| `GET /repos/{owner}/{repo}/actions/runs?branch=&status=completed&per_page=30` | 1 request per CI thread link lookup, and per open of a CI thread not yet linked                                                                          |
| `GET /repos/{owner}/{repo}/actions/runs/{id}/attempts/{n}/jobs?per_page=100`  | 1 request per open of a CI thread with one matching run                                                                                                  |
| `GET /repos/{owner}/{repo}/pulls?head=<fork owner>:<branch>&state=open`       | 1 request per CI link lookup whose run came from a fork                                                                                                  |
| Release `GET`                                                                 | 1 request                                                                                                                                                |
| Each GraphQL query above, `PullRequestChecks` and `PullRequestHead` included  | 1 point                                                                                                                                                  |
