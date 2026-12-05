import { AlertIcon, GitMergeIcon } from '@primer/octicons-react';
import { BranchName, Button, Tooltip } from '@primer/react';
import { useEffect, useId, useRef, useState } from 'react';
import type { Conversation } from '../../ipc/bindings/Conversation';
import type { DeleteBranchError } from '../../ipc/bindings/DeleteBranchError';
import type { DeleteBranchFailure } from '../../ipc/bindings/DeleteBranchFailure';
import { deleteBranch, isDeleteBranchError, openLink } from '../../ipc/commands';
import { showOpenFailure } from './open-on-github';
import { PanelPrompt } from './panel-prompt';

type DeleteBranchBannerProps = {
  threadId: string;
  conversation: Conversation | null;
  /** Why deleting is unavailable (offline), or `null` while it works. */
  unavailableReason: string | null;
};

function failureText(failure: DeleteBranchFailure): string {
  switch (failure.kind) {
    case 'refused':
      return failure.reason;
    case 'githubDenied':
      return failure.message;
    case 'request':
      switch (failure.error.kind) {
        case 'offline':
          return "You're offline.";
        case 'rateLimited':
          return 'GitHub rate limit reached';
        case 'sessionEnded':
          return 'GitHub rejected the token';
        case 'other':
          return failure.error.message;
        default:
          return 'GitHub returned an error';
      }
  }
}

type Phase = { refId: string; step: 'deleting' | 'deleted' };
type Failure = { refId: string; error: DeleteBranchError };

export function DeleteBranchBanner({ threadId, conversation, unavailableReason }: DeleteBranchBannerProps) {
  const branch = conversation?.branch ?? null;
  const [phase, setPhase] = useState<Phase | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const resultRef = useRef<HTMLElement>(null);
  const reasonId = useId();
  const shownRefId = branch?.refId ?? null;
  const step = phase?.refId === shownRefId ? phase.step : null;
  const error = failure?.refId === shownRefId ? failure.error : null;

  // The result replaces the Delete branch button, which held focus, so focus moves to it and a screen reader reads it.
  useEffect(() => {
    if (step === 'deleted' || error) {
      resultRef.current?.focus();
    }
  }, [step, error]);

  if (!branch) {
    return null;
  }
  const { name, refId } = branch;
  const unavailable = unavailableReason !== null;

  function remove() {
    if (unavailable || step !== null) {
      return;
    }
    setFailure(null);
    setPhase({ refId, step: 'deleting' });
    deleteBranch(threadId).then(
      () => {
        setPhase({ refId, step: 'deleted' });
      },
      (reason: unknown) => {
        const fallback: DeleteBranchError = { failure: { kind: 'refused', reason: 'Something went wrong. Try again later.' }, pullRequestUrl: conversation?.htmlUrl ?? '' };
        setFailure({ refId, error: isDeleteBranchError(reason) ? reason : fallback });
        setPhase(null);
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
  if (error) {
    return (
      <PanelPrompt
        tile={{ icon: <AlertIcon size={24} />, tone: 'critical' }}
        title="Couldn't delete the branch."
        description={failureText(error.failure)}
        descriptionId={reasonId}
        actions={
          <>
            <Button onClick={() => viewPullRequest(error.pullRequestUrl)}>View pull request on GitHub</Button>
            <Button onClick={remove}>Delete branch</Button>
          </>
        }
        focus={{ ref: resultRef, label: "Couldn't delete the branch." }}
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
