import type { Icon } from '@primer/octicons-react';
import { ActionList } from '@primer/react';
import { KeybindingHint } from '@primer/react/experimental';
import { usePreferencesStore } from '../../store/preferences-store';
import { OPENS_BROWSER_ICON } from '../external-button';
import styles from './action-menu-items.module.css';

type MenuItemProps = {
  label: string;
  icon: Icon;
  /** The key hint shown while single-key shortcuts are on. */
  shortcut: string;
  /** Why the item is unavailable, shown in the item, or `null`. */
  reason?: string | null;
  onSelect: () => void;
};

/** A menu item with its key hint. An unavailable one shows its reason and does not run. */
export function ActionMenuItem({ label, icon: LeadingIcon, shortcut, reason = null, onSelect }: MenuItemProps) {
  const singleKeyShortcuts = usePreferencesStore((state) => state.singleKeyShortcuts);

  return (
    <ActionList.Item className={styles.menuItem} inactiveText={reason ?? undefined} onSelect={onSelect}>
      <ActionList.LeadingVisual>
        <LeadingIcon />
      </ActionList.LeadingVisual>
      {label}
      {singleKeyShortcuts ? (
        <ActionList.TrailingVisual>
          <KeybindingHint keys={shortcut} />
        </ActionList.TrailingVisual>
      ) : null}
    </ActionList.Item>
  );
}

/** Opens the item's page in the browser. It works offline and during a rate limit, so it has no unavailable state. */
export function OpenOnGithubMenuItem({ onSelect }: { onSelect: () => void }) {
  return <ActionMenuItem label="Open on GitHub" icon={OPENS_BROWSER_ICON} shortcut="o" onSelect={onSelect} />;
}
