import { Button } from '@primer/react';
import { focusPane } from '../../hooks/focus-pane';
import type { EventCategory } from '../../inbox/home-of';
import { homeNav } from '../../inbox/home-of';
import type { Thread } from '../../ipc/bindings/Thread';
import { useViewStore } from '../../store/view-store';
import { PanelPrompt } from './panel-prompt';

const TITLES: Record<EventCategory, string> = {
  mention: 'Showing comments that mention you',
  'team-mention': 'Showing comments that mention your team',
  'review-requested': 'Showing review requests for you',
  assign: 'Showing assignments to you',
};

/** Sits above an attention item's events. View full thread switches the sidebar to the thread's home list and opens the thread there. */
export function AttentionPrompt({ thread, category }: { thread: Thread; category: EventCategory }) {
  function viewFullThread() {
    const view = useViewStore.getState();
    view.setNav(homeNav(thread));
    view.setOpenId(thread.id);
    // The button leaves with the prompt, so focus stays in the pane, which now shows the full thread.
    focusPane('conversation');
  }

  return <PanelPrompt title={TITLES[category]} description="Other activity in this thread is collapsed." actions={<Button onClick={viewFullThread}>View full thread</Button>} />;
}
