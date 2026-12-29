import { StateLabel } from '@primer/react';
import type { CloseReason } from '../../ipc/bindings/CloseReason';
import type { ConversationKind } from '../../ipc/bindings/ConversationKind';
import type { ConversationState } from '../../ipc/bindings/ConversationState';

const STATE_TEXT = { open: 'Open', closed: 'Closed', merged: 'Merged', draft: 'Draft' } as const;

type SubjectStateLabelProps = {
  kind: ConversationKind;
  state: ConversationState;
  closeReason: CloseReason | null;
  size?: 'small' | 'medium';
};

function stateStatus({ kind, state, closeReason }: SubjectStateLabelProps) {
  if (kind === 'pullRequest') {
    return ({ open: 'pullOpened', closed: 'pullClosed', merged: 'pullMerged', draft: 'draft' } as const)[state];
  }
  if (kind === 'issue') {
    if (state !== 'closed') {
      return state === 'draft' ? 'issueDraft' : 'issueOpened';
    }
    return closeReason === 'completed' ? 'issueClosed' : 'issueClosedNotPlanned';
  }
  return state === 'closed' || state === 'merged' ? 'closed' : 'open';
}

/** GitHub's colored label for the state of an issue, a pull request, or a discussion. */
export function SubjectStateLabel(props: SubjectStateLabelProps) {
  return (
    <StateLabel status={stateStatus(props)} size={props.size}>
      {STATE_TEXT[props.state]}
    </StateLabel>
  );
}
