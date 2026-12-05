---
date: 2026-12-06
status: accepted
---

# ADR: API change watch

## Context

The app's tests run against a mock server. The mock does not model API versions or schema changes, so when GitHub changes its REST or GraphQL API, CI stays green and the app breaks in use. A monthly GraphQL check already existed. A failed run was its alert, and it covered GraphQL only.

REST needs the same cover. The REST version the app sends is one constant. A newer version applies its breaking changes to every call at once. GitHub's REST endpoint descriptions carry no dates, so there is no "handled through" date to record, as there is for the GraphQL changelog.

Three questions came up: what raises the alert, what the REST check compares, and what happens while an earlier alert is still open.

## Decision

1. **The pull request is the alert.** One workflow checks both APIs each month. When either changed, it opens one pull request whose body is the report for both. Merging it advances the markers. A maintainer reviews the report, adds code and mock fixes to the same branch, and squash-merges, so the markers and the fixes land together. The pull request job runs no repository code and accepts only changes to the watch file and the `API_VERSION` line. It uses a token that starts CI, because a pull request opened with the workflow's built-in token would need a manual approval before CI runs.
2. **REST compares a snapshot.** The watch file lists every REST call the app makes, with the parameters it sends and the response fields its parser reads. The script records GitHub's facts about each one (existence, parameters, status codes, access, field types) and reports every difference from the last recording. A newer REST version is also a change: the pull request bumps `API_VERSION` and refreshes the snapshot from the new version's descriptions, so the diff shows what the new version changes for the app.
3. **An open pull request is left alone.** While a watch pull request is open, a run checks without writing and fails only on an unreadable source. It never rewrites the branch, so a maintainer's commits are safe. Changes newer than the pull request are picked up on the first run after it merges.
4. **An unreadable source fails the run** when nothing else changed. When a pull request is opened anyway, it carries a "Source unreadable" section.

## Alternatives considered

- **A failed run as the alert.** No extra permissions and no pull request. The notice goes only to the person who created the workflow or last changed its schedule, and it carries no fix. The marker moves in a separate commit, and the run keeps failing until that commit lands. Rejected. A pull request reaches the maintainers, holds the report, and carries the fix with the marker.
- **A version-only REST check.** It would report only a new version in the version list. It is simple, but the report would say nothing about what changes for the app, and it would miss a change GitHub makes inside the current version. Rejected. The snapshot reports both.
- **GraphQL only.** The existing check, kept as it was. REST has the larger blind spot, because a version bump changes every call at once and no test notices. Rejected.
- **A pull request opened with the workflow's built-in token.** It needs no extra credential. CI runs on such a pull request wait for a manual approval, so the alert would arrive with its checks not started. Rejected.
- **Overwriting the branch on every run.** One pull request always shows the latest state. It would erase a maintainer's fixes on the branch. Rejected.

## Consequences

- A maintainer sees a pull request about once a month at most, and only when something the app touches changed.
- The REST watch is as good as the watch file. A REST call or response field missing from `rest.operations` goes unwatched, and the file is kept by hand.
- The watch cannot see new values of free-text strings, such as a notification `reason`, or behavior that the descriptions do not record.
- While a pull request stays open, newer changes wait until it merges.
- The watch depends on the layout of the `github/docs` repository. A move there shows as an unreadable source.

## Revisit when

- GitHub publishes enumerations for free-text REST strings or a machine-readable REST changelog with dates.
- The pull request's token or approval rules change.
