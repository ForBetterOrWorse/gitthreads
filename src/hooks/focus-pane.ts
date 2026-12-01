export type Pane = 'navigation' | 'list' | 'conversation';

const NAV_SELECTOR = 'nav[aria-label="Inbox navigation"]';
const CURRENT_ROW_SELECTOR = '#thread-list [data-item-key][tabindex="0"]';

/**
 * Moves focus somewhere the user did not point at (a key handler, focus after a row leaves) and asks for a focus ring.
 * After a mouse click, WebKit treats the last input as a pointer and draws no ring for script focus, even from a key handler that prevents the key's default.
 */
export function focusWithRing(element: HTMLElement | null | undefined, options?: FocusOptions) {
  element?.focus({ ...options, focusVisible: true });
}

/**
 * Focuses the tree item that Primer's `TreeView` treats as the way in: the current item, else the item holding the roving `tabindex="0"`.
 * Focusing any other item from outside the tree makes the tree move focus to the current item itself, without a focus ring.
 */
export function focusTreeEntry(container: HTMLElement | null) {
  const entry = container?.querySelector<HTMLElement>('[role="treeitem"][aria-current="true"]') ?? container?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]');
  focusWithRing(entry);
}

/** Moves focus to a pane. */
export function focusPane(pane: Pane) {
  if (pane === 'navigation') {
    focusTreeEntry(document.querySelector<HTMLElement>(NAV_SELECTOR));
  } else if (pane === 'list') {
    focusWithRing(document.querySelector<HTMLElement>(CURRENT_ROW_SELECTOR) ?? document.getElementById('thread-list'));
  } else {
    focusWithRing(document.getElementById('conversation-pane'));
  }
}
