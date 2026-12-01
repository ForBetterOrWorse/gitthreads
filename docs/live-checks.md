# Live checks

Checks that need the real GitHub API. The maintainer runs them in a release app (`pnpm build`) with a real token, except where a check names a debug app (`pnpm build:debug`). An agent session never receives a token, and anything captured from a request (a status code, an error message) is pasted without the token.

Mock mode and the automated tests cover the rest of the app. Beyond these checks, use the app daily with a real account and report anything that looks wrong.

## Extra token scopes

Sign-in refuses a classic token with any scope beyond `notifications`, `read:org`, and `repo` (`docs/adr/2026-11-30-token-scope-allowlist.md`). The mock server's `ghp_extra_scopes_<account>` follows GitHub's documented `x-oauth-scopes` format. These checks confirm the real header.

- [ ] A classic token with the three scopes plus `admin:org` is refused with "The token has scopes GitThreads doesn't use: admin:org." and is not saved.
- [ ] After `admin:org` is unchecked and `read:org` checked again on GitHub, the same token signs in. GitHub keeps the token value when its scopes change.
- [ ] A token with only `repo` and `read:org` signs in, and the inbox loads.

## Restricted org

`RESTRICTION_MARKER` and the org extraction in `src-tauri/src/conversation/fetch.rs` follow GitHub's documented wording and are provisional until this check runs (`docs/architecture.md`, "Conversations", Restricted orgs).

