import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useInboxStore } from '../../store/inbox-store';
import { setAnnouncer } from '../live-region/announce';
import { makeThread } from './conversation-fixtures';
import { NewUpdatesBanner } from './new-updates-banner';

describe('NewUpdatesBanner', () => {
  const messages: string[] = [];

  beforeEach(() => {
    messages.length = 0;
    setAnnouncer((message) => messages.push(message));
    useInboxStore.setState(useInboxStore.getInitialState(), true);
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

  it('should load the held items and move focus to the conversation pane on Load', async () => {
    const user = userEvent.setup();
    const loaded = makeThread({ unread: true });
    useInboxStore.setState({ threads: [makeThread()], incoming: [loaded] });
    render(
      <section id="conversation-pane" tabIndex={-1} aria-label="Conversation">
        <NewUpdatesBanner threadId="t1" shown />
      </section>
    );

    await user.click(screen.getAllByRole('button', { name: 'Load' })[0]);

    expect(useInboxStore.getState().threads).toEqual([loaded]);
    expect(useInboxStore.getState().incoming).toBeNull();
    expect(screen.getByRole('region', { name: 'Conversation' })).toHaveFocus();
  });
});
