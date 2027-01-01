---
date: 2026-12-28
status: accepted
amended-by: [2026-12-30-deployment-usual-delay.md]
---

# ADR: Find a deployment's environment by requester and time

## Context

A deployment review request asks the user to let a workflow deploy to a protected environment. GitHub's notification says only that someone "requested your review to deploy to an environment". It names neither the environment nor the workflow run, and `subject.url` is `null` ([Deployment review requests](../api-notes.md#deployment-review-requests-workflowrun)). The user can't tell a staging deployment from a production one without opening GitHub.

## Decision

1. **The sync finds the run by who asked and when.** It lists the runs the requester started in the day before the notification, and keeps those with a job created from 2 minutes before it to 1 minute after. That is the window CI run matching uses (`2026-12-04-ci-run-matching.md`).
2. **The environment comes from the run's reviews.** It is the one waiting for this user, else the one a person reviewed. Wait timers don't count.
3. **Only one run with one environment counts.** Otherwise the thread keeps GitHub's title. A wrong name could lead the user to approve the wrong deployment.
4. **A result counts only for the update it was found for.** A new update hides it at once, and the next lookup replaces it. One thread could carry a second request, for another environment.

## Alternatives considered

- **Look it up when the user opens the thread.** It saves requests, but the list and the desktop alert are where the user decides whether to act now.
- **Show every environment that fits.** The user would still have to open GitHub to learn which one, and the title would be long.
- **Ask only for runs with status `waiting`.** It is one cheaper request, but it finds nothing once the deployment was approved, as after the app was closed for a day.
- **Keep a found result for good, as for advisories.** An advisory thread is always about the same advisory. A deployment thread may not be.

## Consequences

- Some requests keep GitHub's title:
  - Two of the requester's runs, or two environments of one run, began to wait at about the same time.
  - The run started more than a day before the request.
  - The requester had more than 10 runs under way, or started more than 100 in a day.
  - The run was deleted or re-run before the lookup.
- A lookup costs 2 to 4 requests in the usual case, and up to 31.

## Revisit when

- GitHub's notifications API names the run or the environment.
- GitHub changes the title's wording. Every request then keeps GitHub's title.
