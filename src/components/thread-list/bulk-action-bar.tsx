import { BellIcon, BellSlashIcon, BookmarkIcon, CheckIcon, DotFillIcon, KebabHorizontalIcon, ReadIcon, type Icon } from '@primer/octicons-react';
import { ActionBar, ActionList, ActionMenu, IconButton, Stack } from '@primer/react';
import { reasonFor } from '../../inbox/github-availability';
import type { TriageKind } from '../../store/inbox-store';
import { OPENS_BROWSER_ICON } from '../external-button';
import { ShortcutIconButton } from '../shortcut-icon-button';
import { ActionMenuItem, OpenOnGithubMenuItem } from './action-menu-items';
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
  /** Whether any selected thread has a subscription to change. Without one, Subscribe and Unsubscribe are not offered. */
  canUnsubscribe?: boolean;
  /** Only Done threads can be acted on. They offer Bookmark and Open on GitHub, which fit in the bar without a menu. */
  doneOnly?: boolean;
};

export function BulkActionBar({ onAction, onOpen, unavailableReason = null, canUnsubscribe = true, doneOnly = false }: BulkActionBarProps) {
  if (doneOnly) {
    return (
      <ActionBar aria-label="Bulk actions" size="small" flush className={styles.bar}>
        <ShortcutIconButton inActionBar icon={BookmarkIcon} aria-label="Bookmark" shortcut="bookmark" onClick={() => onAction('bookmark')} />
        <ShortcutIconButton inActionBar icon={OPENS_BROWSER_ICON} aria-label="Open on GitHub" shortcut="openOnGithub" onClick={onOpen} />
      </ActionBar>
    );
  }
  const isOffered = ({ kind }: BulkAction) => canUnsubscribe || (kind !== 'subscribe' && kind !== 'unsubscribe');
  return (
    <Stack direction="horizontal" align="center" gap="condensed">
      <ActionBar aria-label="Bulk actions" size="small" flush className={styles.bar}>
        {BAR_ACTIONS.filter(isOffered).map(({ kind, label, icon }) => {
          const reason = reasonFor(kind, unavailableReason);
          return (
            <ShortcutIconButton
              key={kind}
              inActionBar
              icon={icon}
              aria-label={label}
              description={reason ?? undefined}
              shortcut={kind}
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
            {MENU_ACTIONS.filter(isOffered).map(({ kind, label, icon }) => (
              <ActionMenuItem key={kind} label={label} icon={icon} shortcut={kind} reason={reasonFor(kind, unavailableReason)} onSelect={() => onAction(kind)} />
            ))}
            <OpenOnGithubMenuItem onSelect={onOpen} />
          </ActionList>
        </ActionMenu.Overlay>
      </ActionMenu>
    </Stack>
  );
}
