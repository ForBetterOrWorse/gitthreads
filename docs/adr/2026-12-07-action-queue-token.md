---
date: 2026-12-07
status: accepted
related: [2026-12-03-token-containment-guards.md]
---

# ADR: Action queue token lifetime

## Context

`2026-12-03-token-containment-guards.md` covers where a token may go. It does not cover how long the action queue worker keeps one.

A bulk action, such as marking many threads done, queues one request per thread. The worker sends them one after another.

## Decision

The worker reads one token for a run of queued actions and uses it for every request in the run. It drops the token when the queue goes idle, pauses, or waits on a rate limit. A wait between two actions inside a run keeps it. A `401` refreshes the token once, never once per action.

A sign-in or sign-out stops the worker. A sign-in starts a new worker with no token.

The token is a zeroizing `SecretString`. It never leaves Rust.

## Alternatives considered

- **Read the credential store for each request.** The token would spend less time in memory. A bulk action would read the store once per action, for a token that the worker drops at its first idle anyway.

## Consequences

- A bulk action reads the credential store once, not once per thread.
- A token stays in memory for as long as the queue has work, and for no longer than that.

## Revisit when

The worker starts to idle for long stretches with work queued, or the token's lifetime in memory becomes a stated security requirement.
