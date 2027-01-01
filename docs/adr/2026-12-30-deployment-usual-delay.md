---
date: 2026-12-30
status: accepted
amends: [2026-12-28-deployment-by-time.md]
---

# ADR: Tell close deployments apart by GitHub's usual delay

## Context

`2026-12-28-deployment-by-time.md` names an environment only when one run fits a window of three minutes around the notification. People often deploy two parts of a project, such as an API and its clients, seconds apart. Both runs then fit both notifications, and neither gets a name. GitHub's API doesn't say which run a notification is about.

GitHub sends the notification at a steady pace: seven came 22 to 26 seconds after the deployment began to wait ([Deployment review requests](../api-notes.md#deployment-review-requests-workflowrun)).

## Decision

1. **When several runs fit, the app keeps those that began to wait 20 to 30 seconds before the notification.** If exactly one is left, with one environment, the thread gets its name. This amends decision 3 of the earlier ADR.
2. **When one run fits the wide window, nothing changes.** A late notification still finds its run.

## Alternatives considered

- **Narrow the window for every request.** A notification that comes late would lose a name the app finds safely today.
- **Pick the run closest to the usual delay.** It always names one, even when two are almost equally close.

## Consequences

- Runs that began to wait more than about 10 seconds apart usually get their names.
- Closer runs, and two environments of one run, keep GitHub's title.
- A name can be wrong when GitHub sends a notification later or sooner than usual and another of the requester's runs happens to fit the usual delay.

## Revisit when

- GitHub's delay changes. Close deployments then lose their names or get a wrong one.
