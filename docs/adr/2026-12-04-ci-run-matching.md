---
date: 2026-12-04
status: accepted
amends:
  - 2026-12-03-conversation-timeline-items.md
amended-by:
  - 2026-12-04-ci-title-forms.md
  - 2026-12-07-stored-ci-run-match.md
  - 2026-12-24-ci-pull-request-lookup.md
---

# ADR: CI run matching

## Context

A CI notification has `subject.type: "CheckSuite"` and reason `ci_activity`. When the user opens one, the pane says "Notification details aren't available", because `conversation/fetch.rs` returns `kind: none` for it. GitHub's email for the same event shows the run's outcome, a link to the run, and its jobs with status and duration.

Issues and pull requests carry `subject.url`, which names the item to fetch. A capture from a test repo on 2026-12-04 showed that a CI notification carries nothing that names its run:

- `GET /repos/{owner}/{repo}/notifications?all=true` returned `{"type":"CheckSuite","reason":"ci_activity","title":"Notification test workflow run failed for test/ci-notification branch","url":null,"latest_comment_url":null,"updated_at":"2026-12-04T13:00:14Z"}`. Neither `subject.url` nor `subject.latest_comment_url` is set. The thread id is GitHub's notification id and has no relation to the run id.
- The run behind it, from `GET /repos/{owner}/{repo}/actions/runs?branch=test/ci-notification`, had `name: "Notification test"`, `conclusion: "failure"`, and `updated_at: 12:59:52Z`. The notification arrived about 22 seconds after the run finished.
- A second failed run of the same workflow on the same branch, nine minutes later, opened a new thread at 13:09:52Z with the same title. GitHub opens one thread per failed run. The inbox lists each thread as its own row.
- The first run finished exactly 10 minutes before the second notification.
- CI notifications reach `/notifications` only when the user has turned on "On GitHub" for Actions in their GitHub notification settings.
- GitHub doesn't document notification titles. The only title seen so far reads `<workflow name> workflow run failed for <branch> branch`.

So the title and the notification time are all the app has to find the run.

The pane also has a rule about the cache. `get_cached_conversation` shows any cached payload that parses while a refetch runs. CI threads opened before this change are cached as `kind: none`. Shown that way, the pane would say "details aren't available" and then switch to the run once the refetch returns.

## Decision

1. **The app finds the run by the title and the notification time.** It parses the title from the end: it strips ` branch`, splits on the last `for` to get the branch (which can contain `/` but never a space), then takes the outcome word, then the workflow name before `workflow run`. Only `failed` (conclusion `failure`) is recognized. Any other title keeps the `kind: none` pane, with no request.
2. **It keeps a run only when every filter holds.** It requests `GET /repos/{owner}/{repo}/actions/runs?branch=<branch>&status=completed&per_page=30` and keeps a run when:
   - `name` equals the workflow name
   - `head_branch` equals the branch
   - `conclusion` matches the outcome
   - `triggering_actor.login` is the signed-in user, because GitHub sends Actions notifications to whoever triggered the run
   - `updated_at` falls within `[notification.updated_at - 2 minutes, notification.updated_at + 1 minute]`
3. **It shows a run only when exactly one run is kept.** With one, it fetches `GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs?per_page=100` and shows the run and its jobs. With none (NoMatch) or several (Ambiguous), it shows a fallback that names the workflow and branch, says why the details are missing, and links to the branch's failed runs on GitHub. It never guesses.
4. **The window is narrow.** Two minutes before the notification covers the observed delay of about 22 seconds with room to spare. One minute after covers clock differences. A wider window would catch the earlier run in the common "push, fail, push a fix, fail again" case: in the capture, a 10-minute window matches both runs for the second notification, so that row would fall back as Ambiguous. A narrow window loses only rare late notifications to NoMatch.
5. **One cached result per thread.** The result is cached like any conversation, until the thread's `updated_at` or `CONVERSATION_FORMAT` changes. A re-run later doesn't refresh it, since the notification was about the original attempt.
6. **A cached conversation in an older format is never shown.** `get_cached_conversation` returns a payload only when its `format` equals `CONVERSATION_FORMAT`. Otherwise the pane shows its loader until the fetch returns. The pane shows one state per open and never swaps a stale shape for a new one. This amends `2026-12-03-conversation-timeline-items.md`, which still showed an older-format payload as long as it parsed.
7. **Every URL from the Actions responses passes the GitHub origin check** in `links.rs` before it reaches the webview, because it comes from a third-party response.

## Alternatives considered

- **Pick the run closest in time.** It always shows something, but when two runs fit, it can show the wrong one. A wrong run is worse than a fallback, because the user may act on a failure that isn't theirs.
- **Pair threads with runs in order.** It assumes every failed run has a thread and every thread has a run. Successful runs and runs other people triggered don't notify, and threads older than the runs page don't line up, so the pairing would guess.
- **Query check suites by branch through GraphQL.** It could read runs and jobs in one call, but two REST requests per opened notification cost little, and the REST shapes match the capture. Deferred.
- **A wider window.** It turns fewer late notifications into NoMatch, but makes repeated failures on one branch Ambiguous, which happens far more often (decision 4).
- **Keep `kind: none`.** Every CI notification would keep showing nothing, while GitHub's email shows the run.
- **Show the old-format cache and let the refetch replace it.** The pane would switch from one state to another while the user reads it. A loader is better than content that is about to change shape.

## Consequences

- Some CI notifications fall back instead of showing the run:
  - The run was deleted or is past retention.
  - The run was re-run, which moves its `updated_at` out of the window.
  - GitHub delivered the notification more than 2 minutes late.
  - The workflow was renamed.
  - A scheduled run notifies whoever last edited the cron, who may not be the `triggering_actor`.
  - A branch had more than 30 completed runs between the notification and the fetch.
- Two runs of one workflow on one branch that fail within the window show as Ambiguous: quick pushes without `cancel-in-progress`, or a workflow that runs on both `push` and `pull_request`.
- A change to GitHub's title format sends every CI notification back to the `kind: none` pane. It never shows a wrong run.
- After each `CONVERSATION_FORMAT` bump, every conversation shows the loader on its first open instead of its cached copy, and shows nothing offline until it has been fetched once.
- List rows keep GitHub's identical titles. The pane tells the runs apart by run number, branch, and commit.

## Revisit when

- A title with an outcome word other than `failed` is seen, such as cancelled or timed out.
- An observed delay between a run's `updated_at` and its notification passes 2 minutes.
- A capture shows that GitHub notifies someone other than the run's `triggering_actor`. Then every CI thread falls to NoMatch.
- GitHub adds a run id or URL to the notification subject.
