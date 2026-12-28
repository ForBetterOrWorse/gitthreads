import { AlertIcon, GitMergeIcon, GitPullRequestClosedIcon } from '@primer/octicons-react';
import { BranchName, Button, Tooltip } from '@primer/react';
import { useEffect, useId, useRef, useState } from 'react';
import { clearBudget, deleteBranchStep, readBudget, recordFailure, type RetryKind } from '../../hooks/retry-budget';
import { useIsBefore } from '../../hooks/use-is-before';
import type { Conversation } from '../../ipc/bindings/Conversation';
import type { DeleteBranchError } from '../../ipc/bindings/DeleteBranchError';
import type { DeleteBranchFailure } from '../../ipc/bindings/DeleteBranchFailure';
import { deleteBranch, isDeleteBranchError } from '../../ipc/commands';
import { useInboxStore } from '../../store/inbox-store';
import { useSyncStore } from '../../store/sync-store';
import { ExternalButton } from '../external-button';
import { describeDeleteBranchFailure, type DeleteBranchEntry } from '../feedback/github-errors';
import { CLOSED_TITLE } from './closed-prompt';
import { MERGED_TITLE } from './merged-prompt';
import { PanelPrompt } from './panel-prompt';

type DeleteBranchBannerProps = {
  threadId: string;
  conversation: Conversation | null;
  /** Why GitHub is unavailable (offline or a rate limit), or `null` while deleting works. */
  unavailableReason: string | null;
};

type Phase = { refId: string; step: 'deleting' | 'deleted' };
type Failure = { refId: string; error: DeleteBranchError; entry: DeleteBranchEntry };

const BUDGET_NAME = 'deleteBranch';

function retryKindOf(failure: DeleteBranchFailure): RetryKind {
  if (failure.kind === 'request' && (failure.error.kind === 'offline' || failure.error.kind === 'rateLimited' || failure.error.kind === 'serverError')) {
    return failure.error.kind;
  }
  return 'other';
}

/** After a failure, a retry can't help until the app is back online, GitHub's limit has reset, or the pause after a server error has passed. */
function useRetryBlocked(failure: Failure | null, nextTryAt: number | null): boolean {
  const stillOffline = useSyncStore((state) => state.syncStatus?.state === 'offline');
  const request = failure?.error.failure;
  const offline = request?.kind === 'request' && request.error.kind === 'offline';
  const beforeNextTry = useIsBefore(nextTryAt);
  return (offline && stillOffline) || beforeNextTry;
}

export function DeleteBranchBanner({ threadId, conversation, unavailableReason }: DeleteBranchBannerProps) {
  const branch = conversation?.branch ?? null;
  const [phase, setPhase] = useState<Phase | null>(null);
  const resultRef = useRef<HTMLElement>(null);
  const reasonId = useId();
  const shownRefId = branch?.refId ?? null;
  const step = phase?.refId === shownRefId ? phase.step : null;
  // The budget outlives the pane, so a failure shows again, with its wait, when the thread is reopened.
  const stored = readBudget<Failure>(BUDGET_NAME, threadId, Date.now());
  const shownFailure = step === null && stored?.detail.refId === shownRefId ? stored.detail : null;
  const retryBlocked = useRetryBlocked(shownFailure, stored?.nextTryAt ?? null);

  // The result replaces the Delete branch button, which held focus, so focus moves to it and a screen reader reads it.
  useEffect(() => {
    if (step === 'deleted' || shownFailure) {
      resultRef.current?.focus();
    }
  }, [step, shownFailure]);

  if (!conversation || !branch) {
    return null;
  }
  const { name, refId } = branch;
  const unavailable = unavailableReason !== null;
  const isMerged = conversation.state === 'merged';
  const tile = isMerged ? ({ icon: <GitMergeIcon size={24} />, tone: 'done' } as const) : ({ icon: <GitPullRequestClosedIcon size={24} />, tone: 'neutral' } as const);

  function remove() {
    if (unavailable || retryBlocked || step !== null) {
      return;
    }
    setPhase({ refId, step: 'deleting' });
    deleteBranch(threadId).then(
      () => {
        clearBudget(BUDGET_NAME, threadId);
        setPhase({ refId, step: 'deleted' });
      },
      (reason: unknown) => {
        if (!isDeleteBranchError(reason)) {
          throw reason;
        }
        const now = Date.now();
        const kind = retryKindOf(reason.failure);
        const resumeAt = reason.failure.kind === 'request' && reason.failure.error.kind === 'rateLimited' ? Date.parse(reason.failure.error.resumeAt) : null;
        const failures = (readBudget(BUDGET_NAME, threadId, now)?.failures ?? 0) + 1;
        const wait = deleteBranchStep(kind, failures, resumeAt, now);
        const entry = describeDeleteBranchFailure(reason.failure, wait);
        if (entry !== null) {
          recordFailure(BUDGET_NAME, threadId, () => wait, { refId, error: reason, entry }, now);
        }
        setPhase(null);
        if (entry === null) {
          // A session that ended is answered by the sign-in screen. A thread that is gone is answered by reloading the inbox, which drops its pane.
          if (reason.failure.kind === 'request' && reason.failure.error.kind === 'gone') {
            useInboxStore
              .getState()
              .load()
              .catch(() => undefined);
          }
        }
      }
    );
  }

  const deleteButton = (
    <Button aria-label={`Delete branch ${name}`} aria-disabled={unavailable} loading={step === 'deleting'} onClick={remove}>
      Delete branch
    </Button>
  );

  const retryButton = (
    <Button aria-disabled={unavailable || retryBlocked} aria-describedby={retryBlocked ? reasonId : undefined} onClick={remove}>
      Delete branch
    </Button>
  );

  if (step === 'deleted') {
    return (
      <PanelPrompt
        tile={tile}
        title="Branch deleted"
        description={
          <>
            <BranchName as="span">
              <del>{name}</del>
            </BranchName>{' '}
            was deleted.
          </>
        }
        focus={{ ref: resultRef, label: `Deleted branch ${name}` }}
      />
    );
  }
  if (shownFailure) {
    const { error, entry } = shownFailure;
    const canDeleteAgain = entry.actions.includes('deleteAgain');
    return (
      <PanelPrompt
        tile={{ icon: <AlertIcon size={24} />, tone: 'critical' }}
        title={entry.title}
        description={entry.description}
        descriptionId={reasonId}
        actions={
          <>
            <ExternalButton link={{ url: error.pullRequestUrl }}>Open on GitHub</ExternalButton>
            {/* Until a retry can work, the button stays in place but disabled, and the description beside it says when it will work. */}
            {canDeleteAgain && (unavailable ? <Tooltip text={unavailableReason}>{retryButton}</Tooltip> : retryButton)}
          </>
        }
        focus={{ ref: resultRef, label: entry.title }}
      />
    );
  }
  return (
    <PanelPrompt
      tile={tile}
      title={isMerged ? MERGED_TITLE : CLOSED_TITLE}
      description={
        isMerged ? (
          <>
            You're all set. The <BranchName as="span">{name}</BranchName> branch can be safely deleted.
          </>
        ) : (
          <>
            This pull request is closed, but the <BranchName as="span">{name}</BranchName> branch has unmerged commits.
          </>
        )
      }
      actions={unavailable ? <Tooltip text={unavailableReason}>{deleteButton}</Tooltip> : deleteButton}
    />
  );
}
