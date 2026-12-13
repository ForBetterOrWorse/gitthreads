import { BellIcon, BellSlashIcon, BookmarkIcon, CheckIcon, DotFillIcon, KebabHorizontalIcon, LinkExternalIcon, ReadIcon, type Icon } from '@primer/octicons-react';
import { ActionBar, ActionList, ActionMenu, IconButton, Stack } from '@primer/react';
import { KeybindingHint } from '@primer/react/experimental';
import { reasonFor } from '../../inbox/github-availability';
import type { TriageKind } from '../../store/inbox-store';
import { usePreferencesStore } from '../../store/preferences-store';
import { SHORTCUT_KEYS } from './row-actions';
import styles from './bulk-action-bar.module.css';

export type BulkActionKind = Exclude<TriageKind, 'unbookmark'>;

type BulkAction = { kind: BulkActionKind; label: string; icon: Icon };

/** The bar holds the actions used most often, one per state pair. The menu holds their opposites and Bookmark. Every action applies to the whole selection. */
const BAR_ACTIONS: BulkAction[] = [
  { kind: 'done', label: 'Mark as done', icon: CheckIcon },
  { kind: 'read', label: 'Mark as read', icon: ReadIcon },
  { kind: 'unsubscribe', label: 'Unsubscribe', icon: BellSlashIcon },
];

const MENU_ACTIONS: BulkAction[] = [
  { kind: 'unread', label: 'Mark as unread', icon: DotFillIcon },
  { kind: 'subscribe', label: 'Subscribe', icon: BellIcon },
  { kind: 'bookmark', label: 'Bookmark', icon: BookmarkIcon },
];

type BulkActionBarProps = {
  onAction: (kind: BulkActionKind) => void;
  /** Opens every selected thread on GitHub. It works offline, so it ignores `unavailableReason`. */
  onOpen: () => void;
  /** Why GitHub is unavailable (offline or a rate limit), or `null`. Only the actions that need GitHub become unavailable. */
  unavailableReason?: string | null;
};

export function BulkActionBar({ onAction, onOpen, unavailableReason = null }: BulkActionBarProps) {
  const singleKeyShortcuts = usePreferencesStore((state) => state.singleKeyShortcuts);

  return (
    <Stack direction="horizontal" align="center" gap="condensed">
      <ActionBar aria-label="Bulk actions" size="small" flush className={styles.bar}>
        {BAR_ACTIONS.map(({ kind, label, icon }) => {
          const reason = reasonFor(kind, unavailableReason);
          return (
            <ActionBar.IconButton
              key={kind}
              icon={icon}
              aria-label={label}
              description={reason ?? undefined}
              keybindingHint={singleKeyShortcuts ? SHORTCUT_KEYS[kind] : undefined}
              aria-disabled={reason !== null}
              onClick={() => {
                if (reason === null) {
                  onAction(kind);
                }
              }}
            />
          );
        })}
      </ActionBar>
      <ActionMenu>
        <ActionMenu.Anchor>
          <IconButton icon={KebabHorizontalIcon} aria-label="More bulk actions" size="small" variant="invisible" />
        </ActionMenu.Anchor>
        <ActionMenu.Overlay align="end" width="small">
          <ActionList>
            {MENU_ACTIONS.map(({ kind, label, icon: Icon }) => (
              <ActionList.Item key={kind} className={styles.menuItem} inactiveText={reasonFor(kind, unavailableReason) ?? undefined} onSelect={() => onAction(kind)}>
                <ActionList.LeadingVisual>
                  <Icon />
                </ActionList.LeadingVisual>
                {label}
                {singleKeyShortcuts ? (
                  <ActionList.TrailingVisual>
                    <KeybindingHint keys={SHORTCUT_KEYS[kind]} />
                  </ActionList.TrailingVisual>
                ) : null}
              </ActionList.Item>
            ))}
            <ActionList.Item onSelect={onOpen}>
              <ActionList.LeadingVisual>
                <LinkExternalIcon />
              </ActionList.LeadingVisual>
              Open on GitHub
              {singleKeyShortcuts ? (
                <ActionList.TrailingVisual>
                  <KeybindingHint keys="o" />
                </ActionList.TrailingVisual>
              ) : null}
            </ActionList.Item>
          </ActionList>
        </ActionMenu.Overlay>
      </ActionMenu>
    </Stack>
  );
}
