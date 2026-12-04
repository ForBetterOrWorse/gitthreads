---
paths:
  - 'src/**/*.tsx'
  - 'src/**/*.css'
---

# UI

- **UI kit.** GitHub Primer: `@primer/react` components first, `@primer/primitives` tokens for everything else, CSS Modules for layout glue, `@primer/octicons-react` for icons. No inline styles, no hardcoded colors.
- **Primer guidelines.** Before choosing, building, or restyling a control, read its guidelines page and the matching UI pattern page at <https://primer.style/product>. A plan or report that changes UI names the pages it followed, and a brief that hands UI work to another agent lists them. Review the result against those pages, since tests and lint do not judge design. The primary button goes last in a button group and on the right of a dialog footer, with at most one per view.
- **Layout and spacing.** Use `Stack` or a Primer layout component first, then spacing tokens (`--stack-gap-*`, `--stack-padding-*`, `--control-*`, `--base-size-*`). A CSS module holds only what no Primer component or prop covers. On a `Stack`, always pass `gap` (even `gap="none"`), and never set padding, gap, display, direction, wrap, or alignment in its `className`.
- **Breakpoints.** Only Primer's `768px` and `1012px`, as `min-width` queries. Use logical properties and rem units.
