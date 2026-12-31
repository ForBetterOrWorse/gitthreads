import { CopyIcon, type Icon } from '@primer/octicons-react';
import { ActionList } from '@primer/react';
import type { ShortcutAction } from '../../keyboard/shortcut-actions';
import { OPENS_BROWSER_ICON } from '../external-button';
import { ShortcutMenuItem } from '../shortcut-menu-item';
import styles from './action-menu-items.module.css';

type MenuItemProps = {
  label: string;
  icon: Icon;
  /** The action whose key the item shows. */
  shortcut: ShortcutAction;
  /** Why the item is unavailable, shown in the item, or `null`. */
  reason?: string | null;
  onSelect: () => void;
};

/** A menu item with its key hint. An unavailable one shows its reason and does not run. */
export function ActionMenuItem({ label, icon: LeadingIcon, shortcut, reason = null, onSelect }: MenuItemProps) {
  return (
    <ShortcutMenuItem className={styles.menuItem} inactiveText={reason ?? undefined} onSelect={onSelect} shortcut={shortcut}>
      <ActionList.LeadingVisual>
        <LeadingIcon />
      </ActionList.LeadingVisual>
      {label}
    </ShortcutMenuItem>
  );
}

/** Opens the item's page in the browser. It works offline and during a rate limit, so it has no unavailable state. */
export function OpenOnGithubMenuItem({ onSelect }: { onSelect: () => void }) {
  return <ActionMenuItem label="Open on GitHub" icon={OPENS_BROWSER_ICON} shortcut="openOnGithub" onSelect={onSelect} />;
}

/** Copies the link Open on GitHub opens. It needs no network, so it has no unavailable state. */
export function CopyLinkMenuItem({ onSelect }: { onSelect: () => void }) {
  return <ActionMenuItem label="Copy link" icon={CopyIcon} shortcut="copyLink" onSelect={onSelect} />;
}
