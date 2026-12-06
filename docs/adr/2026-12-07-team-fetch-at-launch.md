---
date: 2026-12-07
status: accepted
---

# ADR: Team fetch at launch

## Context

Team mentions depend on the user's team handles. Sign-in fetched the account (`GET /user`) and the teams, and the launch that followed fetched both again. A sign-in plus its first launch sent two of each.

A failed team fetch also had one answer for every failure. A refusal, such as a 403 for a token that cannot read teams, marked the teams unconfirmed. Every later tick then fetched them again, for a request GitHub would never allow.

## Decision

1. **Sign-in sends `GET /user` only.** It fetches no teams.
2. **The launch fetches teams and compares them with the stored set.** A changed set requeues the threads that get a full check (`2026-12-07-narrow-requeues.md`). The first launch after a sign-in skips `GET /user`, because the sign-in just read it.
3. **A server error on the team fetch retries on later ticks until one succeeds.** The failed fetch does not fail the tick, and the stored teams stay.
4. **A refusal waits for the next launch.** It costs no request on later ticks.
5. **Offline, a rate limit, and a refused token fail the tick as for any request.**

## Alternatives considered

- **Fetch teams at sign-in too.** It duplicates the launch's request.
- **Retry every failure on each tick.** A token that cannot read teams would cost a request every minute.
- **Never retry.** One server error would lose team mentions for the whole session.

## Consequences

- Sign-in plus the first launch sends one `GET /user` and one team request.
- After a refusal, team mentions stay as they were until the next launch. A token that gains the permission starts to work then.
- A team change is noticed at launch, or at the first tick after a server error clears.

## Revisit when

Users need new teams to take effect within a session, or the token scopes change so that a refusal means something different.
