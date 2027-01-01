---
paths:
  - 'src/components/sidebar-tree/**'
  - 'src/components/nav-tree/**'
  - 'src/components/news/news-nav.tsx'
  - 'src/components/settings/settings-page.tsx'
---

# Sidebars

The inbox sidebar, the news screen's left pane, and the Settings page's left pane are each one Primer `TreeView`, built from the shared rows in `src/components/sidebar-tree/`. Keep it, although Primer's guidelines steer navigation to `NavList`. The reason is in `docs/architecture.md`, beside `src/components/sidebar-tree/`. Give every row an icon, nested rows included. Show structure with the indent and `SidebarGroup` names, not dividers.
