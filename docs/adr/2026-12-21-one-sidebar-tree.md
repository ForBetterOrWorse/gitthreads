---
date: 2026-12-21
status: accepted
supersedes:
  - 2026-11-28-sidebar-tree-navigation.md
---

# ADR: One sidebar tree

## Context

The inbox sidebar switches the thread list between views: Inbox, the Priority lists, Need attention and its categories, and one row per repository under owner rows grouped into Your repositories, Organizations, and People. `2026-11-28-sidebar-tree-navigation.md` chose Primer `TreeView` with one tree per section, so the section names could stay plain headings.

With one tree per section, the arrow keys stop at the end of each section and Tab moves to the next. A keyboard user has to know where one tree ends to know which key moves on, and nothing on screen shows it. The goal of that ADR was a sidebar that moves like a desktop app's, but the outline in Finder or Mail is one list: the arrow keys cross from one section to the next, and Tab leaves the sidebar.

Primer [TreeView](https://primer.style/product/components/tree-view/guidelines/) has no heading, group label, or divider item (read on 2026-12-21). Its guidelines allow parent nodes that can't be activated: "If the node cannot be activated, clicking anywhere on the node will expand it."

## Decision

The whole sidebar is one Primer `TreeView`, named "Lists", inside the `Inbox navigation` landmark.

- Inbox is a top-level row. Each section (Priority, Your repositories, Organizations, People) is a top-level row that only expands and collapses, with the section's lists as its children. Owners sit one level below their section, and repositories one below that.
- Tab reaches the tree once, on the current row. Up and Down move through every visible row, Left and Right fold and unfold, Home and End reach the ends, and type-ahead works across the whole sidebar.
- Section rows are styled like the old headings (small, muted, semibold) with a border above, so the sidebar keeps its visual sections.
- Sections start expanded. Owners and Need attention start collapsed. The expanded state of every row is saved per account and restored at launch.
- Selecting a list expands every row above it, including its section, so the current row is always visible.

The reasons for a tree over Primer `NavList` and disclosure buttons in `2026-11-28-sidebar-tree-navigation.md` still hold. That ADR remains the record of why the sidebar departs from Primer's TreeView and NavList guidance.

## Alternatives considered

| Option                                         | Outcome  | Reason                                                                                                                                                                                                                               |
| ---------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Keep one tree per section                      | Rejected | Moving between sections needs Tab while moving within one needs the arrow keys, and nothing shows where the switch happens.                                                                                                          |
| A custom tree with plain headings between rows | Rejected | Closest to Finder's look, but ARIA `tree` allows only tree items inside it, so the headings would need custom roles and the app would maintain its own keyboard handling instead of Primer's.                                        |
| `NavList`, with Tab between rows               | Rejected | A website pattern, where each row is a link to a page. With dozens of repositories, reaching the thread list takes a Tab press per row, and the app's pane keys (Cmd+1 to 3) already expect one stop per pane with arrows inside it. |

## Consequences

- Repositories are at level 3. Primer indents half a rem per level, so the extra level costs little width.
- Screen readers announce a section as a collapsible tree item ("Organizations, expanded, level 1") instead of a heading.
- A user can fold a whole section, such as People, and the sidebar remembers it.
