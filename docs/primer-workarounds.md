# Primer workarounds

Where the app's code exists because of how Primer (`@primer/react`) behaves, for developers who report issues upstream or upgrade Primer. Ordinary styling choices are left out. Behavior that comes from the system or the webview is in `docs/platform-notes.md`.

## How to use this doc

- **After a Primer upgrade,** go through each entry's recheck step, then update its version and date.
- **To recheck with a test,** remove the workaround and run the named test. Each one fails on 38.49.0 without the workaround, so if it passes, Primer has changed and the workaround can go.
- **For a missing option,** check the release notes and props for a new option first. The test still fails until the app uses it.
- **When adding a workaround,** add an entry in the same change.

Each entry has a kind:

- **Bug:** Primer does something it likely doesn't intend.
- **Missing option:** the default is reasonable, but nothing turns it off or changes it.
- **Intentional design:** Primer works as meant, and the app needs something else.

"None found" means a search of the `primer/react` issues and pull requests on 2026-12-22 turned up no report. Nothing here has been reported from this project.

## Keyboard and focus

### Menus and dialogs can't ask for a focus ring

- **Primer:** calls plain `focus()` when a menu opens, moves, or closes, with no way to pass `focusVisible`. WebKit is the main cause: after a mouse click it draws no ring for a script's `focus()`, even from a key press ([Keyboard](platform-notes.md#keyboard)).
- **Without the workaround:** click a menu button, then press Esc or an arrow key. Focus lands in the right place, but no ring shows where.
- **Workaround:** `showFocusRingAfterKeys` in `src/hooks/focus-pane.ts`, installed in `src/main.tsx`, asks for the ring on every `focus()` call after a key press.
- **Kind:** missing option.
- **Confirmed:** 38.49.0, 2026-12-22, in a WKWebView on macOS 26.6.2, on a test page with the real menu components. 38.50.0 calls `focus()` the same way.
- **Upstream:** none found.
- **Recheck:** in the real app or a WKWebView, remove the workaround, then click a menu button and press Esc. Playwright's WebKit does not show the problem. The `showFocusRingAfterKeys` test in `src/hooks/focus-pane.test.tsx` checks only that the ring is asked for.
- **If fixed:** first switch the app's own plain `focus()` calls that follow a key press to `focusWithRing`, such as the one in `src/components/thread-list/use-list-navigation.ts`. The workaround covers those too. Then remove it and its test. A WebKit fix makes both steps unnecessary.

### Right doesn't open a menu

- **Primer:** `ActionMenu` opens on Right only for a submenu.
- **Without the workaround:** in the collapsed sidebar, Right does nothing on a button with a menu. In the expanded sidebar, Right expands a row.
- **Workaround:** `openOnRightArrow` in `src/components/nav-strip/nav-strip-menu-button.tsx` passes Right on as Enter. `src/components/nav-tree/account-menu.tsx` uses it too.
- **Kind:** intentional design.
- **Confirmed:** 38.49.0 and 38.50.0, 2026-12-22.
- **Upstream:** none found.
- **Recheck:** "should open the collapsed menu on Right" in `src/components/nav-tree/account-menu.test.tsx`.
- **If changed:** remove `openOnRightArrow` and its two uses.

### Up and Down open a menu from its button

- **Primer:** a closed menu's button opens it on Up and Down, and remembers the key to pick which item gets focus the next time.
- **Without the workaround:** in the collapsed sidebar, a vertical toolbar, Up and Down open a menu instead of moving to the next button.
- **Workaround:** `NavToolbar` in `src/components/nav-strip/nav-toolbar.tsx` handles the arrow keys in the capture phase and stops them before the button sees them.
- **Kind:** intentional design. It suits a button that stands alone.
- **Confirmed:** 38.49.0 and 38.50.0, 2026-12-22.
- **Upstream:** none found.
- **Recheck:** change `onKeyDownCapture` to `onKeyDown`, then run "should move past a menu button with the arrows, open it with Right, and leave with Tab" in `src/components/nav-strip/nav-strip.test.tsx`.
- **If changed:** keep the handler, which moves focus in the toolbar, but use `onKeyDown` and drop `stopPropagation`.

### `AnchoredOverlay` treats every popup as a menu or dialog

