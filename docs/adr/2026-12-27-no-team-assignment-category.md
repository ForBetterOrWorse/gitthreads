---
date: 2026-12-27
status: accepted
---

# ADR: No category for team assignments

## Context

Need attention pairs a personal category with a team one for mentions and review requests. Assignments have only the personal one, "Assigned you". The missing "Assigned your team" is a limit of GitHub's API.

**Issues and pull requests.** GitHub can't assign a team to them. The GraphQL `Assignee` union is `Bot | Mannequin | Organization | User`, while `RequestedReviewer` includes `Team`. In REST, `requested_team` exists on review request events only.

**Repository security advisories.** The closest event is a team being added to an advisory as a collaborator, which is not an assignment. What the API says about it:

- The advisory lists its teams in `collaborating_teams`. The list has no time and no actor, and the REST API documents no endpoint for an advisory's history. The comments endpoint returns comments only.
- The notification can't be tied to its advisory. Its `subject.url` is `null` and it doesn't name the advisory's id ([Security advisories](../api-notes.md#security-advisories-repositoryadvisory)). To find it, the app would have to list the repository's advisories and match one by title.
- No documented notification `reason` means that a team was added. Credit has one: `security_advisory_credit`, "You were credited for contributing to a security advisory."

GitHub's docs don't say which `reason` a notification about an added team carries, or which subject type a credit notification has.

## Decision

1. **There is no "Assigned your team" category.** On issues and pull requests it would always be empty. On advisories the app can't tell a team being added from any other update.
2. **An advisory notification is a Security alert, whatever its reason.** A notification about a team being added, or about credit on such a thread, is listed there, marked unread, and alerts like any Security alert. The row doesn't say which event it was.

## Alternatives considered

- **Add the category, hidden by default.** A user who turns it on would see an empty list and take it to mean that nothing is assigned to their teams.
- **Match the notification to an advisory by title, then read `collaborating_teams`.** Titles can repeat or change, so a match can be wrong. The list also says only that the team is on the advisory now, so every later comment would look like a new assignment. It costs extra requests for each advisory notification.
- **Compare `collaborating_teams` between polls.** The app would have to poll the advisories of every repository in the inbox and store a copy of each list. It still couldn't tell which notification a change belongs to.

## Consequences

- A user whose team is added to an advisory, or who is credited on one, gets no label that says so. They open the advisory on GitHub to find out.
- Advisory notifications stay in one list, Security alerts.

## Revisit when

- GitHub adds `Team` to the `Assignee` union, or lets a team be assigned to an issue or pull request. Add the category beside "Requested your team's review", with its sidebar row off by default.
- GitHub gives an advisory notification its advisory's id, and the API gives the time a team was added.
- A real notification for a team added to an advisory has a `reason` or another field that sets it apart.
- A real credit notification has a subject type other than `RepositoryAdvisory`. It would then miss Security alerts, so map its reason there.

## References

Checked 2026-12-27:

- [Public GraphQL schema](https://docs.github.com/public/fpt/schema.docs.graphql): `Assignee`, `RequestedReviewer`.
- [REST notifications](https://docs.github.com/en/rest/activity/notifications): the list of reasons.
- [REST repository security advisories](https://docs.github.com/en/rest/security-advisories/repository-advisories): `collaborating_teams`.
- [Adding a collaborator to a repository security advisory](https://docs.github.com/en/code-security/security-advisories/working-with-repository-security-advisories/adding-a-collaborator-to-a-repository-security-advisory).
