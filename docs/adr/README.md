# Architecture decision records

An ADR keeps the reason for a decision that shapes later work. A decision gets one only when it passes one of these tests:

- **It is costly to reverse.** Examples: the storage layout, the sync strategy, the token boundary.
- **A constraint outside the app forces it.** Examples: a call GitHub's API doesn't have, a rate limit, an operating system limit.

Name that cost or constraint, or skip the ADR.

Having weighed alternatives is not a test, because every design choice has some. How a feature looks, reads, and responds, including how it shows an error, goes in the reference doc that covers it, with the reason: `docs/behavior.md`, `docs/error-handling.md`, `docs/architecture.md`, or `.claude/rules/ui.md`.

When one change makes both kinds of decision, the ADR holds only the ones that pass, and the reference doc holds the rest. A later change to the rest is then an edit to that doc, not a new ADR.

## Writing one

- Name it `docs/adr/<YYYY-MM-DD>-<slug>.md`, dated the day the decision was accepted, with a kebab-case slug of two to four words.
- Frontmatter holds `date` and `status` (`accepted` or `superseded`), plus `amends`, `amended-by`, `supersedes`, or `superseded-by` lists of ADR filenames when it relates to another ADR.
- Sections: `Context`, `Decision`, `Alternatives considered`, `Consequences`. Add `Revisit when` when a future change would reopen the decision.

## Changing a decision

A decision that passes a test is not rewritten. To change one, add an ADR that supersedes or amends the old one, and link the two both ways in their frontmatter. Otherwise, edit an accepted ADR only to:

- Fix typos and broken links.
- Remove content that passes neither test. Move any reason still worth keeping to the reference doc first. When nothing is left, delete the ADR and fix the links to it.