- **Primer:** `AnchoredOverlay` traps focus in the popup, marks its button with `aria-haspopup="true"`, and opens on Up and Down.
- **Without the workaround:** in a popup that holds only text, Tab lands on the trap's empty, unnamed `span`. A screen reader announces a menu that isn't there.
- **Workaround:** `InfoPopupButton` in `src/components/info-popup-button.tsx` turns the trap and Primer's focus moves off through props, clears `aria-haspopup`, and replaces the button's key handler.
- **Kind:** intentional design. Primer has no component for a toggletip, a button that shows a short text.
- **Confirmed:** 38.49.0, 2026-12-29.
- **Upstream:** not searched.
- **Recheck:** look for a toggletip in Primer's components.
- **If changed:** build `InfoPopupButton` from it.

### A button's tooltip stays over the popup it opened

- **Primer:** `IconButton` stops its tooltip from opening while its popup is open, but only with `aria-haspopup="true"`, and it never hides a tooltip that already shows.
- **Without the workaround:** focus an info button with Tab and press Enter. The name tooltip covers part of the popup.
- **Workaround:** `InfoPopupButton` wraps its `IconButton` in a `Tooltip` whose text is empty while the popup is open, and gives the button an `aria-label` for that time.
- **Kind:** missing option.
- **Confirmed:** 38.49.0, 2026-12-29, in Chromium and Playwright's WebKit.
- **Upstream:** not searched.
- **Recheck:** remove the `Tooltip`, give the `IconButton` its `aria-label` at all times, then open the popup with Tab and Enter in a browser. No test covers it.
- **If fixed:** remove the `Tooltip` and the switch of `aria-label`.

### The menu anchor overrides `tabIndex`

