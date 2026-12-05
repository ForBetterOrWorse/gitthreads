import { AlertIcon, GitMergeIcon, MarkGithubIcon } from '@primer/octicons-react';
import { BranchName, Button, Tooltip } from '@primer/react';
import { useEffect, useId, useReducer, useRef, useState } from 'react';
import type { Conversation } from '../../ipc/bindings/Conversation';
import type { DeleteBranchError } from '../../ipc/bindings/DeleteBranchError';
import { deleteBranch, isDeleteBranchError, openLink } from '../../ipc/commands';
import { useInboxStore } from '../../store/inbox-store';
import { useSyncStore } from '../../store/sync-store';
import { describeDeleteBranchFailure, type DeleteBranchEntry } from '../feedback/github-errors';
import { showOpenFailure } from './open-on-github';
import { PanelPrompt } from './panel-prompt';

type DeleteBranchBannerProps = {
  threadId: string;
  conversation: Conversation | null;
  /** Why deleting is unavailable (offline), or `null` while it works. */
  unavailableReason: string | null;
};

type Phase = { refId: string; step: 'deleting' | 'deleted' };
type Failure = { refId: string; error: DeleteBranchError; entry: DeleteBranchEntry };

/** After an offline or rate-limit failure, a retry can't help until the app is back online or GitHub's limit has reset. */
function useRetryBlocked(error: DeleteBranchError | null): boolean {
  const stillOffline = useSyncStore((state) => state.syncStatus?.state === 'offline');
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  const failure = error?.failure;
  const kind = failure?.kind === 'request' ? failure.error.kind : null;
  const resumeAt = failure?.kind === 'request' && failure.error.kind === 'rateLimited' ? Date.parse(failure.error.resumeAt) : null;
  useEffect(() => {
    if (resumeAt === null || resumeAt <= Date.now()) {
      return;
    }
    const timer = setTimeout(rerender, resumeAt - Date.now());
    return () => clearTimeout(timer);
  }, [resumeAt]);
  return (kind === 'offline' && stillOffline) || (resumeAt !== null && Date.now() < resumeAt);
}

export function DeleteBranchBanner({ threadId, conversation, unavailableReason }: DeleteBranchBannerProps) {
  const branch = conversation?.branch ?? null;
  const [phase, setPhase] = useState<Phase | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const resultRef = useRef<HTMLElement>(null);
  const reasonId = useId();
  const shownRefId = branch?.refId ?? null;
  const step = phase?.refId === shownRefId ? phase.step : null;
  const shownFailure = failure?.refId === shownRefId ? failure : null;
  const retryBlocked = useRetryBlocked(shownFailure?.error ?? null);

  // The result replaces the Delete branch button, which held focus, so focus moves to it and a screen reader reads it.
  useEffect(() => {
    if (step === 'deleted' || shownFailure) {
      resultRef.current?.focus();
    }
  }, [step, shownFailure]);

  if (!branch) {
    return null;
  }
  const { name, refId } = branch;
  const unavailable = unavailableReason !== null;

  function remove() {
    if (unavailable || retryBlocked || step !== null) {
      return;
    }
    setFailure(null);
    setPhase({ refId, step: 'deleting' });
    deleteBranch(threadId).then(
      () => {
        setPhase({ refId, step: 'deleted' });
      },
      (reason: unknown) => {
        if (!isDeleteBranchError(reason)) {
          throw reason;
        }
        setPhase(null);
        const entry = describeDeleteBranchFailure(reason.failure);
        if (entry === null) {
          // A session that ended is answered by the sign-in screen. A thread that is gone is answered by reloading the inbox, which drops its pane.
          if (reason.failure.kind === 'request' && reason.failure.error.kind === 'gone') {
            useInboxStore
              .getState()
              .load()
              .catch(() => undefined);
          }
          return;
        }
        setFailure({ refId, error: reason, entry });
      }
    );
  }

  function viewPullRequest(url: string) {
    openLink(url).catch(() => showOpenFailure(url || null));
  }

  const deleteButton = (
    <Button aria-label={`Delete branch ${name}`} aria-disabled={unavailable} loading={step === 'deleting'} onClick={remove}>
      Delete branch
    </Button>
  );

  if (step === 'deleted') {
    return (
      <PanelPrompt
        tile={{ icon: <GitMergeIcon size={24} />, tone: 'done' }}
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
            <Button leadingVisual={MarkGithubIcon} onClick={() => viewPullRequest(error.pullRequestUrl)}>
              View pull request on GitHub
            </Button>
            {/* Until a retry can work, the button stays in place but disabled, and the description beside it says when it will work. */}
            {canDeleteAgain && (
              <Button aria-disabled={retryBlocked} aria-describedby={retryBlocked ? reasonId : undefined} onClick={remove}>
                Delete branch
              </Button>
            )}
          </>
        }
        focus={{ ref: resultRef, label: entry.title }}
      />
    );
  }
  return (
    <PanelPrompt
      tile={{ icon: <GitMergeIcon size={24} />, tone: 'done' }}
      title="Pull request successfully merged and closed"
      description={
        <>
          You're all set. The <BranchName as="span">{name}</BranchName> branch can be safely deleted.
        </>
      }
      actions={unavailable ? <Tooltip text={unavailableReason}>{deleteButton}</Tooltip> : deleteButton}
    />
  );
}
