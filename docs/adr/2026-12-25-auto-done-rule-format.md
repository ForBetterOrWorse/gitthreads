---
date: 2026-12-25
status: accepted
amends: [2026-12-10-auto-done-by-redone.md, 2026-12-07-derived-column-migrations.md]
amended-by: [2027-01-02-backup-support-from-1-0.md]
---

# ADR: Auto-done rule format

## Context

The user builds Auto-done rules from conditions on a thread's author, labels, repository, type, and status (`docs/behavior/auto-done.md`). A rule is data only the user has. It lives in the user's database and in the backup files they keep, so a later change to its format needs a migration and a new backup version, and the app must read the old format from backups for good.

The rules replace a fixed set of On/Off switches, some for groups of authors and some for a single bot. Released versions store those switches in the database and in backups.

Conditions the format doesn't cover yet are likely: other fields, a choice between "all" and "any" of the conditions, and groups inside groups.

## Decision

1. **A rule is one JSON document.** `auto_done_filter.conditions` holds it, and a backup holds the same document. It has a `match` and a list of `conditions`, each with a `field`, an `op`, and `values`. Rust types define it and refuse any field or value they don't know.
2. **`match` accepts only `all`.** Every condition must match. An "any" choice would add a value, and nested groups would add a kind of condition with its own `match` and `conditions`. Rules saved before either one stay valid.
3. **Every rule names its types and its authors.** A subject type or author group added later can't widen a saved rule.
4. **A named author keeps its kind, person or bot.** The two can share a login once the bot's `[bot]` suffix is removed.
5. **Rust saves one canonical form,** with conditions and values sorted, duplicates removed, and names in lowercase. Two equal rules therefore have equal text, a unique column keeps a rule from being saved twice, and an import finds the rule it already has by its text.
6. **The migration turns each On switch into a rule** with the same effect and the same start time. This widens what a migration may do: it may convert a user-owned value into a new shape when the result has the same effect and a test proves it. It still never drops or changes what the user chose. An import converts the switches of an older backup into the same rules, which start at the import time.

Auto-done still marks a thread Done and never unsubscribes. The request estimate in `2026-12-10-auto-done-by-redone.md` assumed that only closed threads are marked Done. A rule can also cover open threads, and then each real update of a matching thread costs one more Done request.

## Alternatives considered

| Option                                      | Outcome  | Reason                                                                                                                                                        |
| ------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A table with one row per condition or value | Rejected | The app always reads a rule whole, so rows would only be joined again. Nested groups would need a schema change, and finding an equal rule would compare sets |
| Keep the switches beside the rules          | Rejected | Two systems could hide the same thread, and the user couldn't tell which one did. Every later change would have to handle both                                |
| Drop the switches in the migration          | Rejected | The user would lose their choices, and matching threads would start to stay in the inbox without a word                                                       |
| Unsubscribe from open threads a rule covers | Rejected | It would save the repeated Done requests. A thread that stops matching, such as one a person comments on or one that loses its label, would stay silent       |

## Consequences

- A new field, operator, or value needs a new `BACKUP_VERSION`, because an older app refuses a rule it can't read.
- A change to the canonical form needs a migration that rewrites every saved rule. Otherwise equal rules stop matching by text.
- SQL can't search inside a rule cheaply. The app loads every rule and decides in Rust, which is fine for a list a person builds by hand.
- The migration's SQL writes the canonical form by itself, so tests compare its output with what Rust writes.
- A busy open thread under a rule costs one Done request per real update, for as long as the rule matches it.
- A reopened thread stays visible only when no rule covers open threads like it.

## Revisit when

- Rules need a nested shape that the conditions list can't hold.
- Repeated Done requests for busy open threads take a noticeable share of the user's hourly allowance.
