function scrollParent(element: HTMLElement): HTMLElement {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === 'auto' || overflowY === 'scroll') {
      return node;
    }
  }
  throw new Error('revealInScrollParent: element has no scrollable ancestor');
}

/**
 * After a section opens below the control the user clicked, scrolls the closest scrollable ancestor just enough to show the bottom of `frame` (the box that holds the section) with the scroller's bottom padding below it. If that is too far, the section's top lands at the top of the view instead, so the start of what opened stays visible.
 *
 * `scrollIntoView` is not used because it scrolls every ancestor, including the app shell's `overflow: hidden` containers, which shifts the whole window up and leaves a gap at the bottom.
 */
export function revealInScrollParent(section: HTMLElement, frame: HTMLElement) {
  const container = scrollParent(section);
  const view = container.getBoundingClientRect();
  // Physical bottom, to match scrollTop and getBoundingClientRect.
  const padding = parseFloat(getComputedStyle(container).paddingBottom);
  const overflow = frame.getBoundingClientRect().bottom + padding - view.bottom;
  if (overflow > 0) {
    container.scrollTop += Math.min(overflow, section.getBoundingClientRect().top - view.top);
  }
}
