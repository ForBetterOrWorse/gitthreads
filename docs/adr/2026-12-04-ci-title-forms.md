---
date: 2026-12-04
status: accepted
amends:
  - 2026-12-04-ci-run-matching.md
---

# ADR: Every CI title form

## Context

`2026-12-04-ci-run-matching.md` reads only `<workflow name> workflow run failed for <branch> branch`, the one title captured from GitHub. Every other CI notification shows the generic "not available" pane.

GitHub doesn't document notification titles. Public code that parses real ones reads `<workflow name> workflow run[, Attempt #<n>] <outcome> for <branch> branch`, with the outcomes `succeeded`, `failed`, `failed at startup`, `cancelled`, and `skipped`, for example `Demo workflow run, Attempt #3 failed for main branch`.

A re-run keeps the run's `id` and raises its `run_attempt`. `GET /actions/runs` returns only the latest attempt, with that attempt's `conclusion` and `updated_at`.

## Decision

1. **The parser reads every known form.** It takes the outcome as one of the five phrases at the end of the part before ` for <branch>`, so `failed at startup` is never read as `failed`. Before the outcome it accepts ` workflow run` or ` workflow run, Attempt #<n>` with `n` a positive integer. Any other outcome phrase keeps the `kind: none` pane.
2. **Each outcome maps to the run `conclusion` of the same name:** `success`, `failure`, `startup_failure`, `cancelled`, `skipped`. These live in `CiRunOutcome`, apart from the job conclusions in `CiConclusion`, because a job can't fail at startup.
3. **The attempt is a filter.** A run fits only when its `run_attempt` equals the title's attempt. A title without one is about attempt 1. This is inferred: no source shows `, Attempt #1`. If the inference is wrong, first-attempt threads fall to NoMatch; they never show a wrong run.
4. **Jobs come from the attempt.** The jobs request is `GET /repos/{owner}/{repo}/actions/runs/{run_id}/attempts/{attempt}/jobs?per_page=100`, so a re-run started between the two requests can't swap in another attempt's jobs.
5. **The fallback link filters by the outcome.** GitHub's run search takes the run conclusion as an `is:` filter (`is:startup_failure` and the rest), though GitHub doesn't document it.

## Alternatives considered

- **Ignore the attempt.** A first-attempt thread could then match the run after a re-run whose attempt ends inside the window, and show the re-run's jobs. Filtering on the attempt rules that out.
- **Map `failed at startup` to `failure`, since both read as failures.** GitHub records the run as `startup_failure`, so the conclusion filter would never fit and every such thread would fall to NoMatch.
- **Read the jobs of the latest attempt (`/runs/{run_id}/jobs`).** It returns the same jobs when the run's latest attempt is the matched one, but not if a re-run starts between the two requests.

## Consequences

- Succeeded, cancelled, skipped, startup-failure, and re-run notifications show their run.
- A startup-failure run has no jobs, so the pane shows the summary and the button without a job table.
- A thread about an attempt that has since been re-run still falls to NoMatch, because GitHub lists only the latest attempt.

## Revisit when

- A real title with `, Attempt #1`, or a new outcome phrase, is seen.
