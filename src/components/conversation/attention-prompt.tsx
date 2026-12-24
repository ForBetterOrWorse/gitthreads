import { Button, Tooltip } from '@primer/react';
import type { EventCategory } from '../../inbox/home-of';
import { runTriageAction } from '../../inbox/run-triage-action';
import type { Thread } from '../../ipc/bindings/Thread';
import { announce } from '../live-region/announce';
import { PanelPrompt } from './panel-prompt';
import type { AttentionExpansion } from './use-attention-expansion';

const TITLES: Record<EventCategory, string> = {
  mention: 'Showing comments that mention you',
  'team-mention': 'Showing comments that mention your team',
  'review-requested': 'Showing review requests for you',
  'team-review-requested': 'Showing review requests for your team',
  assign: 'Showing assignments to you',
};

const EXPANDED_TITLE = 'Showing all activity in this thread';

type AttentionPromptProps = {
  thread: Thread;
  category: EventCategory;
  expansion: AttentionExpansion;
  /** Why GitHub is unavailable (offline or a rate limit), or `null`. Mark thread as done needs GitHub. */
  unavailableReason: string | null;
};

/**
 * Sits above an attention item's events and says how much of the thread shows. Show all expands every hidden run in place,
 * and Show less collapses them again. The button keeps focus while its label changes, and screen readers do not reliably read a
 * focused button's new name, so the new view is announced. Once the whole thread shows, Mark thread as done marks the thread
 * Done, the same as Mark as done on it in its home list. The header's Mark as done still clears only the item.
 */
export function AttentionPrompt({ thread, category, expansion, unavailableReason }: AttentionPromptProps) {
  const unavailable = unavailableReason !== null;

  function expandAll() {
    expansion.expandAll();
    announce(EXPANDED_TITLE);
  }

  function collapseAll() {
    expansion.collapseAll();
    announce(TITLES[category]);
  }

  function markThreadDone() {
    if (!unavailable) {
      runTriageAction('done', [thread.rowKey]);
    }
  }

  const doneButton = (
    <Button aria-disabled={unavailable} onClick={markThreadDone}>
      Mark thread as done
    </Button>
  );
  const done = unavailable ? <Tooltip text={unavailableReason}>{doneButton}</Tooltip> : doneButton;

  switch (expansion.view) {
    case 'loading':
      return <PanelPrompt title={TITLES[category]} />;
    case 'nothing-hidden':
      return <PanelPrompt title={TITLES[category]} description="This thread has no other activity." actions={done} />;
    case 'collapsed':
      return <PanelPrompt title={TITLES[category]} description="Other activity in this thread is collapsed." actions={<Button onClick={expandAll}>Show all</Button>} />;
    case 'expanded':
      return (
        <PanelPrompt
          title={EXPANDED_TITLE}
          actions={
            <>
              <Button onClick={collapseAll}>Show less</Button>
              {done}
            </>
          }
        />
      );
  }
}
