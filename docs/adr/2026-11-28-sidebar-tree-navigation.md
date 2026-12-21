---
date: 2026-11-28
status: superseded
superseded-by:
  - 2026-12-21-one-sidebar-tree.md
---

# ADR: Sidebar tree navigation

## Context

The inbox sidebar (`src/components/nav-tree/nav-tree.tsx`) switches the thread list between views: Inbox, Bookmarked, Your PRs, Your issues, Need attention and its six categories, and one row per repository under owner rows grouped into Your repositories, Organizations, and People. A user with many subscriptions has dozens of repositories under several owners. Selecting a row changes the view in the same window. The app has no in-app addresses.

The sidebar uses Primer `TreeView` components, one tree per section (Inbox, Priority, and each owner group), all inside `<nav aria-label="Inbox navigation">` in `src/components/app-shell/app-shell.tsx`. The current row has `aria-current="true"`. Need attention is a selectable row that also expands to its categories. Owner rows only expand.

Guidance, read on 2026-11-28:

- Primer [TreeView guidelines](https://primer.style/product/components/tree-view/guidelines/): TreeView is "not appropriate for: global sidebar navigation" and is "not … meant for site navigation like a NavList."
- Primer [NavList](https://primer.style/product/components/nav-list/): "A TreeView is never an accessible replacement for navigation, as it serves a different purpose and is not recognized as navigation by assistive technologies." NavList items render as links (`<a href>`) and are reached with Tab. An item with sub-items renders as a button that only expands and collapses, and its `href` is ignored.
- W3C [Core Accessibility API Mappings 1.2](https://www.w3.org/TR/core-aam-1.2/#role-map-tree): on macOS, `tree` maps to `AXOutline` and `treeitem` to `AXRow` with subrole `AXOutlineRow`. Those are the roles of a native outline view, the control behind sidebars such as Finder's and Mail's.
- W3C APG [Navigation Treeview Example](https://www.w3.org/WAI/ARIA/apg/patterns/treeview/examples/treeview-navigation/): shows a tree of links used for site navigation, wrapped in a `nav` element, with `aria-current="page"` on the current item and arrow keys to move. The same page says the disclosure pattern "is better suited for most web sites because few sites need the additional keyboard functionality required to support the ARIA `tree` role."

## Decision

Keep Primer `TreeView` for the sidebar.

- GitThreads is a desktop app, and a desktop sidebar is a selectable outline, not a set of links or buttons. Primer's NavList guidance and the APG's preference for disclosure buttons are written for websites, where each sidebar entry is a page. A tree gives VoiceOver the same roles as a native sidebar, so the sidebar reads and moves like the ones in other desktop apps.
- Each tree stays inside the `Inbox navigation` landmark, so assistive technologies also announce the sidebar as navigation. That answers NavList's objection that a tree is "not recognized as navigation."
- Arrow keys, Home and End, and type-ahead move through a long, two-level list the way a native outline view does.
- Sections stay separate trees named by their headings (Inbox has no heading and is named "Inbox"). A CSS border between sections is the divider, since TreeView has no divider item and a border is not announced.

## Alternatives considered

| Option                              | Outcome  | Reason                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Primer `NavList`                    | Rejected | Rows are links (Primer: "Navigation items must have a `role` of `link`"), and a desktop sidebar row is neither a link nor a button. Each view would need a made-up `#/…` address, and Need attention could not be both selectable and expandable. Rendering rows with `as="button"` works in `@primer/react` 38.46.0 but is undocumented, and puts buttons in a landmark meant for links. |
| Disclosure buttons with plain lists | Rejected | The APG's suggestion for typical sites. It has the same Tab-per-row cost as NavList and adds custom code Primer already provides in TreeView.                                                                                                                                                                                                                                             |
| One tree for the whole sidebar      | Rejected | The section headings (Priority, Your repositories, Organizations, People) would become tree items or disappear. Separate trees keep them as plain headings.                                                                                                                                                                                                                               |

## Consequences

- The sidebar departs from Primer's TreeView and NavList guidance on purpose. A reader of those pages should find this ADR before changing the component.
- Screen readers announce rows as tree items with level and position ("level 2, 3 of 6"), not as links.
- Tab moves from one section's tree to the next. Arrow keys move within a section.
- Code that expands an owner, such as opening a clicked alert's repository, uses TreeView's controlled `expanded` and `onExpandedChange` props on `TreeView.Item`.

## Revisit when

Primer adds a navigation component that supports arrow-key movement and selectable parents, or user testing with a screen reader shows the tree confuses people.
