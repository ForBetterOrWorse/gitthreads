import { ActionBar, Heading, Stack, StateLabel } from '@primer/react';
import type { Conversation } from '../../ipc/bindings/Conversation';
import type { Thread } from '../../ipc/bindings/Thread';
import type { ThreadAttention } from '../../ipc/bindings/ThreadAttention';
import { reasonFor } from '../../inbox/github-availability';
import { itemKey } from '../../inbox/select-items';
import { runTriageAction } from '../../inbox/run-triage-action';
import { OPENS_BROWSER_ICON } from '../external-button';
import { usePreferencesStore } from '../../store/preferences-store';
import { actionsFor, SHORTCUT_KEYS } from '../thread-list/row-actions';
import { CiRunTitle } from './ci-run-view';
import styles from './conversation-header.module.css';
import { openItemOnGithub } from './open-on-github';

type ConversationHeaderProps = {
  /** The list row. The header renders from it before the conversation loads. */
  thread: Thread;
  /** Set when an attention item opened the thread. The actions then act on that item. */
  attention?: ThreadAttention | null;
  conversation: Conversation | null;
  /** Why GitHub is unavailable (offline or a rate limit), or `null`. Only the actions that need GitHub become unavailable. */
  unavailableReason: string | null;
};

type StateStatus = 'issueOpened' | 'issueClosed' | 'issueClosedNotPlanned' | 'pullOpened' | 'pullClosed' | 'pullMerged' | 'draft' | 'open' | 'closed';

const STATE_TEXT = { open: 'Open', closed: 'Closed', merged: 'Merged', draft: 'Draft' } as const;

function stateStatus(conversation: Conversation): StateStatus | null {
  const { kind, state } = conversation;
  if (state === null) {
    return null;
  }
  if (kind === 'pullRequest') {
    return { open: 'pullOpened', closed: 'pullClosed', merged: 'pullMerged', draft: 'draft' }[state] as StateStatus;
  }
  if (kind === 'issue') {
    if (state !== 'closed') {
      return 'issueOpened';
    }
    return conversation.closeReason === 'completed' ? 'issueClosed' : 'issueClosedNotPlanned';
  }
  return state === 'closed' || state === 'merged' ? 'closed' : 'open';
}

export function ConversationHeader({ thread, attention = null, conversation, unavailableReason }: ConversationHeaderProps) {
  const number = thread.number ?? conversation?.number ?? null;
  const status = conversation ? stateStatus(conversation) : null;
  const singleKeyShortcuts = usePreferencesStore((state) => state.singleKeyShortcuts);

  return (
    <Stack as="header" justify="center" gap="condensed" padding="normal" className={styles.header}>
      <Stack direction="horizontal" align="center" gap="condensed">
        <Heading as="h2" variant="small" className={styles.title} title={thread.title}>
          {conversation?.ciRun ? <CiRunTitle title={thread.title} branch={conversation.ciRun.branch} /> : thread.title}
          {number === null ? null : (
            <>
              {' '}
              <span className={styles.number}>{`#${number}`}</span>
            </>
          )}
        </Heading>
      </Stack>
      <Stack direction="horizontal" wrap="wrap" align="center" gap="condensed">
        <div className={styles.meta}>
          {status && conversation?.state ? <StateLabel status={status}>{STATE_TEXT[conversation.state]}</StateLabel> : null}
          <span className={styles.repo}>{thread.repoFullName}</span>
        </div>
        <Stack direction="horizontal" wrap="wrap" align="center" justify="end" gap="condensed" className={styles.actions}>
          <ActionBar aria-label="Thread actions" size="small" flush>
            {actionsFor(thread, attention).map(({ kind, label, icon }) => {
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
                      runTriageAction(kind, [itemKey(thread.id, attention?.category)]);
                    }
                  }}
                />
              );
            })}
            <ActionBar.IconButton icon={OPENS_BROWSER_ICON} aria-label="Open on GitHub" keybindingHint={singleKeyShortcuts ? 'o' : undefined} onClick={() => openItemOnGithub(itemKey(thread.id, attention?.category))} />
          </ActionBar>
        </Stack>
      </Stack>
    </Stack>
  );
}
