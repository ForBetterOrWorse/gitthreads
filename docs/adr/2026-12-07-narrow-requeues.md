---
date: 2026-12-07
status: accepted
amends: [2026-11-24-batched-activity-check.md]
related: [2026-12-03-conversation-timeline-items.md]
---

# ADR: Narrow requeues

## Context

Decision 3 of `2026-11-24-batched-activity-check.md` says every team change clears `checked_for` on every non-Done thread. A bump of `CHECK_VERSION` did the same and also dropped every cached conversation.

Most of those threads gain nothing from a second check:

- Team handles decide how events after a thread's anchor are classified. A thread that gets a state check reads no timeline, so a team change cannot change its result.
- CI links never depend on teams.
- No activity check writes into a cached conversation, which has its own `CONVERSATION_FORMAT`. `2026-12-03-conversation-timeline-items.md` reasons the same way about formats.

## Decision

1. **A team change requeues only threads that get a full check.** These are threads never read, or updated after their anchor. It leaves `ci_pr_checked_for` alone.
2. **A `CHECK_VERSION` bump requeues activity checks and CI links.** It keeps cached conversations. A conversation rebuilds only when its own `CONVERSATION_FORMAT` changes.

## Alternatives considered

- **Keep the full requeue.** Every team change would cost one `StateBatch` request per 100 read threads, plus up to two REST requests per CI thread, for results that cannot change.
- **Requeue nothing on a team change.** A thread with events after its anchor would keep the old team classification.

## Consequences

- A team change costs the full checks it needs and nothing else.
- A `CHECK_VERSION` bump no longer empties the conversation cache. A reader who opens a thread offline after an upgrade still sees it.
- A conversation changes shape only through `CONVERSATION_FORMAT`, never through `CHECK_VERSION`.

## Revisit when

A check starts to write into a cached conversation, or team handles start to affect state checks or CI links.
