import { BellIcon, BellSlashIcon, BookmarkFillIcon, BookmarkIcon, CheckIcon, DotFillIcon, ReadIcon, type Icon } from '@primer/octicons-react';
import { IconButton, Stack } from '@primer/react';
import { reasonFor } from '../../inbox/github-availability';
import { itemKey } from '../../inbox/select-items';
import type { Thread } from '../../ipc/bindings/Thread';
import type { ThreadAttention } from '../../ipc/bindings/ThreadAttention';
import type { TriageKind } from '../../store/inbox-store';
import { usePreferencesStore } from '../../store/preferences-store';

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

export function RowActions({ thread, attention = null, tabbable, unavailableReason, onAction }: RowActionsProps) {
  const singleKeyShortcuts = usePreferencesStore((state) => state.singleKeyShortcuts);

  return (
    <Stack direction="horizontal" align="center" gap="tight">
      {actionsFor(thread, attention).map(({ kind, label, icon }) => {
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
            tabIndex={tabbable ? 0 : -1}
            onClick={() => {
              if (reason === null) {
                onAction(kind, itemKey(thread.id, attention?.category));
              }
            }}
          />
        );
      })}
    </Stack>
  );
}
