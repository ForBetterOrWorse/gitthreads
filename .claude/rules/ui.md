---
paths:
  - 'src/**/*.tsx'
  - 'src/**/*.css'
---

# UI

- **UI kit.** GitHub Primer: `@primer/react` components first, `@primer/primitives` tokens for everything else, CSS Modules for layout glue, `@primer/octicons-react` for icons. No inline styles, no hardcoded colors.
- **Primer workarounds.** The code works around Primer in several places. Add an entry with any new workaround, and recheck the entries after a Primer upgrade, as [How to use this doc](../../docs/primer-workarounds.md#how-to-use-this-doc) says.
- **Primer guidelines.** Before choosing, building, or restyling a control, read its guidelines page and the matching UI pattern page at <https://primer.style/product>. A plan or report that changes UI names the pages it followed, and a brief that hands UI work to another agent lists them. Review the result against those pages, since tests and lint do not judge design. Green (`variant="primary"`) marks the one action a view exists for, such as signing in or submitting a form, with at most one per view. Its place follows how the eye reaches it: first in a form on a page, at the bottom left in line with the fields, with Cancel to its right, and last in a button group or a dialog footer, which end at the right. A way out of an error or an empty state is never that action, so it uses the default variant. `Blankslate.PrimaryAction` is always green, so `MissingContent` draws a plain `Button`.
- **Opening the browser.** A control that leaves the app for a web page, such as Open on GitHub, shows the external-link icon after its label, so the reader knows before pressing that the browser takes over. The icon says where the action goes, not how much it matters, so it stays the same whatever the variant. Build every such control from the shared ones in `src/components/external-button.tsx`, which take a `PageLink` instead of a click handler: `ExternalButton` for a text button, `OpenOnGithubButton` for the icon button, `ExternalLinkButton` for a link inside a sentence, `ExternalTitleButton` for a page's title on its own, and a message action's `link`.
- **Layout and spacing.** Use `Stack` or a Primer layout component first, then spacing tokens (`--stack-gap-*`, `--stack-padding-*`, `--control-*`, `--base-size-*`). A CSS module holds only what no Primer component or prop covers. On a `Stack`, always pass `gap` (even `gap="none"`), and never set padding, gap, display, direction, wrap, or alignment in its `className`.
- **Scroll areas.** Put everything inside a scroll area in one `ScrollContent` (`src/components/scroll-content/`) when its content can change height while it is on screen. Without it, WebKit on macOS keeps old drawings in memory ([The WebKit bug](../../docs/development/ui-memory.md#the-webkit-bug-drawings-that-stay)). Short content that never nears 2048px, such as a menu, doesn't need it.
- **Text size.** Text is 14px by default (`src/global.css`), so ordinary text needs no size rule.
  - Set 14px yourself only where Primer or the browser picks another size, as in Primer's Markdown styles and form fields.
  - Take any other size from a Primer token, such as `--text-body-size-small` (12px) for secondary text. Never size text in px. Code in a sentence and text in Primer's Markdown scale with the text around them, in em.
  - The details drawer is 12px throughout, because it follows GitHub's sidebar.
  - A time takes the size of the line it sits on: 14px in a comment header, 12px on its own line or in a 12px line.
  - Draw every title with `Title` (`src/components/title.tsx`). Its `level` sets the look, and its `as` sets the heading's place in the page outline. All levels are semibold.
    - `page` (20px): the title of a screen or pane, the large centered result of a workflow run, and an incident's title in its colored header on the status page.
    - `section` (16px): a section on a page, and the title of a conversation or news post. Conversation titles stay 16px, because at 20px long titles wrap and the header's bottom border no longer lines up with the strips above the list.
    - `box` (14px): a box, a group in a list, or a heading inside a dialog, whose own title is 14px.
    - Leave the titles Primer draws itself alone, such as dialog titles and `Blankslate`.
- **Links.** Use `Link` (`src/components/link.tsx`) and pick the `variant` by where the link sits. The comment in that file gives each variant's look.
  - `standalone`: on its own, such as Load more.
  - `inline`: inside a sentence of the app's own text, such as in Settings.
  - `text`: what a timeline event names, such as `#12` or a linked title.
  - `muted`: secondary, such as a commit hash.
  - A link inside a comment is GitHub's HTML, not a `Link`. It is blue and stays underlined on hover, as on GitHub.
  - A stylesheet sets a link's color or underline only for a title or a row that is itself the link, so links in the same kind of place look the same.
- **Inline code.** Show a value inside a sentence, such as a commit id or a token scope, with `InlineCode` (`src/components/inline-code.tsx`), because Primer has no component for it. Show a branch name with Primer's `BranchName`, as a `span` when it isn't a link.
- **One choice from a short list.** Use `ChoiceMenu` (`src/components/choice-menu.tsx`), not Primer's `Select`, which opens the system's own menu and looks out of place beside the app's other menus.
- **Settings and sidebars.** Their rules are in `.claude/rules/ui-settings.md` and `.claude/rules/ui-sidebars.md`, which load with the files they cover. Read the matching one before planning a setting or a sidebar row.
- **Key hints.** Draw every shortcut with Primer's `KeybindingHint`, which follows the shortcut's shape: keys held together (`Shift+S`, `Mod+1`) share one key cap, and keys pressed one after another (`g n`) get one cap per step. Never split a chord into separate caps, because it then reads as a sequence. Use the default condensed format, with symbols such as ⌘ and ⇧, everywhere, inside a sentence too, so a shortcut looks the same wherever the user meets it. Name a shortcut by the character the user types (`?`), not the keys that produce it (`Shift+/`), since those differ between keyboard layouts.
- **Addressing the user.** All copy speaks to the user as "you" and "your", labels included ("Your PRs", "Mentioned you"), and that covers strings Rust sends to the UI, such as alert text. GitHub labels some lists "me" and "my", but mixing forms would put "Mentioned me" in the sidebar beside "Showing comments that mention you" in the pane, and first person throughout makes instructions read as the user talking to themselves ("Check my connection").
- **Breakpoints.** Only Primer's `768px` and `1012px`, as `min-width` queries. Use logical properties and rem units.

## Errors

- **Before adding or changing an error, a banner, or an empty state,** read [How a message looks](../../docs/error-handling.md#how-a-message-looks). It says which component to use, where it goes, and what it may offer.
- **Never write error text in a component.** It comes from `describeGithubError` in `src/components/feedback/github-errors.ts`.
- **Fetch GitHub data through `useGithubFetch`** (`src/hooks/use-github-fetch.ts`), which already applies the app's retry and error rules.