Use an organization where GitThreads is disallowed ("Disallowed by org owner" on GitHub's consent screen). Signed in with GitHub, record:

- [ ] Whether `GET /notifications` lists a private-repository thread from that org, or leaves it out. A thread GitHub leaves out never reaches the app, and no message covers it.
- [ ] GitHub's exact message when the app reads such a thread, for both the REST `403` body and the GraphQL `FORBIDDEN` error. Capture them in a terminal outside the agent session.
- [ ] Whether the conversation pane shows "<org> hasn't approved GitThreads. Ask an owner of the organization to approve it." with the right org name and a "Use a token" button. If it shows the general error or no org, update the marker and extraction from the recorded text and remove "(provisional)" from `docs/architecture.md`.
- [ ] That "Use a token" opens the Replace token settings section, and that the same thread opens in full after signing in with a classic token and returning to the inbox.

Record the findings in the sign-in methods ADR (`docs/adr/2026-11-17-sign-in-methods.md`), Evidence.

## Activity check cost

GitHub's point formula predicts at most 3 points for an `ActivityBatch` request of 10 threads and 1 point for a `StateBatch` request of 100 threads (`docs/architecture.md`, "Activity checks", Cost). The app does not log `rateLimit.cost`, so measure it in GitHub's GraphQL Explorer (<https://docs.github.com/en/graphql/overview/explorer>), signed in with the account you use in the app.

For `ActivityBatch`, write a query that selects `rateLimit { cost remaining }` and one alias per thread, `t0: repository(owner: "…", name: "…") { issueOrPullRequest(number: …) { ...IssueActivityFields } }` or `{ discussion(number: …) { ...DiscussionActivityFields } }`, then paste the fragments from `src-tauri/src/github/queries/IssueActivityFields.graphql` and `DiscussionActivityFields.graphql` below it. Record `rateLimit.cost` for:

- [ ] One alias for a plain issue with a few comments.
- [ ] Ten aliases for busy pull requests, each with at least 25 timeline items and several reviews that have inline comments.
- [ ] Ten aliases mixing issues, pull requests, and discussions with threaded replies.

For `StateBatch`, build the same query shape with `{ issueOrPullRequest(number: …) { ...IssueStateFields } }` or `{ discussion(number: …) { ...DiscussionStateFields } }` and paste the fragments from `src-tauri/src/github/queries/IssueStateFields.graphql` and `DiscussionStateFields.graphql`. Record:

- [ ] Two aliases, one issue and one pull request. Both return a non-null `viewerDidAuthor` and `state`, which confirms the `issueOrPullRequest` union shape (`... on Issue` and `... on PullRequest`). The issue returns `stateReason` when closed, and the pull request returns `isDraft`.
- [ ] 100 aliases mixing issues, pull requests, and discussions. Record `rateLimit.cost`.

Record each value in the Cost bullet of `docs/architecture.md`, "Activity checks", with the date it was measured. A full batch above 3 points, or a state batch of 100 above 1 point, changes the drain's point math (`QUERY_CHUNK`, `STATE_CHUNK`, and `RUN_POINT_CEILING` in `src-tauri/src/sync/activity_check.rs`).

### Drain on a first sign-in

The drain checks the whole queue in one run, so confirm it stays under `RUN_POINT_CEILING` (500 points) on a real inbox. Only a debug build prints the request log, so use a `pnpm build:debug` app and start its executable from a terminal (the one inside the `.app` bundle's `Contents/MacOS` folder), because opening the bundle hides its output.

- [ ] Signed in with the account that has the largest inbox, choose **Erase account data** in the Danger zone of Settings, Data, which deletes that account's stored data so every thread is unchecked, then sign in again with the same account.
- [ ] In the terminal, every tick starts with a `gitthreads: poll` line, and each GraphQL request prints a `gitthreads: request POST … (ActivityBatch)` or `(StateBatch)` line with `remaining=` (the GraphQL budget, `resource=graphql`). For each tick, subtract the last `remaining` of its check requests from the first. The drop is at most 500 plus about one request's cost, and `remaining` stays at or above 200 (`MIN_BUDGET`).
- [ ] The queue empties: after the last tick, every pull request and issue row shows a state icon, and Need attention lists the items you expect.
- [ ] The app polls on the poll interval while the drain runs: consecutive `gitthreads: poll` lines are about 60 seconds apart.

## Comment URLs

The `url` rows for `IssueComment`, `PullRequestReview`, and `PullRequestReviewComment` in `docs/api-notes.md` ("Comment URLs in activity checks") are unconfirmed. In GitHub's GraphQL Explorer, run one `ActivityBatch`-shaped alias for a pull request with an issue comment and a review that has inline comments, using the fragments from `src-tauri/src/github/queries/IssueActivityFields.graphql`.

- [ ] An `IssueComment` node returns a `url` ending in `#issuecomment-<digits>`.
- [ ] A `PullRequestReview` node returns a `url` ending in `#pullrequestreview-<digits>`.
- [ ] A review comment node returns a `url` ending in `#discussion_r<digits>`.
- [ ] In the app, an unread pull request with new comments opens on GitHub at the first new comment.

Record the result in `docs/api-notes.md` and drop "unconfirmed" from it, or fix the fragment shapes in `links::event_fragment` (`src-tauri/src/links.rs`) when GitHub returns another shape.

## Erase leaves other accounts alone

Erase account data deletes the signed-in account's saved sign-in, account folder, and webview data store, and nothing of any other account. The mock app covers the folders, but only a release app uses the Keychain and its own WebKit folder. This check needs two real GitHub accounts, called A and B below, with their GitHub user ids (`https://api.github.com/users/<login>` shows `id`).

Where each part lives:

- **Account folder:** `~/Library/Application Support/com.forbetterorworse.gitthreads/accounts/<id>/`, and the file `active-account` beside `accounts/` names the signed-in account.
- **Saved sign-in:** a Keychain Access item named `com.forbetterorworse.gitthreads` whose Account is `github-token-<id>`.
- **Webview data stores:** one folder per account, plus one for the sign-in screen, in `~/Library/WebKit/com.forbetterorworse.gitthreads/WebsiteDataStore/<uuid>/`. The uuid is a hash of the account id, so tell the folders apart by which one appears or disappears. That this is the release app's path is inferred from the unbundled dev app (`docs/platform-notes.md`, "Webview data stores"). If the stores are elsewhere, record the path there.

Sign-out deletes an account's saved sign-in, and only one account is signed in at a time, so B has no Keychain item while A is signed in. The check adds a placeholder item for B to show that erasing A leaves it alone. The placeholder is not a token and never reaches GitHub.

Steps:

- [ ] Sign in as A, open a few conversations with images, set the theme to Dark, and sign out. Sign in as B, bookmark a thread, set the theme to Light, and sign out. `accounts/` holds a folder for each. Write down the folder names in `WebsiteDataStore/`: one each for A, B, and the sign-in screen, plus any left from earlier use of the release app.
- [ ] Add the placeholder item for B: `security add-generic-password -s com.forbetterorworse.gitthreads -a github-token-<B id> -w placeholder`.
- [ ] Sign in as A and choose **Erase account data** in the Danger zone of Settings, Data. The dialog is titled with A's login. Confirming opens the sign-in screen without a relaunch.
- [ ] With the app still open: `accounts/<A id>/` and `active-account` are gone, Keychain Access has no `github-token-<A id>` item, and exactly one `WebsiteDataStore/` folder is gone. If A's folder is still there and holds `erase-pending`, WebKit refused to remove the store while the app ran: quit and reopen the app, check that the folder and the store are gone after the launch, and report the failed removal.
- [ ] B is untouched: `accounts/<B id>/` is still there, the `github-token-<B id>` placeholder is still in Keychain Access, and every other `WebsiteDataStore/` folder remains. Sign in as B (the sign-in replaces the placeholder): the bookmark is there, and the theme is Light.
- [ ] Sign out, then sign in as A again. The inbox syncs from empty, and the theme is back to its default rather than Dark.
