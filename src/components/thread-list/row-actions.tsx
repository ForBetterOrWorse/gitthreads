import { BellIcon, BellSlashIcon, BookmarkFillIcon, BookmarkIcon, CheckIcon, DotFillIcon, KebabHorizontalIcon, ReadIcon, type Icon } from '@primer/octicons-react';
import { ActionList, ActionMenu, IconButton, Stack, type IconButtonProps } from '@primer/react';
import { forwardRef } from 'react';
import { reasonFor } from '../../inbox/github-availability';
import { isThreadUnread } from '../../inbox/home-of';
import { itemKey } from '../../inbox/select-items';
import type { Thread } from '../../ipc/bindings/Thread';
import type { ThreadAttention } from '../../ipc/bindings/ThreadAttention';
import type { TriageKind } from '../../store/inbox-store';
import { copyItemLink } from '../conversation/open-on-github';
import { OpenOnGithubButton } from '../external-button';
import { ShortcutIconButton } from '../shortcut-icon-button';
import { ActionMenuItem, CopyLinkMenuItem } from './action-menu-items';

type RowActionsProps = {
  thread: Thread;
  /** Set on an attention item, whose read state is its own. */
  attention?: ThreadAttention | null;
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

/** The triage actions an item offers: `main` goes before Open on GitHub, and `secondary`, used less often, after it. Done bookmarked threads offer only the bookmark toggle. A thread with no subscription to change offers neither Subscribe nor Unsubscribe. An attention item toggles its own read state. */
export function actionsFor(thread: Thread, attention: ThreadAttention | null = null): { main: RowAction[]; secondary: RowAction[] } {
  const bookmark: RowAction = thread.bookmarked ? { kind: 'unbookmark', label: 'Remove bookmark', icon: BookmarkFillIcon } : { kind: 'bookmark', label: 'Bookmark', icon: BookmarkIcon };
  if (thread.isDone) {
    return { main: [], secondary: [bookmark] };
  }
  const subscription: RowAction[] = thread.canUnsubscribe ? [thread.unsubscribed ? { kind: 'subscribe', label: 'Subscribe', icon: BellIcon } : { kind: 'unsubscribe', label: 'Unsubscribe', icon: BellSlashIcon }] : [];
  return {
    main: [{ kind: 'done', label: 'Mark as done', icon: CheckIcon }, (attention ? attention.unread : isThreadUnread(thread)) ? { kind: 'read', label: 'Mark as read', icon: ReadIcon } : { kind: 'unread', label: 'Mark as unread', icon: DotFillIcon }],
    secondary: [...subscription, bookmark],
  };
}

/**
 * The More actions button. Primer's menu anchor always sets `tabIndex={0}` on its button, which would put every row's button in the
 * tab order. Row controls are reached with Left and Right, so this applies `tabIndex={-1}` after Primer's props.
 */
const MoreActionsButton = forwardRef<HTMLButtonElement, Omit<IconButtonProps, 'icon' | 'aria-label' | 'aria-labelledby'>>(function MoreActionsButton(props, ref) {
  return <IconButton {...props} ref={ref} icon={KebabHorizontalIcon} aria-label="More actions" variant="invisible" size="small" tabIndex={-1} />;
});

/**
 * At most four buttons fit the row, so the secondary actions and Copy link sit in a More actions menu.
 * A done thread's only triage action is its bookmark toggle, which is a button because there is room for it.
 */
export function RowActions({ thread, attention = null, unavailableReason, onAction }: RowActionsProps) {
  const key = itemKey(thread, attention?.category);
  const { main, secondary } = actionsFor(thread, attention);

  function run(kind: TriageKind, reason: string | null) {
    if (reason === null) {
      onAction(kind, key);
    }
  }

  function renderButton({ kind, label, icon }: RowAction) {
    const reason = reasonFor(kind, unavailableReason);
    return (
      <ShortcutIconButton key={kind} icon={icon} aria-label={label} description={reason ?? undefined} shortcut={SHORTCUT_KEYS[kind]} aria-disabled={reason !== null} variant="invisible" size="small" tabIndex={-1} onClick={() => run(kind, reason)} />
    );
  }

  return (
    <Stack direction="horizontal" align="center" gap="tight">
      {main.map(renderButton)}
      <OpenOnGithubButton link={{ itemKey: key }} variant="invisible" size="small" tabIndex={-1} />
      {thread.isDone ? (
        secondary.map(renderButton)
      ) : (
        <ActionMenu>
          <ActionMenu.Anchor>
            <MoreActionsButton />
          </ActionMenu.Anchor>
          <ActionMenu.Overlay align="end" width="small">
            <ActionList>
              {secondary.map(({ kind, label, icon }) => {
                const reason = reasonFor(kind, unavailableReason);
                return <ActionMenuItem key={kind} label={label} icon={icon} shortcut={SHORTCUT_KEYS[kind]} reason={reason} onSelect={() => run(kind, reason)} />;
              })}
              <CopyLinkMenuItem onSelect={() => copyItemLink(key)} />
            </ActionList>
          </ActionMenu.Overlay>
        </ActionMenu>
      )}
    </Stack>
  );
}
