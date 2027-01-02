---
date: 2027-01-02
status: accepted
amends: [2026-12-25-auto-done-rule-format.md, 2026-12-19-quiet-housekeeping-updates.md]
---

# ADR: How long a backup version is supported

## Context

A backup holds choices only the user has, and the user keeps the file, so the app can't update it. Each version of the format needs conversion code and tests for as long as the app imports it. `2026-12-25-auto-done-rule-format.md` says the app reads old rule formats from backups for good, so that cost could only grow.

Ending support is costly to reverse for the user. An older app refuses a database that a newer one has opened, so the user can't go back a version on the same computer to convert the file.

An older app also can't tell what it is missing in a file that has the version it knows. It refuses a value it doesn't know as damaged, and ignores a field it doesn't know without a word.

## Decision

1. **Every change to the format raises `BACKUP_VERSION`,** also one that an older app could read. An older app then says that the file is from a newer version. Changes that ship in one release share a version.
2. **The app imports every older version until its support ends.** An imported choice has the same effect as in the release that wrote it, except where a later release changed what that choice does for everyone.
3. **A setting the app no longer has is left out of an older file,** and the rest of the file is imported. A file whose own version never had the setting is still refused, because no release wrote it.
4. **Only a major release ends support,** and only for versions that no release has written for more than six months.
5. **No version is dropped until the app has recorded the user's exports for at least six months,** so that it can ask for a new backup first.
6. **Dropping a version** removes its conversion code and its sample in the same change, and a constant holds the oldest version the app accepts. Import says that the file is too old, and so do the release notes.

This amends two decisions:

- Old rule formats were to be read for good (`2026-12-25-auto-done-rule-format.md`). They follow the same schedule.
- A backup that holds the removed alert setting for team review requests was to be refused (`2026-12-19-quiet-housekeeping-updates.md`). Refusing it costs the user every other choice in the file.

## Alternatives considered

- **Support every version for good.** The conversion code and its tests would grow with each version, for files that fewer and fewer users have. Rejected.
- **Keep one format per major release.** Formats change more often than major releases, so catching up would take many of them. The notice users get would also depend on how close together two major releases are. Rejected.
- **Raise the version only when an older app can't read the file.** That takes judgment on each change, and a wrong answer loses data without a word. Rejected.

## Consequences

- An older app refuses every backup in a newer format, also when the change would not have mattered to it. The user has to update first.
- The repo keeps a complete sample backup of each supported version.
- A user who still has their data in the app loses nothing when support ends, because a new export replaces the old file. A user who has only an old file has to import it before then.
- A field whose meaning changes while its shape stays the same still needs someone to notice and raise the version.
