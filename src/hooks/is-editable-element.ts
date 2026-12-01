const NON_TEXT_INPUT_TYPES = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file', 'range', 'color']);

/** True when the element takes typed text, so single-key shortcuts must leave it alone. */
export function isEditableElement(element: Element | null): boolean {
  if (element === null) {
    return false;
  }
  if (element instanceof HTMLInputElement) {
    return !NON_TEXT_INPUT_TYPES.has(element.type);
  }
  if (element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) {
    return true;
  }
  // jsdom leaves isContentEditable undefined, so coerce it.
  return element instanceof HTMLElement && Boolean(element.isContentEditable);
}
