/** The three panes of a screen, by position: the left one, the list, and the content. A screen marks each with `data-pane`. */
export type Pane = 'navigation' | 'list' | 'content';

const CURRENT_ROW_SELECTOR = '[data-pane="list"] [data-item-key][tabindex="0"]';

function paneElement(pane: Pane): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-pane="${pane}"]`);
}

/**
 * Moves focus somewhere the user did not point at (a key handler, focus after a row leaves) and asks for a focus ring.
 * After a mouse click, WebKit treats the last input as a pointer and draws no ring for script focus, even from a key handler that prevents the key's default.
 */
export function focusWithRing(element: HTMLElement | null | undefined, options?: FocusOptions) {
  element?.focus({ ...options, focusVisible: true });
}

let lastInput: OpenInput = 'key';
document.addEventListener('keydown', () => (lastInput = 'key'), true);
document.addEventListener('pointerdown', () => (lastInput = 'pointer'), true);

/**
 * Moves focus as a side effect of the user's last action, such as to the next row after a click or key removes one.
 * The ring shows only when that action was a key press, because a mouse user did not ask to see where focus went.
 */
export function focusAfterLastInput(element: HTMLElement | null | undefined, options?: FocusOptions) {
  element?.focus({ ...options, focusVisible: lastInput === 'key' });
}

/**
 * Makes every script call to `focus()` draw the ring after a key press, including calls inside Primer, such as when a menu opens, moves, or closes.
 * WebKit otherwise draws none once the user has clicked, and Primer has no option to ask for it. After a click, the browser decides, because it always draws the ring on text fields.
 */
export function showFocusRingAfterKeys() {
  const nativeFocus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function focus(options) {
    nativeFocus.call(this, lastInput === 'key' ? { focusVisible: true, ...options } : options);
  };
}

/**
 * The way into the navigation pane: in the expanded sidebar's tree or the collapsed sidebar's toolbar, the current item, else the item holding the roving `tabindex="0"`.
 * Focusing any other tree item from outside the tree makes Primer's `TreeView` move focus to the current item itself, without a focus ring.
 */
export function navEntry(container: HTMLElement | null): HTMLElement | null | undefined {
  return (
    container?.querySelector<HTMLElement>('[role="treeitem"][aria-current="true"]') ??
    container?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]') ??
    container?.querySelector<HTMLElement>('[role="toolbar"] [aria-current="page"]') ??
    container?.querySelector<HTMLElement>('[role="toolbar"] [tabindex="0"]')
  );
}

/** How an item was opened: by a key (Enter) or by pointing at it (a click). */
export type OpenInput = 'key' | 'pointer';

/**
 * Moves focus to the opened item's content once the render that shows it has run, so the arrow keys and Space scroll it.
 * A click shows no focus ring, because the user already pointed at what they opened.
 */
export function focusOpenedContent(input: OpenInput) {
  requestAnimationFrame(() => focusPane('content', { ring: input === 'key' }));
}

/**
 * Moves focus to a pane, with a focus ring unless `ring` is `false`.
 * The content pane's focus goes to its scrolling body, so the arrow keys and Space scroll it. With nothing open there is no body, so the pane itself takes focus.
 */
export function focusPane(pane: Pane, { ring = true }: { ring?: boolean } = {}) {
  const focus = (element: HTMLElement | null | undefined) => (ring ? focusWithRing(element) : element?.focus());
  if (pane === 'navigation') {
    focus(navEntry(paneElement('navigation')));
  } else if (pane === 'list') {
    focus(document.querySelector<HTMLElement>(CURRENT_ROW_SELECTOR) ?? paneElement('list'));
  } else {
    const content = paneElement('content');
    focus(content?.querySelector<HTMLElement>('[data-pane-body]') ?? content);
  }
}
