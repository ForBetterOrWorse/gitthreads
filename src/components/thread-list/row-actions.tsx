import { BellIcon, BellSlashIcon, BookmarkFillIcon, BookmarkIcon, CheckIcon, DotFillIcon, KebabHorizontalIcon, ReadIcon, type Icon } from '@primer/octicons-react';
import { ActionList, ActionMenu, IconButton, Stack, type IconButtonProps } from '@primer/react';
import { forwardRef } from 'react';
import { reasonFor } from '../../inbox/github-availability';
import { itemKey } from '../../inbox/select-items';
import type { Thread } from '../../ipc/bindings/Thread';
import type { ThreadAttention } from '../../ipc/bindings/ThreadAttention';
import type { TriageKind } from '../../store/inbox-store';
import { usePreferencesStore } from '../../store/preferences-store';
import { openItemOnGithub } from '../conversation/open-on-github';
import { OPENS_BROWSER_ICON } from '../external-button';
import { ActionMenuItem, OpenOnGithubMenuItem } from './action-menu-items';

type RowActionsProps = {
  thread: Thread;
  /** Set on an attention item, whose read state is its own. */
  attention?: ThreadAttention | null;
  /** Buttons follow the row's roving tab stop. */
  tabbable: boolean;
  /** Why GitHub is unavailable (offline or a rate limit), or `null`. Only the actions that need GitHub become unavailable. */
  unavailableReason: string | null;
  /** Receives the list item key. */
  onAction: (kind: TriageKind, key: string) => void;
};

export type RowAction = { kind: TriageKind; label: string; icon: Icon };

/** The single-key shortcut for each triage action, in the format Primer's `keybindingHint` takes. */
export const SHORTCUT_KEYS: Record<TriageKind, string> = {
  done: 'e',
  read: 'r',
  unread: 'Shift+R',
  bookmark: 'b',
  unbookmark: 'Shift+B',
  unsubscribe: 'm',
  subscribe: 'Shift+M',
};

/** The triage actions an item offers. Done bookmarked threads offer only the bookmark toggle. An attention item toggles its own read state. */
export function actionsFor(thread: Thread, attention: ThreadAttention | null = null): RowAction[] {
  const bookmark: RowAction = thread.bookmarked ? { kind: 'unbookmark', label: 'Remove bookmark', icon: BookmarkFillIcon } : { kind: 'bookmark', label: 'Bookmark', icon: BookmarkIcon };
  if (thread.isDone) {
    return [bookmark];
  }
  return [
    { kind: 'done', label: 'Mark as done', icon: CheckIcon },
    (attention ? attention.unread : thread.unread) ? { kind: 'read', label: 'Mark as read', icon: ReadIcon } : { kind: 'unread', label: 'Mark as unread', icon: DotFillIcon },
    bookmark,
    thread.unsubscribed ? { kind: 'subscribe', label: 'Subscribe', icon: BellIcon } : { kind: 'unsubscribe', label: 'Unsubscribe', icon: BellSlashIcon },
  ];
}

/**
 * The More actions button. Primer's menu anchor always sets `tabIndex={0}` on its button, which would put every row's button in the
 * tab order. This keeps the row's roving tab stop by applying `tabIndex` after Primer's props.
 */
const MoreActionsButton = forwardRef<HTMLButtonElement, Omit<IconButtonProps, 'icon' | 'aria-label' | 'aria-labelledby'> & { rovingTabIndex: number }>(function MoreActionsButton({ rovingTabIndex, ...props }, ref) {
  return <IconButton {...props} ref={ref} icon={KebabHorizontalIcon} aria-label="More actions" variant="invisible" size="small" tabIndex={rovingTabIndex} />;
});

const IN_MENU: ReadonlySet<TriageKind> = new Set(['subscribe', 'unsubscribe']);

/**
 * At most four buttons fit the row. Subscribe or Unsubscribe and Open on GitHub sit in a More actions menu after the other actions.
 * A done thread offers only its bookmark toggle, so Open on GitHub is a button beside it.
 */
export function RowActions({ thread, attention = null, tabbable, unavailableReason, onAction }: RowActionsProps) {
  const singleKeyShortcuts = usePreferencesStore((state) => state.singleKeyShortcuts);
  const key = itemKey(thread.id, attention?.category);
  const actions = actionsFor(thread, attention);
  const tabIndex = tabbable ? 0 : -1;

  function run(kind: TriageKind, reason: string | null) {
    if (reason === null) {
      onAction(kind, key);
    }
  }

  return (
    <Stack direction="horizontal" align="center" gap="tight">
      {actions
        .filter(({ kind }) => !IN_MENU.has(kind))
        .map(({ kind, label, icon }) => {
          const reason = reasonFor(kind, unavailableReason);
          return (
            <IconButton
              key={kind}
              icon={icon}
              aria-label={label}
              description={reason ?? undefined}
              keybindingHint={singleKeyShortcuts ? SHORTCUT_KEYS[kind] : undefined}
              aria-disabled={reason !== null}
              variant="invisible"
              size="small"
              tabIndex={tabIndex}
              onClick={() => run(kind, reason)}
            />
          );
        })}
      {thread.isDone ? (
        <IconButton icon={OPENS_BROWSER_ICON} aria-label="Open on GitHub" keybindingHint={singleKeyShortcuts ? 'o' : undefined} variant="invisible" size="small" tabIndex={tabIndex} onClick={() => openItemOnGithub(key)} />
      ) : (
        <ActionMenu>
          <ActionMenu.Anchor>
            <MoreActionsButton rovingTabIndex={tabIndex} />
          </ActionMenu.Anchor>
          <ActionMenu.Overlay align="end" width="small">
            <ActionList>
              {actions
                .filter(({ kind }) => IN_MENU.has(kind))
                .map(({ kind, label, icon }) => {
                  const reason = reasonFor(kind, unavailableReason);
                  return <ActionMenuItem key={kind} label={label} icon={icon} shortcut={SHORTCUT_KEYS[kind]} reason={reason} onSelect={() => run(kind, reason)} />;
                })}
              <OpenOnGithubMenuItem onSelect={() => openItemOnGithub(key)} />
            </ActionList>
          </ActionMenu.Overlay>
        </ActionMenu>
      )}
    </Stack>
  );
}
