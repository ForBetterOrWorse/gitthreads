# Architecture decision records

An ADR keeps the reason for a decision that a future reader would otherwise undo or repeat: one that is costly to reverse, or one forced by a constraint outside the app.

## Writing one

- Name it `docs/adr/<YYYY-MM-DD>-<slug>.md`, dated the day the decision was accepted, with a kebab-case slug of two to four words.
- Frontmatter holds `date` and `status` (`accepted` or `superseded`), plus `amends`, `amended-by`, `supersedes`, or `superseded-by` lists of ADR filenames when it relates to another ADR.
- Sections: `Context`, `Decision`, `Alternatives considered`, `Consequences`. Add `Revisit when` when a future change would reopen the decision.

## Changing a decision

An accepted ADR is not rewritten. To change a decision, add an ADR that supersedes or amends the old one and link the two both ways in their frontmatter. In the old ADR, change nothing else but typos and broken links.
