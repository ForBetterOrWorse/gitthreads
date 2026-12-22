import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { useInboxStore } from '../../store/inbox-store';
import { usePreferencesStore } from '../../store/preferences-store';
import { useViewStore } from '../../store/view-store';
import { makeThread } from '../conversation/conversation-fixtures';
import { NavStrip } from './nav-strip';

const threads = [makeThread({ repoFullName: 'acme/web', repoName: 'web', unread: true }), makeThread({ id: 't2', repoFullName: 'acme/api', repoName: 'api' })];

function renderStrip() {
  useInboxStore.setState({ threads });
  render(
    <>
      <NavStrip />
      <button type="button">After</button>
    </>
  );
}

const button = (name: string) => screen.getByRole('button', { name });

describe('NavStrip', () => {
  afterEach(() => {
    useInboxStore.setState(useInboxStore.getInitialState(), true);
    useViewStore.setState(useViewStore.getInitialState(), true);
    usePreferencesStore.setState(usePreferencesStore.getInitialState(), true);
  });

  it("should mark a group's button current while one of its repositories is open", () => {
    useViewStore.setState({ nav: { kind: 'repo', repo: 'acme/web' } });
    renderStrip();

    expect(button('Organizations, 1 unread')).toHaveAttribute('aria-current', 'page');
    expect(button('Inbox, 1 unread')).not.toHaveAttribute('aria-current');
  });

  it('should leave out a list that is turned off in Settings', () => {
    usePreferencesStore.setState({ sidebarRows: { 'group:bookmarked': false } });
    renderStrip();

    expect(screen.queryByRole('button', { name: 'Bookmarked' })).not.toBeInTheDocument();
    expect(button('Your PRs')).toBeInTheDocument();
  });

  it('should open the whole Need attention list or one category from its menu', async () => {
    const user = userEvent.setup();
    renderStrip();

    await user.click(button('Need attention'));
    await user.click(await screen.findByRole('menuitemradio', { name: 'Mentioned you' }));
    expect(useViewStore.getState().nav).toEqual({ kind: 'attention', category: 'mention' });
    expect(button('Need attention')).toHaveAttribute('aria-current', 'page');

    await user.click(button('Need attention'));
    expect(await screen.findByRole('menuitemradio', { name: 'Mentioned you' })).toBeChecked();
    await user.click(screen.getByRole('menuitemradio', { name: 'All items' }));
    expect(useViewStore.getState().nav).toEqual({ kind: 'attention' });
  });

  it('should name a button and a menu item with its unread count', async () => {
    const user = userEvent.setup();
    renderStrip();
    act(() => button('Organizations, 1 unread').focus());

    await user.keyboard('{Enter}');

    expect(await screen.findByRole('menuitemradio', { name: 'web, 1 unread' })).toBeInTheDocument();
    expect(screen.getByRole('menuitemradio', { name: 'api' })).toBeInTheDocument();
  });

  it('should move past a menu button with the arrows, open it with Right, and leave with Tab', async () => {
    const user = userEvent.setup();
    renderStrip();

    await user.tab();
    expect(button('Inbox, 1 unread')).toHaveFocus();
    await user.keyboard('{End}');
    expect(button('Organizations, 1 unread')).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(button('Need attention')).toHaveFocus();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();

    await user.keyboard('{ArrowDown}{ArrowRight}');
    await waitFor(() => expect(screen.getByRole('menuitemradio', { name: 'api' })).toHaveFocus());
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitemradio', { name: 'web, 1 unread' })).toHaveFocus();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(button('Organizations, 1 unread')).toHaveFocus());

    // Primer remembers that a click opened the menu, so Right still has to reach an item.
    await user.click(button('Organizations, 1 unread'));
    await user.keyboard('{Escape}{ArrowRight}');
    await waitFor(() => expect(screen.getByRole('menuitemradio', { name: 'api' })).toHaveFocus());
    await user.keyboard('{Escape}');
    await waitFor(() => expect(button('Organizations, 1 unread')).toHaveFocus());

    await user.tab();
    expect(button('After')).toHaveFocus();
    // Coming back lands on the current list's button, whichever one had focus last.
    await user.tab({ shift: true });
    expect(button('Inbox, 1 unread')).toHaveFocus();
  });
});
