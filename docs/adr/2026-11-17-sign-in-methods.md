---
date: 2026-11-17
status: accepted
amended-by:
  - 2026-11-30-token-scope-allowlist.md
---

# ADR: Sign-in methods

## Context

GitThreads acts as one user, on github.com, from a desktop app with no server. It:

- reads the user's GitHub notifications (`GET /notifications`)
- marks threads read and done
- reads issue, pull request, and discussion conversations, including private repositories
- reads the user's teams for team mentions
- deletes merged branches

That needs a credential with the classic scopes `notifications`, `read:org`, and `repo`, issued for the user, that a desktop app can obtain and store without a backend.

GitHub's documentation, checked on 2026-11-17:

- The [notifications REST endpoints](https://docs.github.com/en/rest/activity/notifications) state: "These endpoints only support authentication using a personal access token (classic)." They require the `notifications` or `repo` scope.
- [Endpoints available for GitHub App user access tokens](https://docs.github.com/en/rest/authentication/endpoints-available-for-github-app-user-access-tokens) lists no `/notifications` endpoint. Its "activity" section covers events, stars, and watching only.
- The same statement excludes fine-grained personal access tokens.
- An OAuth App's [device flow](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps) issues classic-scoped user tokens and needs no `client_secret`, including for refresh. New OAuth Apps have "Expire user access tokens" on by default: 8-hour access tokens with a refresh token.
- [OAuth App access restrictions](https://docs.github.com/en/organizations/managing-oauth-access-to-your-organizations-data/about-oauth-app-access-restrictions), on by default for new orgs, hide an org's private data from an OAuth App until an org owner approves it. That page covers OAuth Apps only. A classic personal access token falls under the org's separate personal access token policy, which allows classic tokens by default (from the 2026-10-09 plan research).

## Decision

GitThreads supports two sign-in methods, both permanent:

1. **Sign in with GitHub (main).** An account-owned OAuth App named GitThreads, using the device flow, with expiring tokens and refresh. The app ships the `client_id` as `OAUTH_CLIENT_ID` in `src-tauri/src/config.rs`. No client secret exists or ships.
2. **Classic personal access token (fallback).** The user creates a classic token with `notifications`, `read:org`, and `repo` and pastes it once.

Both store one Keychain item (`Credential` with `method: "pat" | "oauth"`). Both require the same three scopes, so every feature works the same way with either.

## Alternatives considered

| Option                             | Outcome  | Reason                                                                                                                                                    |
| ---------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GitHub App (user access tokens)    | Rejected | Cannot call `/notifications`. Notifications are the product.                                                                                              |
| Fine-grained personal access token | Rejected | Cannot call `/notifications`.                                                                                                                             |
| OAuth App web (redirect) flow      | Rejected | Exchanging the code needs a `client_secret`, which a desktop app cannot keep. The first version of the app failed here.                                   |
| Classic token only                 | Replaced | Shipped first (v1 is personal use). Asking every user to create a token and pick scopes is too much friction for a public release.                        |
| OAuth App only                     | Rejected | A user in an org that has not approved GitThreads would lose that org's private notifications with no workaround. The token covers them with no approval. |

## Consequences

- The device flow puts only the `user_code` in the webview. The `device_code`, access token, and refresh token stay in Rust and the Keychain.
- Expiring OAuth tokens need refresh logic. A refresh rotates both tokens, so refresh runs single-flight.
- When GitHub refuses org data because of access restrictions, the app names the org and offers two fixes: ask an org owner to approve GitThreads, or switch to a token.
- The token-expiry banners apply to the `pat` method only. OAuth tokens refresh silently.
- Both methods use the `repo` scope, which grants full control of private repositories. The decision accepts this because the token is the user's own, lives only in the Keychain, and agent access (`--mcp`) never opens the Keychain.
- The OAuth App's homepage and callback URLs are editable at any time without changing the `client_id`. The callback URL is unused by the device flow.

## Evidence

- **OAuth App tokens read notifications (confirmed live on 2026-11-17).** The notifications docs name only classic personal access tokens, so this was checked before building the device flow. A device-flow token from the registered app returned `200` from `GET /notifications?all=true` and from `GET /user/teams`. The token response granted `notifications,read:org,repo` (comma-separated, unlike the space-separated request), included a refresh token, and set `expires_in` to `28800` (8 hours). If GitHub ever stops accepting OAuth App tokens on these endpoints, the classic token remains the working method and this ADR is superseded.
- **The consent screen shows per-org access.** Orgs with restrictions on appear with "Request" or "Grant" (for an owner), and an org whose owner denied the app shows "Disallowed by org owner". An org in that last state serves as the restricted org for the live check.
- **Open (live check in `docs/live-checks.md`, "Restricted org"):** whether `GET /notifications` lists private-repository threads from a restricted org at all, or omits them, and GitHub's exact API error text when the app reads one.

## Decision log

The decisions this ADR holds, by date. A change to any of them goes in a new ADR.

- 2026-10-09: classic token.
- 2026-11-17: OAuth App device flow added as the main method.
