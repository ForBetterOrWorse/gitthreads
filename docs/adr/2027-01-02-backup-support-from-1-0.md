---
date: 2027-01-02
status: accepted
amends: [2026-12-25-auto-done-rule-format.md]
---

# ADR: Support older backups from 1.0.0

## Context

A backup file holds choices only the user has, and the app can't update a file it has written. Reading an older format takes conversion code and tests for every version.

Before `1.0.0` the app is in beta. Its backup format changes often, and few people keep a file. From `1.0.0` the app is stable, and a user can expect a backup to keep working.

Refusing an older file is costly to reverse for the user. An older app refuses a database that a newer one has opened, so the user can't go back a version on the same computer to rescue it.

## Decision

1. **Before `1.0.0`, import accepts only the format the app writes.** An older file is refused, and the message asks for a new export. No conversion code is written for it.
2. **From `1.0.0` on, import accepts every format a stable release has written.** The format `1.0.0` writes is the oldest one supported. A later change to the format comes with code that converts the older ones to the same effect.
3. **Beta formats stay unsupported after `1.0.0`,** unless `1.0.0` still writes the same one.
4. **Every change to what an export writes raises `BACKUP_VERSION`,** before and after `1.0.0`. Otherwise an older file would be read as if it were current.
5. **The database migrates in every version,** beta included. An update keeps everything the user has in the app, so a new export can always replace an old backup.
6. **Checks enforce this, not a written rule.** They compare each change with the latest release, and the ones for stable formats start by themselves when the app's version reaches `1.0.0`. They need a sample backup of every stable format, and a test imports each one.

This amends `2026-12-25-auto-done-rule-format.md`, under which the app read old rule formats from backups for good. That promise now starts at `1.0.0`, and the switches of older backups are no longer turned into rules.

## Alternatives considered

- **Support every beta format too.** The code and its tests would stay for good, for files that few people keep. Rejected.
- **Accept only the current format after `1.0.0` as well.** A user who lost a computer could find that their only backup is useless. Rejected.

## Consequences

- During the beta, an update that changes the format makes the user export a new backup.
- Moving from a beta to `1.0.0` can need a new export too.
- The format `1.0.0` writes has to be supported from then on.
- The checks prove that an older backup imports. Whether each choice in it keeps its effect needs a test of its own with each conversion.
