import { Stack, type StackProps } from '@primer/react';
import { useEffect, useLayoutEffect, useRef, type FocusEvent, type KeyboardEvent, type ReactNode } from 'react';
import { focusWithRing } from '../../hooks/focus-pane';

function itemsOf(toolbar: HTMLElement): HTMLButtonElement[] {
  return [...toolbar.querySelectorAll('button')];
}

/** Leaves one button in the Tab order: `focused` while focus is in the toolbar, else the current one, else the one that had focus last, else the first. */
function setTabStop(toolbar: HTMLElement, focused?: EventTarget | null) {
  const items = itemsOf(toolbar);
  const stop = items.find((item) => item === focused) ?? items.find((item) => item.getAttribute('aria-current') === 'page') ?? items.find((item) => item.tabIndex === 0) ?? items[0];
  for (const item of items) {
    item.tabIndex = item === stop ? 0 : -1;
  }
}

type NavToolbarProps = Pick<StackProps<'div'>, 'align' | 'gap' | 'paddingBlock'> & {
  label: string;
  /** Vertical moves with Up and Down, horizontal with Left and Right. */
  orientation?: 'vertical' | 'horizontal';
  children?: ReactNode;
};

/**
 * A sidebar toolbar whose buttons share one Tab stop. The arrow keys, Home, and End move between them.
 * `orientation` sets the keys only. The children stack vertically either way, because the expanded footer has a line above its row of buttons.
 * Events from a button's open menu reach these handlers too, because React bubbles them out of the menu's portal, so each handler checks that its target is inside the toolbar.
 */
export function NavToolbar({ label, orientation = 'vertical', align = 'center', gap = 'condensed', paddingBlock, children }: NavToolbarProps) {
  const ref = useRef<HTMLDivElement>(null);

  // The buttons and the current one change with any render.
  useLayoutEffect(() => {
    setTabStop(ref.current!, document.activeElement);
  });

  // A child can add or remove its button without rendering the toolbar, as the footer's new notifications button does.
  useEffect(() => {
    const toolbar = ref.current!;
    const observer = new MutationObserver(() => setTabStop(toolbar, document.activeElement));
    observer.observe(toolbar, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  function handleFocus(event: FocusEvent<HTMLDivElement>) {
    if (event.currentTarget.contains(event.target)) {
      setTabStop(event.currentTarget, event.target);
    }
  }

  // Tabbing back in lands on the current button, whichever one had focus last. A toolbar with no current button returns to the last one.
  function handleBlur(event: FocusEvent<HTMLDivElement>) {
    if (!event.currentTarget.contains(event.relatedTarget)) {
      setTabStop(event.currentTarget);
    }
  }

  // Captured and stopped before the button sees them: in a vertical toolbar, Primer's menu button would open its menu on Up or Down, and remember that key for the next time it opens.
  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
      return;
    }
    const items = itemsOf(event.currentTarget);
    const index = items.findIndex((item) => item === event.target);
    // With its menu open, a button that kept focus after a click uses the arrows to enter the menu.
    if (index === -1 || items[index].getAttribute('aria-expanded') === 'true') {
      return;
    }
    const [previous, next] = orientation === 'vertical' ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight'];
    const targets: Record<string, number> = { [previous]: index - 1, [next]: index + 1, Home: 0, End: items.length - 1 };
    if (!(event.key in targets)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    focusWithRing(items[targets[event.key]]);
  }

  return (
    <Stack ref={ref} direction="vertical" align={align} gap={gap} paddingBlock={paddingBlock} role="toolbar" aria-orientation={orientation} aria-label={label} onFocus={handleFocus} onBlur={handleBlur} onKeyDownCapture={handleKeyDown}>
      {children}
    </Stack>
  );
}
