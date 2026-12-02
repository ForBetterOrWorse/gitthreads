---
date: 2026-12-03
status: accepted
---

# ADR: Token containment guards

## Context

A GitHub token reaches the app in two ways: pasted into the sign-in screen or the Replace token form, or returned by GitHub at device sign-in and refresh. The rule is that it never goes back to the webview, into a log, or into an error. Before this decision, code review and convention were the only things enforcing that rule:

- In Rust, every token was a plain `String` or `&str`, passed through about 50 signatures in `auth/`, `github/`, `sync/`, `conversation/`, and `actions.rs`. `auth::credentials::Credential` derived `Serialize`. A `#[tauri::command]` return value, an event payload, or a ts-rs DTO could carry a token, and the compiler would accept it.
- In the webview, any module could import `invoke` from `@tauri-apps/api/core` or call `signIn`. Nothing stopped the files the token passes through from writing it to `localStorage` or logging it.

The webview receives data only through command return values and event payloads, and both need `serde::Serialize`. Its types come from ts-rs and need `ts_rs::TS`. If a token type implements neither trait, the compiler rejects a token on any of those paths.

## Decision

1. **Tokens are `secrecy::SecretString` in Rust.** This covers the PAT, the OAuth access token, and the refresh token. Each one is a `SecretString` from where it enters the process to `GitHubClient::authorize` in `github/mod.rs`, which sends it as `Authorization: Bearer`. The entry points are the `validate_token` and `sign_in` command arguments, deserialization of the device-flow and refresh responses, and the credential store's decode. `SecretString` implements neither `Serialize` nor `TS`, and its `Debug` is redacted. As a result:
   - A token in a command result, an event, or a binding does not compile.
   - `Credential` cannot derive `Serialize`. The credential store writes JSON through a private `String` mirror inside `auth/credentials.rs`.
2. **The raw value is read in four files.** The test `should_expose_token_values_only_where_they_are_sent_or_stored` in `src-tauri/src/auth/mod.rs` walks `src-tauri/src`. It fails when `expose_secret` appears outside these files:
   - `auth/credentials.rs`: storage encode
   - `auth/token.rs`: trim and shape check
   - `auth/refresh.rs`: refresh request, and the comparison of a rejected token with the stored one
   - `github/mod.rs`: `authorize`

   Tests in other files read a stored token through the `#[cfg(test)]` helpers `Credential::exposed_access_token` and `exposed_refresh_token`.

3. **ESLint stops the webview from leaking a pasted token.** In the webview the token exists only on one path: `TokenPanel` state, the `onSubmit` of `sign-in-screen.tsx` or `replace-token-form.tsx`, `session-store.ts`, then `ipc/commands.ts`, which sends it to Rust. Sending it to Rust is safe. The rules target the ways it could leave the webview otherwise:
   - No non-test file under `src/` uses `fetch`, `XMLHttpRequest`, `WebSocket`, or `EventSource`, either bare or through `window`, `self`, or `globalThis`.
   - The files on the path may not use `console`, `localStorage`, `sessionStorage`, or `indexedDB`. The no-expiry banner's storage helpers live in `store/storage-keys.ts` for this reason.
   - Only the two screens on the path may import `TokenPanel`, so the list of files on the path stays true when a new screen takes a token.

## Alternatives considered

- **A newtype owned by the project instead of `secrecy`.** The guarantee would be the same. `secrecy` already provides the missing traits, a redacted `Debug`, `Deserialize` behind its `serde` feature, and zeroizing on drop, so a project newtype would mean writing and maintaining the same code.
- **Parsing the source with `syn` for the structural test.** A full parse would ignore comments and strings. The grep for the bare identifier also catches the UFCS form and glob imports. A false positive in a comment fails the test loudly, which costs nothing, so the grep stays simpler.
- **A scan of `src/ipc/bindings/` for token-like field names.** Once a token cannot become a `String` outside the four files, this scan would add nothing.
- **Lint limits on how the webview reaches Rust.** Rules restricting `invoke` to `ipc/commands.ts`, and `signIn` and `validateToken` to the token path, were considered. They control how a token gets to Rust, which is not a leak. The `TokenPanel` import rule already keeps any other file from holding a token.
- **A check that nothing implements `secrecy::SerializableSecret`.** The orphan rule stops this crate from implementing that foreign trait for `str`. `secrecy`'s `Serialize` impl also needs a sized secret, so it can never apply to `SecretString`.
- **ESLint rules on test files.** Tests mock IPC and pass fixture tokens. They are left out of the rules.

## Security scope

- The compiler and one test enforce the Rust guarantees. A deliberate `expose_secret` in a new file fails the test, so a reviewer sees the allowlist change in the diff.
- Lint checks static imports and global names. A dynamic `import()` of `TokenPanel` could get past it. The Rust side does not depend on the webview: the webview can only send a token in, and Rust never sends one back.
- The token still sits in JavaScript memory in `TokenPanel` state until the command resolves or the panel unmounts. A compromised webview could read it there. The `TokenPanel` tests cover the password input, `autoComplete="off"`, and clearing the field.
