---
date: 2026-11-30
status: accepted
amends:
  - 2026-11-17-sign-in-methods.md
amended-by:
  - 2026-12-19-optional-permissions.md
---

# ADR: Token scope allowlist

## Context

`2026-11-17-sign-in-methods.md` requires the classic scopes `notifications`, `read:org`, and `repo` for both sign-in methods. Sign-in checked only that those three were covered. A granted scope that implies a required one counted (`write:org` or `admin:org` for `read:org`), and any other scope on the token was ignored.

A classic personal access token can do everything its scopes allow, and the app stores it for as long as the user stays signed in. A user who pastes a token they already use elsewhere, or who checks more boxes than the app asks for, hands the app powers it never uses: `admin:org`, `delete_repo`, `workflow`, `user`, and others. If the stored token ever leaked, those powers would leak with it.

GitHub's documentation, checked on 2026-11-30:

- [Scopes for OAuth apps](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps): `X-OAuth-Scopes` "lists the scopes your token has authorized", saved as a normalized list that drops scopes implied by another listed scope. The same page says "users can edit token scopes after the OAuth flow is completed."
- [Authorizing OAuth apps](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps), `scope` parameter: "For users who have authorized scopes for the application, the user won't be shown the OAuth authorization page with the list of scopes. Instead, this step of the flow will automatically complete with the set of scopes the user has authorized for the application." [Reviewing your authorized OAuth apps](https://docs.github.com/en/apps/oauth-apps/using-oauth-apps/reviewing-your-authorized-oauth-apps) offers only Revoke, under Settings > Applications > Authorized OAuth Apps.
- The [notifications REST endpoints](https://docs.github.com/en/rest/activity/notifications) accept the `notifications` or `repo` scope.

## Decision

1. Sign-in accepts a token only when every granted scope is one of `notifications`, `read:org`, and `repo`. Any other scope, including a parent of an allowed one (`write:org`, `admin:org`), refuses the sign-in with `SignInError::ExtraScopes { extra }`, which lists the extra scopes.
2. Sign-in reports extra scopes before missing ones. GitHub's token page checks a parent's children along with it, and the header then lists only the parent. A token with `admin:org` would otherwise be told it lacks `read:org`, which it already has.
3. `repo` without `notifications` is still accepted. It is narrower, and `repo` reads notifications.
4. The device flow applies the same rule to the granted `scope` and refuses a different grant as `scopeMismatch`. A user who authorized the app before gets the scopes of that earlier authorization, and the `client_id` is public, so another tool can widen them. The message tells the user to revoke GitThreads on GitHub, which clears those scopes, and sign in again.
5. The check runs at sign-in and at Replace token. The app does not check a session restored at launch again.

## Alternatives considered

| Option                               | Outcome  | Reason                                                                                                                                                 |
| ------------------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Accept any superset (the prior rule) | Replaced | Leaves powers the app never uses on a long-lived stored credential.                                                                                    |
| Accept with a warning                | Rejected | The token is stored either way, so the risk stays. A warning the user can dismiss protects no one.                                                     |
| Check `x-oauth-scopes` on every poll | Deferred | Would catch scopes added on GitHub after sign-in. Needs a new signed-in state and UI for a token that was fine and is now refused. See "Revisit when". |

## Consequences

- Limitation: the app can't stop a user from adding scopes to the token on GitHub after sign-in. GitHub lets users edit a token's scopes after it is issued, and the app checks scopes only at sign-in, so the added scopes go unnoticed.
- `repo` itself still grants full control of private repositories. The allowlist removes only what lies beyond the three scopes the app needs.

## Revisit when

- GitHub offers a scope narrower than `repo` that reads private conversations and deletes branches. Swap it into the allowlist.
- Users report adding scopes to a stored token, which would make the poll-time check worth building.

## Sources

- [Scopes for OAuth apps](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps), read 2026-11-30.
- [Authorizing OAuth apps](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps), read 2026-11-30.
- [Reviewing your authorized OAuth apps](https://docs.github.com/en/apps/oauth-apps/using-oauth-apps/reviewing-your-authorized-oauth-apps), read 2026-11-30.
