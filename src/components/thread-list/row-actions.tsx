import { CopyIcon, KebabHorizontalIcon } from '@primer/octicons-react';
import { ActionList, ActionMenu, IconButton, Stack, type IconButtonProps } from '@primer/react';
import { forwardRef, useRef } from 'react';
import { reasonFor } from '../../inbox/github-availability';
import { itemKey } from '../../inbox/select-items';
import type { Thread } from '../../ipc/bindings/Thread';
import type { ThreadAttention } from '../../ipc/bindings/ThreadAttention';
import type { TriageKind } from '../../store/inbox-store';
import { useViewStore } from '../../store/view-store';
import { copyItemLink, openItemOnGithub } from '../conversation/open-on-github';
import { OpenOnGithubButton } from '../external-button';
import { ShortcutIconButton } from '../shortcut-icon-button';
import { ActionMenuItem, CopyLinkMenuItem, OpenOnGithubMenuItem } from './action-menu-items';
import { splitActions, threadActions, type ThreadAction } from './thread-actions';

type ThreadActionButtonsProps = {
  thread: Thread;
  /** Set on an attention item, whose read state is its own. */
  attention: ThreadAttention | null;
  /** Why GitHub is unavailable (offline or a rate limit), or `null`. Only the actions that need GitHub become unavailable. */
  unavailableReason: string | null;
  /** Receives the list item key. */
  onAction: (kind: TriageKind, key: string) => void;
  /** The most buttons to show, counting More actions. */
  limit: number;
  /** Set inside an `ActionBar`, which manages focus. Otherwise the buttons are a list row's, outside the tab order. */
  inActionBar?: boolean;
};

type RowActionsProps = Pick<ThreadActionButtonsProps, 'thread' | 'unavailableReason' | 'onAction'> & { attention?: ThreadAttention | null };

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

type MoreActionsButtonProps = Omit<IconButtonProps, 'icon' | 'aria-label' | 'aria-labelledby'> & { inActionBar: boolean };

/**
 * The More actions button. Primer's menu anchor always sets `tabIndex={0}` on its button, which would put every row's button in the
 * tab order. Row controls are reached with Left and Right, so outside an `ActionBar` this applies `tabIndex={-1}` after Primer's props.
 */
const MoreActionsButton = forwardRef<HTMLButtonElement, MoreActionsButtonProps>(function MoreActionsButton({ inActionBar, ...props }, ref) {
  return <IconButton {...props} ref={ref} icon={KebabHorizontalIcon} aria-label="More actions" variant="invisible" size="small" tabIndex={inActionBar ? props.tabIndex : -1} />;
});

/**
 * A thread's actions as icon buttons, with those past `limit` in a More actions menu. The caller supplies the container. A list row
 * can't use `ActionBar`: its focus handling conflicts with the row's Left and Right.
 */
export function ThreadActionButtons({ thread, attention, unavailableReason, onAction, limit, inActionBar = false }: ThreadActionButtonsProps) {
  const key = itemKey(thread, attention?.category);
  const { buttons, menu } = splitActions(threadActions(thread, attention), limit);
  const moreActionsRef = useRef<HTMLButtonElement>(null);
  const buttonProps = inActionBar ? { inActionBar } : ({ variant: 'invisible', size: 'small', tabIndex: -1 } as const);

  function run(kind: TriageKind, reason: string | null) {
    if (reason === null) {
      onAction(kind, key);
    }
  }

  /** `opener` gets focus back when the dialog closes. */
  function openReminder(opener: HTMLElement | null) {
    useViewStore.getState().openReminderDialog(key, opener);
  }

  function renderButton(action: ThreadAction) {
    switch (action.type) {
      case 'openOnGithub':
        return <OpenOnGithubButton key={action.type} {...buttonProps} link={{ itemKey: key }} />;
      case 'copyLink':
        return <ShortcutIconButton key={action.type} {...buttonProps} icon={CopyIcon} aria-label="Copy link" shortcut="Mod+Shift+C" onClick={() => copyItemLink(key)} />;
      case 'reminder':
        return <ShortcutIconButton key={action.type} {...buttonProps} icon={action.icon} aria-label={action.label} shortcut="h" onClick={(event) => openReminder(event.currentTarget)} />;
      case 'triage': {
        const { kind, label, icon } = action;
        const reason = reasonFor(kind, unavailableReason);
        return <ShortcutIconButton key={kind} {...buttonProps} icon={icon} aria-label={label} description={reason ?? undefined} shortcut={SHORTCUT_KEYS[kind]} aria-disabled={reason !== null} onClick={() => run(kind, reason)} />;
      }
    }
  }

  function renderMenuItem(action: ThreadAction) {
    switch (action.type) {
      case 'openOnGithub':
        return <OpenOnGithubMenuItem key={action.type} onSelect={() => openItemOnGithub(key)} />;
      case 'copyLink':
        return <CopyLinkMenuItem key={action.type} onSelect={() => copyItemLink(key)} />;
      case 'reminder':
        return <ActionMenuItem key={action.type} label={action.label} icon={action.icon} shortcut="h" onSelect={() => openReminder(moreActionsRef.current)} />;
      case 'triage': {
        const { kind, label, icon } = action;
        const reason = reasonFor(kind, unavailableReason);
        return <ActionMenuItem key={kind} label={label} icon={icon} shortcut={SHORTCUT_KEYS[kind]} reason={reason} onSelect={() => run(kind, reason)} />;
      }
    }
  }

  return (
    <>
      {buttons.map(renderButton)}
      {menu.length > 0 ? (
        <ActionMenu anchorRef={moreActionsRef}>
          <ActionMenu.Anchor>
            <MoreActionsButton inActionBar={inActionBar} />
          </ActionMenu.Anchor>
          <ActionMenu.Overlay align="end" width="small">
            <ActionList>{menu.map(renderMenuItem)}</ActionList>
          </ActionMenu.Overlay>
        </ActionMenu>
      ) : null}
    </>
  );
}

export function RowActions({ attention = null, ...props }: RowActionsProps) {
  return (
    <Stack direction="horizontal" align="center" gap="tight">
      <ThreadActionButtons {...props} attention={attention} limit={4} />
    </Stack>
  );
}
