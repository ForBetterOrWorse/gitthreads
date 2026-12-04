# Architecture decision records

Each ADR records why a behavior is the way it is, as decided on the date in its filename. The reference docs (`docs/behavior.md`, `docs/architecture.md`) say what the app does now, and the section that describes a decided behavior names its ADR.

## When to add one

Add an ADR when a decision has alternatives a future reader would reconsider.

## Writing one

- Name it `docs/adr/<YYYY-MM-DD>-<slug>.md`, dated the day the decision was accepted, with a kebab-case slug of two to four words.
- Frontmatter holds `date` and `status` (`accepted` or `superseded`), plus `amends`, `amended-by`, `supersedes`, or `superseded-by` lists of ADR filenames when it relates to another ADR.
- Sections: `Context`, `Decision`, `Alternatives considered`, `Consequences`. Add `Revisit when` when a future change would reopen the decision.

## Changing a decision

An accepted ADR is not rewritten. To change a decision, add an ADR that supersedes or amends the old one and link the two both ways in their frontmatter. In the old ADR, change nothing else but typos and broken links.
