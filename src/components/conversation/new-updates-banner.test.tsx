import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useInboxStore } from '../../store/inbox-store';
import { useViewStore } from '../../store/view-store';
import { setAnnouncer } from '../live-region/announce';
import { makeThread } from './conversation-fixtures';
import { NewUpdatesBanner } from './new-updates-banner';

describe('NewUpdatesBanner', () => {
  const messages: string[] = [];

  beforeEach(() => {
    messages.length = 0;
    setAnnouncer((message) => messages.push(message));
    useInboxStore.setState(useInboxStore.getInitialState(), true);
    useViewStore.setState({ newUpdatesRefusal: null });
  });

  afterEach(() => {
    setAnnouncer(null);
  });

  it('should show nothing while the thread has no new updates', () => {
    render(<NewUpdatesBanner threadId="t1" shown={false} />);

    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });

  it('should show and announce that the thread has new activity', () => {
    render(<NewUpdatesBanner threadId="t1" shown />);

    expect(screen.getByRole('region', { name: 'This thread has new updates' })).toBeInTheDocument();
    expect(messages).toEqual(['This thread has new updates']);
  });

  describe('after Done or Read on the open thread was refused', () => {
    const REFUSED = "Can't mark as done because this thread has new updates.";
    const held = [makeThread({ unread: true })];

    beforeEach(() => {
      useInboxStore.setState({ threads: [makeThread()], incoming: held, holdId: 2 });
    });

    it('should turn into the warning with Load and announce it', () => {
      useViewStore.setState({ newUpdatesRefusal: { threadId: 't1', holdId: 2, message: REFUSED } });
      render(<NewUpdatesBanner threadId="t1" shown />);

      expect(screen.getByRole('region', { name: 'Action not available' })).toBeInTheDocument();
      expect(screen.getByText(REFUSED, { selector: ':not([aria-live])' })).toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: 'Load' }).length).toBeGreaterThan(0);
      expect(screen.queryByRole('region', { name: 'This thread has new updates' })).not.toBeInTheDocument();
      expect(messages).toContain(REFUSED);
    });

    it('should stay yellow when an action rebuilds the held changes', () => {
      useViewStore.setState({ newUpdatesRefusal: { threadId: 't1', holdId: 2, message: REFUSED } });
      render(<NewUpdatesBanner threadId="t1" shown />);

      act(() => useInboxStore.setState({ incoming: [makeThread({ unread: true, bookmarked: true })] }));

      expect(screen.getByRole('region', { name: 'Action not available' })).toBeInTheDocument();
    });

    it('should stay blue for updates held after the refused ones were shown', () => {
      useViewStore.setState({ newUpdatesRefusal: { threadId: 't1', holdId: 1, message: REFUSED } });
      render(<NewUpdatesBanner threadId="t1" shown />);

      expect(screen.getByRole('region', { name: 'This thread has new updates' })).toBeInTheDocument();
    });
  });

  it('should load the held items and move focus to the conversation pane on Load', async () => {
    const user = userEvent.setup();
    const loaded = makeThread({ unread: true });
    useInboxStore.setState({ threads: [makeThread()], incoming: [loaded] });
    render(
      <section id="conversation-pane" data-pane="content" tabIndex={-1} aria-label="Conversation">
        <NewUpdatesBanner threadId="t1" shown />
      </section>
    );

    await user.click(screen.getAllByRole('button', { name: 'Load' })[0]);

    expect(useInboxStore.getState().threads).toEqual([loaded]);
    expect(useInboxStore.getState().incoming).toBeNull();
    expect(screen.getByRole('region', { name: 'Conversation' })).toHaveFocus();
  });
});
