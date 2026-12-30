import { InfoIcon } from '@primer/octicons-react';
import { ActionBar, Stack } from '@primer/react';
import type { Ref } from 'react';
import type { Conversation } from '../../ipc/bindings/Conversation';
import type { Thread } from '../../ipc/bindings/Thread';
import type { ThreadAttention } from '../../ipc/bindings/ThreadAttention';
import { runTriageAction } from '../../inbox/run-triage-action';
import { useViewStore } from '../../store/view-store';
import { ThreadActionButtons } from '../thread-list/row-actions';
import { Title } from '../title';
import { CiRunTitle } from './ci-run-view';
import { hasDetails } from './details-drawer';
import { SubjectStateLabel } from './subject-state-label';
import { RepositoryLabel } from './repository-label';
import { RepositoryLabels } from './repository-labels';
import styles from './conversation-header.module.css';

type ConversationHeaderProps = {
  /** The list row. The header renders from it before the conversation loads. */
  thread: Thread;
  /** Set when an attention item opened the thread. The actions then act on that item. */
  attention?: ThreadAttention | null;
  conversation: Conversation | null;
  /** Why GitHub is unavailable (offline or a rate limit), or `null`. Only the actions that need GitHub become unavailable. */
  unavailableReason: string | null;
  /** The `id` of the title, so the pane's body can take its name from it. */
  titleId?: string;
  /** The Details button, which gets focus back when the details drawer closes. */
  detailsButtonRef?: Ref<HTMLButtonElement>;
};

/**
 * The state to show. Draft or open comes from the thread, so the header agrees with the row. The saved conversation keeps the
 * state it was fetched with, while a pull request with a check status gets its thread's draft flag updated by polls, without a new
 * notification.
 */
function currentState(thread: Thread, { state }: Conversation): Conversation['state'] {
  if (thread.subjectState === 'open' && (state === 'open' || state === 'draft')) {
    return thread.isDraft ? 'draft' : 'open';
  }
  return state;
}

export function ConversationHeader({ thread, attention = null, conversation, unavailableReason, titleId, detailsButtonRef }: ConversationHeaderProps) {
  const detailsOpen = useViewStore((state) => state.detailsOpen);
  const showsDetails = hasDetails(thread);
  const number = thread.number ?? conversation?.number ?? null;
  const state = conversation ? currentState(thread, conversation) : null;
  const labels = conversation?.labels ?? [];
  const [owner, repoName] = thread.repoFullName.split('/');
  // What the notification is about, for the two kinds whose title alone doesn't identify it.
  const reference = thread.advisoryId ?? thread.deploymentRun;

  return (
    <Stack as="header" justify="center" gap="condensed" padding="normal" className={styles.header}>
      <Stack direction="horizontal" align="center" gap="condensed">
        <Title level="section" as="h2" id={titleId} className={styles.title} title={thread.title}>
          {conversation?.ciRun ? <CiRunTitle title={thread.title} branch={conversation.ciRun.branch} /> : thread.title}
          {number === null ? null : (
            <>
              {' '}
              <span className={styles.number}>{`#${number}`}</span>
            </>
          )}
        </Title>
      </Stack>
      <Stack direction="horizontal" wrap="wrap" align="start" gap="condensed" className={styles.meta}>
        <Stack direction="horizontal" align="start" gap="condensed" className={styles.source}>
          {conversation && state ? <SubjectStateLabel kind={conversation.kind} state={state} closeReason={conversation.closeReason} /> : null}
          <span className={styles.repo}>
            {`${owner}/`}
            <span className={styles.repoName}>{repoName}</span>
            {reference === null ? null : (
              <>
                <span aria-hidden="true"> · </span>
                <span className={styles.reference}>{reference}</span>
              </>
            )}
          </span>
        </Stack>
        <Stack direction="horizontal" wrap="wrap" align="end" gap="condensed" className={labels.length > 0 ? `${styles.end} ${styles.withLabels}` : styles.end}>
          {labels.length > 0 ? (
            <div className={styles.labels}>
              {/* An unseen copy of the first label. Its width decides whether the labels fit beside the repository name. */}
              <span className={labels.length > 1 ? `${styles.firstLabelWidth} ${styles.withMoreButton}` : styles.firstLabelWidth} aria-hidden="true">
                <RepositoryLabel label={labels[0]} />
              </span>
              <RepositoryLabels key={thread.id} labels={labels} />
            </div>
          ) : null}
          <Stack direction="horizontal" wrap="wrap" align="center" justify="end" gap="condensed" className={styles.actions}>
            <ActionBar aria-label="Thread actions" size="small" flush>
              {showsDetails && (
                <>
                  <ActionBar.IconButton ref={detailsButtonRef} icon={InfoIcon} aria-label="Details" aria-expanded={detailsOpen} onClick={() => useViewStore.getState().setDetailsOpen(!detailsOpen)} />
                  {/* Sets the button that shows information apart from those that act on the thread. */}
                  <ActionBar.Divider />
                </>
              )}
              {/* Five buttons in all, so the Details button takes one of the places. */}
              <ThreadActionButtons thread={thread} attention={attention} unavailableReason={unavailableReason} onAction={(kind, key) => runTriageAction(kind, [key])} limit={showsDetails ? 4 : 5} inActionBar />
            </ActionBar>
          </Stack>
        </Stack>
      </Stack>
    </Stack>
  );
}
