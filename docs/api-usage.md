# API usage

How much of the user's hourly GitHub allowance GitThreads uses, what uses it, and how much a new feature would add. This doc is for developers.

- When each request runs and how it backs off: `docs/fetch-strategy.md`.
- What one send costs and how that price is known: [Rate-limit cost summary](api-notes.md#rate-limit-cost-summary).

Two things hold down the totals. Scheduled requests stop while the screen is locked. The check status request asks only about pull requests that have a check status.

## A typical hour

In an hour of ordinary use, GitThreads makes 247 requests that count toward GitHub's limits: 92 to the REST API and 155 to the GraphQL API.

| API       | Counted requests | Limit per hour  | Share of that limit |
| --------- | ---------------- | --------------- | ------------------- |
| REST      | 92               | 5,000 requests  | 1.8%                |
| GraphQL   | 155              | 5,000 points    | 3.1%                |
| **Total** | **247**          | No shared limit |                     |

GitHub limits the two APIs separately, so using one leaves the other's allowance untouched, and the shares don't add up to a combined one. GraphQL is limited by points, and each GraphQL request in this example costs 1 point. The app also sends about 90 listing requests that GitHub doesn't count, because nothing changed.

This is an estimate for one example user. GitThreads collects no usage data, so the activity in the example is assumed, not a measured median. Most prices are worked out from GitHub's rules, not measured ([Rate-limit cost summary](api-notes.md#rate-limit-cost-summary)).

The example user keeps the window visible for the whole hour. The inbox lists 500 threads, 300 of them Done. Every pull request whose conversation loads is assumed to have inline review comments, so the total leans high.

| What happens in the hour                                                                         | REST requests | GraphQL points |
| ------------------------------------------------------------------------------------------------ | ------------- | -------------- |
| The app polls 60 times. The main listing changed in 20 polls and the done listing in 10          | 30            | 0              |
| The hourly full walk reads 10 main pages and 6 done pages, then rechecks the first page          | 17            | 0              |
| Every poll asks for the check status of 30 pull requests                                         | 0             | 60             |
| The branch check runs 4 times for 5 merged pull requests                                         | 0             | 4              |
| The workflow wait check runs 12 times                                                            | 0             | 12             |
| 30 threads get activity the user hasn't read, spread over 15 polls. Each poll sends 1 full check | 0             | 15             |
| 5 other threads update, each in its own poll. Each gets a state check                            | 0             | 5              |
| 4 CI threads arrive, each in its own poll and on its own pull request's branch                   | 4             | 4              |
| The user opens 12 pull requests: 12 conversations with their review threads, and 12 PR checks    | 0             | 36             |
| The user opens 8 issues and discussions                                                          | 0             | 8              |
| The user opens 1 release and 1 CI thread that shows its pull request                             | 1             | 3              |
| An open pull request updates twice: 2 conversations with their review threads, and 2 PR checks   | 0             | 6              |
| An expired image reloads 1 pull request conversation with its review threads                     | 0             | 2              |
| 40 threads are marked read or Done, including those marked read on open                          | 40            | 0              |
| **Total**                                                                                        | **92**        | **155**        |

- **The largest cost is check status.** With the window hidden for the whole hour, GraphQL use drops by 60 points.
- **Listing pages that did not change count as 0.** That is measured for the main listing. For the done listing it is GitHub's documented rule. If GitHub did charge for those, the hour would use about 50 more REST requests.
- **A CI thread's 1 point is its branch question.** A pull request with commits newer than the run's needs a second question. If all 4 did, the hour would use 4 more points.
- **Each conversation in the example fits on one page,** and so do its review threads.
- **Review replies cost 16 points,** 1 for each pull request conversation loaded. A pull request without inline review comments costs none.

### What a launch adds

A launch sends `GET /user` (1 request) and reads the user's teams (1 request per 100 teams). It also runs a full walk. If the app was already open in that hour, this walk is on top of the hourly one. It then checks every thread that changed while the app was closed, at the full check and state check prices in "What makes usage grow".

## Usage by feature

"Background" requests run on the app's own schedule, with the window hidden too unless the row says otherwise. None of them starts while the screen is locked. "User" requests follow from something the user does.

### Inbox sync

| Request                                                                                             | What it is for                                                                                                                 | Uses                                                                                  | Runs                                                                                                                                                                                                                       |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Main listing, `GET /notifications`                                                                  | New and changed threads. Older pages only while every item is new                                                              | 1 request per changed page                                                            | Background, every poll                                                                                                                                                                                                     |
| Done listing, the same with `is_done`                                                               | Threads marked Done on GitHub                                                                                                  | 1 request per changed page                                                            | Background, every poll                                                                                                                                                                                                     |
| Full walk of both listings                                                                          | Threads read, marked Done, or removed beyond page 1                                                                            | 1 request per page, plus 1                                                            | Background, at launch and then hourly. Refresh runs it when one is due                                                                                                                                                     |
| `GET /user`                                                                                         | The token's expiry date                                                                                                        | 1 request                                                                             | Background, at launch, except right after sign-in                                                                                                                                                                          |
| `GET /user/teams`                                                                                   | Which team mentions and review requests are the user's                                                                         | 1 request per 100 teams                                                               | Background, at launch. Again on later polls after a server error                                                                                                                                                           |
| `ActivityBatch` (full check)                                                                        | What happened in a thread updated since the user read it, with replies sent on their own to inline review comments             | 1 to 5 points per 10 threads                                                          | Background, after the poll that saw the update                                                                                                                                                                             |
| `ActivityPages`                                                                                     | Older timeline items, when the first ones don't reach the last read                                                            | 1 to 5 points per 10 threads                                                          | Background, with the full check                                                                                                                                                                                            |
| `StateBatch` (state check)                                                                          | State, draft flag, author, and labels of any other updated thread                                                              | 1 or 2 points per 100 threads                                                         | Background, after the poll that saw the update                                                                                                                                                                             |
| `FindDiscussion`                                                                                    | The number of a discussion, which its notification doesn't carry                                                               | 1 point per search, until the number is found                                         | Background, before its first check. User, when opened without a number                                                                                                                                                     |
| `BranchBatch`                                                                                       | Whether the branch of each of the user's merged pull requests still exists, for Delete merged branches and Auto-done           | 1 point per 100 pull requests                                                         | Background, every 15 minutes while there is something to ask, and at once after a merge. A branch that still exists is asked about again only while an Auto-done rule that is On can match the user's merged pull requests |
| `CheckStatusBatch`                                                                                  | The check mark and draft icon on rows, merges and closes that no notification reports, and which failed runs have since passed | 1 point per 100 pull requests                                                         | Background, every poll while the window is visible                                                                                                                                                                         |
| `WorkflowWaits`                                                                                     | Which of the user's open pull requests wait for workflow approval                                                              | 1 point per run                                                                       | Background, every 5 minutes while Your PRs is On in the sidebar, with the window hidden too                                                                                                                                |
| `BranchPullRequestsBatch`                                                                           | Which pull requests use a new CI thread's branch                                                                               | 1 point per 100 branches                                                              | Background, after a poll                                                                                                                                                                                                   |
| `GET .../actions/runs`                                                                              | The run and commit of a new CI thread                                                                                          | 1 request per branch that a pull request uses                                         | Background, after the branch question                                                                                                                                                                                      |
| `CommitPullRequests`                                                                                | Which pull request a run's commit belongs to, when its branch doesn't settle it                                                | 1 point per commit                                                                    | Background, after the runs request                                                                                                                                                                                         |
| `GET .../security-advisories`                                                                       | The ID and page of a security advisory                                                                                         | 1 request per repository, until the advisory is found                                 | Background, after a poll that brings an update of an advisory notification                                                                                                                                                 |
| `GET .../actions/runs`, then `.../jobs`, `.../pending_deployments`, and `.../approvals` of its runs | The environment and workflow run of a deployment review request                                                                | 1 request, plus 1 to 3 per run of the requester that was under way, for up to 10 runs | Background, after a poll that brings an update of a deployment review request                                                                                                                                              |

### Opening a thread

A saved conversation that is current for the row's last update costs no conversation request, on a pull request's CI notifications too. There are two exceptions. A PR checks answer can show that the pull request changed without a notification, and then its conversation loads again. An uploaded image's link can expire ("Image reload").

| Request                     | What it is for                                                 | Uses                           | Runs                                                                                                                                                                                               |
| --------------------------- | -------------------------------------------------------------- | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PullRequestConversation`   | A pull request's posts and events                              | 1 point per page of 30         | User, on open, unless the saved copy is current and less than a minute old. Again while it is open, on an update or a Read project changes switch, or when PR checks finds the saved copy outdated |
| `PullRequestReviewThreads`  | Replies to inline review comments that the timeline leaves out | 1 point per page of 30 threads | User, right after `PullRequestConversation`, only when it returned an inline review comment                                                                                                        |
| `IssueConversation`         | An issue's posts and events                                    | 1 point per page of 100        | The same                                                                                                                                                                                           |
| `DiscussionConversation`    | A discussion's comments and replies                            | 1 point per page of 30         | The same                                                                                                                                                                                           |
| `CommitConversation`        | A commit and its comments                                      | 1 point                        | The same                                                                                                                                                                                           |
| `GET .../releases/{id}`     | Release notes                                                  | 1 request                      | The same                                                                                                                                                                                           |
| `GET .../actions/runs`      | The run of a CI thread                                         | 1 request                      | User, on open, only when the sync stored no match, as for a branch with no pull request                                                                                                            |
| `GET .../attempts/{n}/jobs` | The job list of a CI thread that shows its run                 | 1 request                      | User, on open, when exactly one run matches                                                                                                                                                        |
| `PullRequestChecks`         | The PR checks section and the stack box. Never saved           | 1 point                        | User, on each open of a pull request as a whole thread, and on each update while it is open. Sent a second time without the stack when the sign-in lacks a scope for it                            |
| `PullRequestDetails`        | The details drawer of a pull request. Never saved              | 1 point                        | User, when the drawer opens, and again when the open thread changes or updates while it is open. Sent a second time without the project fields when the sign-in lost the scope for them            |
| `IssueDetails`              | The details drawer of an issue. Never saved                    | 1 point                        | The same                                                                                                                                                                                           |
| `CommentRevisions`          | The versions of an edited comment. Never saved                 | 1 point                        | User, on each click on an edited mark                                                                                                                                                              |

**Image reload.** GitHub signs the links to uploaded images for a few minutes. When one fails to load and the saved copy is older than that (`UPLOAD_LINK_LIFETIME_SECS`), the app fetches the whole conversation again: every page for an issue, pull request, or discussion, with a pull request's review threads, or the one request for a release or commit. It does not fetch PR checks again. A younger copy sends nothing. Nothing is asked while the pane is holding back new updates.

### Actions and account

| Request                                       | What it is for                        | Uses                                                                 | Runs                                                                                             |
| --------------------------------------------- | ------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `PATCH`, `DELETE /notifications/threads/{id}` | Mark read, mark Done                  | 1 request per notification, so a pull request's row can cost several | User, or an Auto-done rule                                                                       |
| `PUT .../subscription`                        | Subscribe or unsubscribe              | 1 request                                                            | The same                                                                                         |
| `PullRequestHead`                             | Whether a branch may still be deleted | 1 point per branch                                                   | User, Delete branch and Delete merged branches                                                   |
| `DeleteRef`                                   | Deletes the branch                    | Unknown number of points                                             | User, after `PullRequestHead` allows it                                                          |
| `GET /users/{login}[bot]`                     | Whether a typed bot name exists       | 1 request                                                            | User, when typing pauses. Known names are skipped                                                |
| `GET /user`                                   | The account and the token's scopes    | 1 request. Replacing a token sends 2                                 | User, at sign-in, on a token change, and on turning on Read project changes with a classic token |
| OAuth device code and token poll              | Signing in with GitHub                | Nothing from the user's allowance                                    | User, during sign-in                                                                             |
| OAuth token refresh                           | Keeping that sign-in valid            | Nothing from the user's allowance                                    | Automatic, near expiry or after a `401`                                                          |

The news, GitHub status, and app update checks go to public sites, not the GitHub API, and use no allowance.

## What makes usage grow

Per hour, with the constant that sets each number:

- **Full walk, REST:** main pages + done pages + 1. Each listing has 1 page per started 50 threads (`per_page` in `FIRST_PAGE` and `DONE_FIRST_PAGE`), up to `MAX_PAGES`. The main listing includes Done threads, so a Done thread counts in both. The walk runs once an hour (`WALK_INTERVAL_SECS`).
- **Polls, REST:** 1 per changed listing page. Polls run at GitHub's poll interval, at most one per `MIN_POLL_INTERVAL_SECS`, so 60 scheduled polls an hour. Each Refresh adds one, with its check status request.
- **Check status, GraphQL:** polls × 1 point per started 100 pull requests (`STATE_CHUNK`). Anything from 1 to 100 costs 60 points an hour, and 101 to 200 costs 120. A hidden window costs none.
- **Branch check, GraphQL:** 4 runs (`CHECK_INTERVAL`) × 1 point per started 100 merged pull requests (`STATE_CHUNK`), plus a run at once when check status or a CI lookup learns that one of the user's was merged. A branch known to exist is asked about again only while an Auto-done rule that is On can match the user's merged pull requests. A run with nothing to ask sends nothing.
- **Workflow wait check, GraphQL:** 12 runs an hour (`CHECK_INTERVAL`) × 1 point, whatever the size of the inbox. Each Refresh adds one. None while Your PRs is Off in the sidebar.
- **Full checks, GraphQL:** per request of up to `QUERY_CHUNK` (10) threads, 1 point for up to 3 pull requests, 2 for up to 5, 3 for up to 7, 4 for 8 or 9, and 4 or 5 for 10. Updates that arrive in different polls cannot share a request, so each poll with any costs at least 1 point.
- **Earlier pages, GraphQL:** up to `MAX_EARLIER_PAGES` more requests per batch, of `EARLIER_PAGE_ITEMS` items per thread, for busy or never-read threads.
- **Full checks for Auto-done, GraphQL:** an open read thread that a rule may cover gets a full check after its state check, at the full check price, and earlier pages when it is busy. With no rule On there are none.
- **Done for Auto-done, REST:** 1 request per notification of each row a rule marks Done, and again after each real update while the rule still matches. The example hour has no rules.
- **State checks, GraphQL:** per request of up to `STATE_CHUNK` threads, 1 point for up to 74 threads, and up to 2 for more. Full and state checks are separate requests, so a poll with both costs at least 2 points.
- **CI threads, REST:** 1 per branch with new CI thread updates that a pull request uses. A branch with none costs no request. Threads on one branch share a request only when the same poll looks them up.
- **CI threads, GraphQL:** 1 point per request asking about the branches of up to `STATE_CHUNK` new CI threads, so at least 1 point for each poll that has any. Plus 1 point per commit whose pull request the branch answer and the stored threads don't settle.
- **Security advisories, REST:** 1 per repository with a new advisory notification. One whose advisory was not found costs another request on each update. The example hour has none.
- **Deployment review requests, REST:** 2 to 4 for a typical one, and up to 31 when the requester had many runs under way at once (`MAX_CANDIDATES`). One sync looks up at most 10 requests (`DEPLOYMENT_BATCH`). The example hour has none.
- **Opening, GraphQL:** conversation pages, plus 1 for PR checks on a pull request. A pull request that changed without a notification loads its conversation again on open. While the details drawer is open, each thread shown and each update of it adds 1 point; with the drawer closed, none. A pull request with inline review comments adds 1 point per started 30 review threads each time its conversation loads. Page sizes are in `src-tauri/src/github/queries/`.

The largest GraphQL bursts are the first sync after sign-in, and the first launch after `CHECK_VERSION` changes. Each checks every listed issue, pull request, and discussion that is not Done. The first sync after sign-in also looks up every CI notification that is not Done. A sync's activity checks stop after `RUN_POINT_CEILING` points, or when fewer than `MIN_BUDGET` points are left, and the rest wait.

## Questions to answer before adding a request

1. Does the app already have the answer, in the database or in a response it already reads?
2. Does another request return it, or can one more field on an existing query add it? Check what the field does to the query's [connection count](api-notes.md#connection-counts).
3. Can the new request replace an existing one, or carry data that another request fetches on its own? The app shouldn't fetch the same data twice.
4. What does the user lose without it?
5. Does its cost grow with the inbox? Work out what it adds to the typical hour, and to an inbox with thousands of threads.
6. Can it wait until the user opens something?

A new scheduled request also needs a row in the [Schedule](fetch-strategy.md#schedule), and a new REST call needs an entry in `.github/api-watch.json`.

## GitHub's limits

Each user has 5,000 REST requests an hour and, separately, 5,000 GraphQL points an hour ([REST limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api), [GraphQL limits](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api)) (checked 2026-12-23). A `304` to an authorized conditional request is free ([best practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api)) (checked 2026-12-23).