- **Primer:** `ActionMenu.Anchor` sets `tabIndex={0}` on its button, even when the button has its own value.
- **Without the workaround:** Tab stops at the More actions button of every row, instead of treating the thread list as one stop.
- **Workaround:** `MoreActionsButton` in `src/components/thread-list/row-actions.tsx` sets `tabIndex={-1}` after Primer's props.
- **Kind:** bug. The default is deliberate, but dropping the button's own value is not needed for it.
- **Confirmed:** 38.49.0 and 38.50.0, 2026-12-22.
- **Upstream:** no report of the dropped value found. Open issue [#5477](https://github.com/primer/react/issues/5477) says the default is there so the anchor can take focus. [#2159](https://github.com/primer/react/pull/2159) put the `tabIndex` back in 2022 after its removal broke another product, and says the removal would be tried again.
- **Recheck:** in the menu's anchor, replace `MoreActionsButton` with a plain `IconButton` that has `tabIndex={-1}`, then run "should make the list one tab stop, so Tab from the focused row leaves the list" in `src/components/thread-list/thread-list.test.tsx`.
- **If fixed:** keep the plain `IconButton` and remove `MoreActionsButton`.

### Tree type-ahead takes every printable key

- **Primer:** while a `TreeView` item has focus, type-ahead stops every printable key pressed without Ctrl, Alt, or Cmd, even one that matches no item, such as `/`.
- **Without the workaround:** with focus in the sidebar, `/`, `?`, Shift+S, `n`, and the `g` sequences do nothing.
- **Workaround:** `src/hooks/use-keyboard-shortcuts.ts` handles the navigation actions and Copy link in the capture phase, before the tree sees their keys. The actions on list items, such as Mark as done, are left to run after it on purpose, so their letters stay with the type-ahead, and so does the load new key while there is nothing new to load.
- **Kind:** bug for keys that match no item, and a missing option for the rest.
- **Confirmed:** 38.49.0 and 38.50.0, 2026-12-22.
- **Upstream:** none found.
- **Recheck:** remove `{ capture: true }` from both listener calls, then run the tests for `/`, Shift+S, N, and `?` under "while a tree item has focus and Primer's tree type-ahead takes printable keys" in `src/hooks/use-keyboard-shortcuts.test.tsx`.
- **If fixed:** handle these keys in the bubble phase. Letters that match an item, such as `g`, still need the capture phase unless Primer adds a way to turn type-ahead off.

### Focus entering a tree goes to its current item

- **Primer:** when focus enters a `TreeView` from outside, the tree moves it to the current item with a plain `focus()`, whichever item was asked for.
- **Without the workaround:** the ring the app asked for is lost when focus enters through another item after a mouse click.
- **Workaround:** `navEntry` in `src/hooks/focus-pane.ts` picks the current item first, so the tree has nothing to redirect.
- **Kind:** intentional design.
- **Confirmed:** 38.49.0 and 38.50.0, 2026-12-22.
- **Upstream:** none found.
- **Recheck:** focus a tree item that isn't current from a button outside the tree, and see which item ends up with focus.
- **If changed:** only the comment on `navEntry` goes. The app wants the current item either way.

### `ConfirmationDialog` can't say where focus returns

- **Primer:** `ConfirmationDialog` has no `returnFocusRef`, so it returns focus to whatever had it when the dialog opened.
- **Without the workaround:** in Settings, open Auto-done, choose Delete from a rule's menu, then Cancel. The menu item that had focus is gone, so focus doesn't return to the rule's More actions button.
- **Workaround:** `src/components/settings/auto-done-settings.tsx` builds the confirmation from `Dialog` with `role="alertdialog"` and `returnFocusRef`.
- **Kind:** missing option.
- **Confirmed:** 38.49.0, 2026-12-25.
- **Upstream:** not searched.
- **Recheck:** replace the `Dialog` with `ConfirmationDialog`, then run "should keep the rule and return to its button after Cancel" in `src/components/settings/auto-done-settings.test.tsx`.
- **If fixed:** use `ConfirmationDialog` and pass it the return target.

### A dialog forgets where focus was in strict mode

- **Primer:** `Dialog` records the focused element while it renders, and drops the record once it has restored focus. React's strict mode runs the restore once right after mounting, so the next record is the dialog's own field.
- **Without the workaround:** in the development build, open the command palette and press Esc. Focus is lost.
- **Workaround:** `CommandPalette` in `src/components/command-palette/command-palette.tsx` passes its own `returnFocusRef`.
- **Kind:** bug.
- **Confirmed:** 38.49.0, 2026-12-26.
- **Upstream:** no report found in a search on 2026-12-26.
- **Recheck:** remove `returnFocusRef`, then run "should close on {Escape} and return focus to where it was" in `src/app.test.tsx`.
- **If fixed:** remove the ref.

### `Dialog` covers the focus ring of its scrolling body

- **Primer:** `Dialog` scrolls its body in a wrapper that takes no props. The wrapper takes focus only by Tab, and only once it measures that its content overflows, so it can't be the dialog's initial focus. A ring on the wrapper is partly covered: by the line under the header at the top, and by the scrolled content at the bottom.
- **Without the workaround:** press `?`. The ring around the shortcuts list is cut off at the top and bottom, and the list is two Tab stops.
- **Workaround:** `src/components/dialogs/shortcuts-dialog.module.css` makes the wrapper a frame that doesn't scroll. `Dialog.Body` scrolls inside it and takes focus, and the frame draws the ring over both. The frame also sets Primer's internal `--can-scroll`, which keeps the line above the footer.
- **Kind:** missing option.
- **Confirmed:** 38.49.0, 2026-12-26.
- **Upstream:** no report found in a search on 2026-12-26.
- **Recheck:** remove the rules for `.content`, then press `?` and check that all four sides of the ring are equally thick, and that Tab stops on the list once. No test covers this.
- **If fixed:** remove the rules, and the `tabIndex`, `role`, and label on `Dialog.Body` if the wrapper can take the initial focus.

## Lists and pickers

### `ActionList` has no prop to highlight a row that a field controls

- **Primer:** its highlight for such a row (background, side bar, and outline in forced colors) depends on the internal `data-is-active-descendant` attribute. The `active` prop doesn't draw it on an `option`.
- **Without the workaround:** the arrow keys in the command palette show no highlight.
- **Workaround:** `rowProps` in `src/components/command-palette/command-palette.tsx` sets the attribute.
- **Kind:** missing option.
- **Confirmed:** 38.49.0, 2026-12-26.
- **Upstream:** no report found in a search on 2026-12-26.
- **Recheck:** look for `data-is-active-descendant` in the CSS of `ActionList`, then press Down in the palette. No test covers the look.
- **If fixed:** use the supported prop.

### `SelectPanel` lists chosen values first only behind a flag

- **Primer:** its guidelines ask for the chosen items at the top when the panel opens, and `showSelectedOptionsFirst` is on by default, but nothing moves unless the feature flag `primer_react_select_panel_order_selected_at_top` is on too.
- **Without the workaround:** in Settings, open Auto-done and edit a rule with labels. Its labels are scattered through a long list, so the user has to search for one to uncheck it.
- **Workaround:** `CHOSEN_FIRST` in `src/components/settings/value-picker.tsx` turns the flag on around the panel.
- **Kind:** missing option.
- **Confirmed:** 38.49.0, 2026-12-25.
- **Upstream:** not searched.
- **Recheck:** remove `FeatureFlags`, then run "should list the chosen values first, and not reorder them while the list is open" in `src/components/settings/auto-done-form.test.tsx`.
- **If fixed:** remove `FeatureFlags` and `CHOSEN_FIRST`.

### An open list doesn't follow a button that grows

- **Primer:** `SelectPanel` and `ActionMenu` place the open list again when the page, the list, or the scroll position changes, not when their button changes size.
- **Without the workaround:** in a rule's Label condition, choosing enough labels to fill a second line would grow the button under its open list, which then covers the new line.
- **Workaround:** `ValuePicker` in `src/components/settings/value-picker.tsx` keeps the changes to itself and applies them when the list closes.
- **Kind:** missing option.
- **Confirmed:** 38.49.0, 2026-12-25, by reading the source.
- **Upstream:** not searched.
- **Recheck:** look for the button in the size observers of Primer's `useAnchoredPosition`.
- **If fixed:** choices can apply at once, if that reads better.

## Screen reader names

### A menu item's counter joins its name

- **Primer:** `ActionList.Item` sets `aria-labelledby` to its text plus its trailing visual. An `aria-label` on the item is ignored, because `aria-labelledby` wins.
- **Without the workaround:** a screen reader says "web (3)" for a repository in a collapsed sidebar menu, and "web, 3 unread" for the same repository in the expanded sidebar.
- **Workaround:** `NavStripMenuItem` in `src/components/nav-strip/nav-strip-menu-button.tsx` clears `aria-labelledby` and sets `aria-label`. The results in `src/components/command-palette/command-palette.tsx` do the same, so a thread's name holds its state and leaves out "Jump to", and a suggestion's name says whether it is an owner or a repository.
- **Kind:** missing option.
- **Confirmed:** 38.49.0 and 38.50.0, 2026-12-22.
- **Upstream:** none found.
- **Recheck:** remove only `aria-labelledby={undefined}`, then run "should name a button and a menu item with its unread count" in `src/components/nav-strip/nav-strip.test.tsx`.
- **If fixed:** remove `aria-labelledby={undefined}` and keep `aria-label`.

### `TextInput` describes the field with its leading visual

- **Primer:** adds the leading visual's id to the field's `aria-describedby`, with no way to opt out. `aria-hidden` on the visual's content doesn't help, because Chromium builds the description from it anyway.
- **Without the workaround:** inside a repository, a screen reader reads the command palette's level twice, in the field's name and in its description.
- **Workaround:** `fieldRef` in `src/components/command-palette/command-palette.tsx` removes the attribute.
- **Kind:** missing option.
- **Confirmed:** 38.49.0, 2026-12-26, in Chromium's accessibility tree.
- **Upstream:** not searched.
- **Recheck:** remove the `removeAttribute` call, then run "should add the suggested level on Tab and search inside it" in `src/components/command-palette/command-palette.test.tsx`.
- **If fixed:** use the supported option and remove `fieldRef`.

### A label tooltip replaces the button's name

- **Primer:** a `Tooltip` with `type="label"` points the button's `aria-labelledby` at the tooltip, so the button's own content no longer names it.
- **Without the workaround:** while the sidebar is collapsed, a screen reader hears only the login on the account button, not that an update is waiting.
- **Workaround:** `src/components/nav-tree/account-menu.tsx` uses `type="description"` while an update waits.
- **Kind:** intentional design.
- **Confirmed:** 38.49.0 and 38.50.0, 2026-12-22.
- **Upstream:** none found.
- **Recheck:** set `type="label"`, then run "should name the collapsed menu button by the login and the waiting update" in `src/components/nav-tree/account-menu.test.tsx`.
- **If changed:** use `type="label"` always.

## Layout and appearance

Confirmed by reading the source of 38.49.0 and 38.50.0 on 2026-12-22. Upstream: none found, except where a link is given. To recheck, remove the override and look at the place named in the second column.

| Primer's behavior                                                                                                                        | What the user would see                                                                                            | Workaround, and what to remove                                                                                                                                                                                                                | Kind               |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| An unavailable `ActionList.Item` puts its reason after the trailing visual, which then gets the margin meant for parts that aren't last. | In a row's More actions menu while offline, the unavailable item's key hint sits left of the others.               | The margin rule in `src/components/thread-list/action-menu-items.module.css`.                                                                                                                                                                 | Bug                |
| `BaseStyles` sets the font family, line height, and color, but no font size (checked on 38.49.0 only, 2026-12-27).                       | Text in plain elements, such as the steps in Settings, Replace token, is 16px beside Primer's 14px text.           | `font-size` on `body` in `src/global.css`.                                                                                                                                                                                                    | Intentional design |
| `Button` never gets narrower than its content.                                                                                           | A long login pushes the account button's caret out of a narrow sidebar.                                            | The `.account` rules for `button`, `buttonContent`, and `text` in `src/components/app-shell/app-shell.module.css`.                                                                                                                            | Missing option     |
| `Select` is a native `<select>`, so it opens the system's own menu (checked on 38.49.0 only, 2026-12-25).                                | Theme in Settings and the pickers in the Auto-done rule form open a menu that doesn't match the app's other menus. | `ChoiceMenu` in `src/components/choice-menu.tsx`, built from `ActionMenu`.                                                                                                                                                                    | Intentional design |
| `IssueLabel` stays on one line.                                                                                                          | A label longer than its button in the Auto-done rule form runs past the edge.                                      | `.value` in `src/components/settings/chosen-value.module.css`, and `.panelLabels` in `src/components/conversation/repository-labels.module.css`.                                                                                              | Missing option     |
| `IssueLabel` has near-black fills in dark themes, the same in Dark and Dark dimmed.                                                      | The values of an Auto-done rule look like dark holes in the page, unlike labels on github.com.                     | The dark rules in `src/components/settings/chosen-value.module.css`, which follow the formula of the deprecated `IssueLabelToken`.                                                                                                            | Intentional design |
| `IssueLabel` keeps `fillColor` at full strength in dark themes, and sets it inline (38.49.0, 2026-12-27).                                | Labels in a conversation look much brighter than on github.com in a dark theme.                                    | `RepositoryLabel` in `src/components/conversation/repository-label.tsx` and its CSS module, which follow the formula of the deprecated `IssueLabelToken`.                                                                                     | Intentional design |
| `Label` is an outline with no option for a fill (38.49.0, 2026-12-29).                                                                   | The state pills in the stack box look lighter than on github.com, which fills them.                                | The `.pill` rules in `src/components/conversation/stack-box.module.css`.                                                                                                                                                                      | Missing option     |
| `LabelGroup` ends its panel at the "+N" button, with no option to move or size it (38.49.0, 2026-12-27).                                 | The panel covers the repository name and runs over the thread list.                                                | `RepositoryLabels` in `src/components/conversation/repository-labels.tsx`, built from `AnchoredOverlay`.                                                                                                                                      | Missing option     |
| `AnchoredOverlay` flips to the other side of its button when it would pass the window's edge (38.49.0, 2026-12-27).                      | The label panel runs over the thread list.                                                                         | `placeLabelPanel` in `src/components/conversation/place-label-panel.ts`.                                                                                                                                                                      | Intentional design |
| `TreeView` hides screen reader text with `position: absolute` and leaves containing it to the page.                                      | Focusing a row far down the sidebar scrolls the whole window and leaves a gap at the bottom.                       | `position: relative` on `.navBody` in `src/components/app-shell/app-shell.module.css`, and on `.nav` in `src/components/settings/settings-page.module.css`.                                                                                   | Intentional design |
| `Timeline` draws its line past the last badge, and `clipSidebar` trims only the item's padding.                                          | The line runs on beside a long last item in a conversation.                                                        | The `.timeline` `::before` rules in `src/components/conversation/conversation-timeline.module.css`. `showTrailingConnector` ([#9122](https://github.com/primer/react/pull/9122)), merged but not in 38.50.0, may replace the last-item rules. | Missing option     |
| `Timeline.Break` is tall and painted over the line below it.                                                                             | The line stops at the divider under a merge or close, which github.com's runs through.                             | `.timeline > .timelineBreak` in `conversation-timeline.module.css`.                                                                                                                                                                           | Intentional design |
| `Timeline` badges have `z-index: 1`, and `Timeline` doesn't contain it.                                                                  | Badges can draw above a layer that has no higher `z-index`.                                                        | `isolation: isolate` on `.timeline`, in the same file.                                                                                                                                                                                        | Intentional design |
| `Blankslate` headings are 1rem at `size="small"`, and at every size when the space is narrower than 34rem.                               | A small heading over missing content.                                                                              | `.root .heading` in `src/components/feedback/missing-content.module.css`. Open [#8757](https://github.com/primer/react/pull/8757) removes `size="small"`, which the app uses in three places.                                                 | Intentional design |
| `Blankslate.PrimaryAction` is always green.                                                                                              | Try again would look like the view's main action.                                                                  | A plain `Button` in `src/components/feedback/missing-content.tsx` and `src/components/thread-list/empty-list.tsx`. 38.50.0 adds `Blankslate.DefaultAction`, which may replace it.                                                             | Missing option     |
| `Banner` has no neutral variant.                                                                                                         | A second yellow or red box under a banner that already gives the reason.                                           | `MutedBox` in `src/components/feedback/message-banner.tsx`.                                                                                                                                                                                   | Missing option     |
| `Banner` has no live role.                                                                                                               | Screen readers don't announce a banner that appears.                                                               | `useAnnounceOnShow` ([Screen reader announcements](architecture.md#screen-reader-announcements)). Keep it for messages that aren't banners.                                                                                                   | Intentional design |
| `Link` underlines at rest only with `inline`, and only inside an element with `data-a11y-link-underlines="true"`.                        | Links inside a sentence have no underline until hovered.                                                           | The `variant` prop in `src/components/link.tsx`.                                                                                                                                                                                              | Intentional design |
| `@primer/primitives` 11.10.1 has no color for a mention of the signed-in user, which github.com has.                                     | Mentions of the user don't match github.com.                                                                       | `--color-user-mention-fg` in `src/global.css`.                                                                                                                                                                                                | Missing option     |
| `@primer/primitives` 11.10.1 has syntax colors, but Primer has no rules that apply them to GitHub's code blocks (2026-12-27).            | Code blocks in a conversation are one plain color.                                                                 | The `.pl-*` rules in `conversation-timeline.module.css`.                                                                                                                                                                                      | Missing option     |

### `TextInput.Action` leaves `keybindingHint` out of its types

- **Primer:** passes the prop on to its `IconButton`, which shows the shortcut in the tooltip, but the types don't list it.
- **Without the workaround:** the Clear button in the command palette can't show its shortcut without a type error.
- **Workaround:** `CLEAR_HINT` in `src/components/command-palette/command-palette.tsx` is spread onto the button.
- **Kind:** bug.
- **Confirmed:** 38.49.0, 2026-12-26.
- **Upstream:** not searched.
- **Recheck:** pass `keybindingHint` directly, then run `pnpm typecheck`.
- **If fixed:** pass the prop directly and remove `CLEAR_HINT`.

## Lists

### A `SelectPanel` item's description is typed as text

- **Primer:** an item's `description` is the only slot right beside its name, and its type is `string`. `trailingVisual` sits at the far end of the row.
- **Without the workaround:** the Bot label in the author list of an Auto-done rule can't be passed without a type error.
- **Workaround:** `BOT_LABEL` in `src/components/settings/value-picker.tsx` casts the `Label` to `string`. Primer renders it as any node.
- **Kind:** missing option.
- **Confirmed:** 38.49.0, 2027-01-01.
- **Upstream:** not searched.
- **Recheck:** remove the cast, then run `pnpm typecheck`.
- **If fixed:** pass the `Label` directly.

## Tests only

`src/test/setup.ts` stubs `scrollIntoView` for `TreeView` and the Popover API for `Tooltip`. jsdom lacks both, so the stubs depend on jsdom, not on a Primer fix.
