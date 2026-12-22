import { ActionList, ActionMenu, CounterLabel } from '@primer/react';
import type { KeyboardEvent, ReactNode } from 'react';
import { NavStripButton, type NavStripButtonProps } from './nav-strip-button';
import { unreadName } from './unread-name';

/**
 * Opens a menu on Right, for a menu button in a vertical `NavToolbar`.
 * Primer opens a menu on Right only for submenus, and picks what to focus from the last Enter, Space, Up, Down, or click on the button.
 * So Right is passed on as Enter, which opens the menu the way Primer expects, with focus on the first item.
 */
export function openOnRightArrow(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.key !== 'ArrowRight' || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.currentTarget.getAttribute('aria-expanded') === 'true') {
    return;
  }
  event.preventDefault();
  event.currentTarget.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
}

/** A `NavToolbar` button that opens a menu to its side. `children` are the menu's groups of `NavStripMenuItem`, one of which can be selected. */
export function NavStripMenuButton({ children, ...button }: Pick<NavStripButtonProps, 'label' | 'count' | 'icon' | 'current'> & { children: ReactNode }) {
  return (
    <ActionMenu>
      <ActionMenu.Anchor>
        <NavStripButton {...button} onKeyDown={openOnRightArrow} />
      </ActionMenu.Anchor>
      <ActionMenu.Overlay side="outside-right" align="start" width="medium" maxHeight="xlarge" overflow="auto" displayInViewport>
        <ActionList selectionVariant="single">{children}</ActionList>
      </ActionMenu.Overlay>
    </ActionMenu>
  );
}

export function NavStripMenuItem({ label, count, selected, onSelect }: { label: string; count: number; selected: boolean; onSelect: () => void }) {
  return (
    // Primer would name the item by its text and counter, "web (3)", so it gets the same name as a sidebar row instead.
    <ActionList.Item selected={selected} onSelect={onSelect} aria-labelledby={undefined} aria-label={unreadName(label, count)}>
      {label}
      {count > 0 ? (
        <ActionList.TrailingVisual>
          <CounterLabel>{count}</CounterLabel>
        </ActionList.TrailingVisual>
      ) : null}
    </ActionList.Item>
  );
}
