---
date: 2027-01-02
status: accepted
amends: [2026-12-25-auto-done-rule-format.md]
---

# ADR: Import only current backups

## Context

A backup file holds choices only the user has, and the app can't update a file it has written. Reading an older format takes conversion code and tests for every version, and the format still changes often during the beta.

Refusing older files is costly to reverse for the user. An older app refuses a database that a newer one has opened, so the user can't go back a version on the same computer to rescue an old file.

## Decision

1. **Import accepts only the format the app writes.** An older or newer file is refused before anything is read from it, and the message says what to do.
2. **Every change to what an export writes raises `BACKUP_VERSION`.** Otherwise an older file would be read as if it were current.
3. **The database still migrates.** An update keeps everything the user has in the app, so a new export always replaces an old backup.

This amends `2026-12-25-auto-done-rule-format.md`, under which the app read old rule formats from backups for good and turned the switches of older backups into rules.

## Alternatives considered

- **Convert every older version.** The code and its tests grow with each version, for files that few beta users keep. Rejected.
- **Support older versions for a set time.** It adds a schedule, a sample of each version, and a warning in the app. Rejected during the beta.

## Consequences

- After an update that changes the format, the user has to export a new backup.
- A user whose only copy is an old file can't restore it, such as after losing a computer.
- Nothing checks that a format change raised the version.

## Revisit when

- The app leaves beta.
