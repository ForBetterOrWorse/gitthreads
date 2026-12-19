---
date: 2026-12-19
status: accepted
amends:
  - 2026-11-30-token-scope-allowlist.md
---

# ADR: Optional GitHub permissions

## Context

The token scope allowlist keeps GitThreads from gaining powers it does not need. It requires `notifications`, `read:org`, and `repo` for sign-in and originally accepts no other scope. That model is appropriate for access every core feature uses, but it does not cover features that a user may decline.

Project conversation events need `read:project`. Reading those events is optional: users who do not want project changes in their timelines should not need to grant or keep that permission, while users who want them can opt in.

Optional permission handling also must work across both sign-in methods. A browser OAuth grant can gain a scope during a later device flow, and GitHub keeps the union of scopes the OAuth app has been granted. A classic token can lose or gain scopes when it is edited on GitHub. The app must keep the user's setting and the actual grant separate: the setting decides whether the app asks for and uses a permission, while a grant check decides whether the setting can stay on.

## Decision

1. **Optional features own their GitHub permissions.** Each feature records the scope it needs and stays disabled unless the user turns on that feature and GitThreads holds the required scope.
2. **The scope allowlist distinguishes required and optional scopes.** `notifications`, `read:org`, and `repo` remain required base scopes. `read:project` is an optional scope: the allowlist accepts it when GitHub grants or restores it, but it does not require it and it does not give a feature permission to use it.
3. **The feature switch is the opt-in gate.** The app sends project event fields and restores project event rows only when the read-project-changes setting is on and the current grant holds `read:project`. Turning the setting off stops those fields and rows from being requested. The setting stays off without that scope.
4. **The app detects lost optional permissions.** When a sign-in, a token scope reread, or a conversation query that GitHub refuses for a missing scope shows that the app no longer holds `read:project`, the app turns the setting off. It records that it turned the setting off itself so it can explain the loss in Settings. This also covers permission lost after a token edit or OAuth app revocation.
5. **Optional permissions never turn an optional feature into a conversation failure.** If `read:project` is missing, the conversation loads without project events. It gets no scope error and no automatic retry for the omitted optional fields.
6. **The app keeps the optional scope out of its base sign-in request.** Browser sign-in requests `read:project` only when enabling the feature starts another device flow. The grant check allows `read:project` at all times after it has been granted, and it still rejects unrelated scopes.
7. **Optional settings are user-owned account data.** Rust stores the setting and any lost-permission state in the account database, includes them in backup export and import, and exposes typed read and set commands to the webview.
8. **Cached conversations match the permissions used to fetch them.** A conversation fetched with project events and one fetched without them have different payloads, and each records which it is. A change that alters which query the app sends drops the stored issue and pull request conversations, so they are fetched again.
9. **Agent mode stays read-only.** MCP serves the cached conversation text and never enables optional permissions or changes the setting. Project rows are available to agents only when the setting is on and their cached payload includes them.

## Alternatives considered

| Option                                                           | Outcome  | Reason                                                                                                                              |
| ---------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Request every optional scope at sign-in                          | Rejected | It asks every user for access they may not use and widens the stored credential.                                                    |
| Drop project events without a setting                            | Rejected | Users cannot discover or opt into data that GitThreads silently leaves out.                                                         |
| Keep the setting on after a scope is lost                        | Rejected | The conversation query would keep requesting fields GitHub refuses, and the setting would claim a permission the app no longer has. |
| Show project event fields from a token that lacks `read:project` | Rejected | GitHub requires the scope for every field on project event types, even if the thread has no project events.                         |
| Store optional permissions only in the webview                   | Rejected | Rust builds GitHub queries and MCP reads cached conversations, so webview state would not be authoritative.                         |

## Consequences

- The scope allowlist must distinguish required and optional scopes in both token validation and the OAuth device-flow grant check.
- The Settings Permissions section, browser sign-in flow, token scope reread, Rust database migration, backup format, and conversation cache format all participate in one opt-in state.
- Turning the feature off does not revoke its OAuth grant or remove it from an existing token. The user removes that scope on GitHub.
- Turning the feature on for browser sign-in requires a device flow and on for token sign-in requires rereading `x-oauth-scopes` from GitHub.
- A browser grant may retain `read:project` while the setting is off. The app accepts that scope and does not use it.
- MCP adds no write capability and receives project events only through a payload fetched by Rust under the opt-in rule.

## Revisit when

- GitThreads adds another optional GitHub feature that needs extra permission. Add that scope to the optional allowlist and pair the feature with a Settings switch and its own permission-loss behavior.
- GitHub changes scope handling for project events or adds a scope narrower than `read:project`. Update the allowlist and the feature's grant check.
- GitHub exposes project event fields to a base scope. Remove the optional scope requirement for that feature and its opt-in grant step.
