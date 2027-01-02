import { platform } from '@tauri-apps/plugin-os';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NewsPost } from '../../ipc/bindings/NewsPost';
import type { Thread } from '../../ipc/bindings/Thread';
import { useInboxStore } from '../../store/inbox-store';
import { useNewsStore } from '../../store/news-store';
import { usePreferencesStore } from '../../store/preferences-store';
import { useSidebarCollapseStore } from '../../store/sidebar-collapse-store';
import { useViewStore } from '../../store/view-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { NewsList } from '../news/news-list';
import { ThreadList } from '../thread-list/thread-list';
import { FooterUpdates } from './footer-updates';

function thread(id: string, title: string): Thread {
  return {
    id,
    repoFullName: 'acme/web',
    orgLogin: 'acme',
    orgAvatarUrl: '',
    repoName: 'web',
    isPrivate: false,
    subjectType: 'Issue',
    title,
    number: 1,
    reason: 'mention',
    ownerType: 'organization',
    attention: [],
    isAuthor: false,
    advisoryId: null,
    deploymentRun: null,
    isFromViewerPr: false,
    ciOutcome: null,
    rowKey: id,
    notificationIds: [id],
    canUnsubscribe: true,
    failedWorkflows: [],
    workflowsNeedApproval: false,
    openedByBot: false,
    subjectState: null,
    isDraft: false,
    closeReason: null,
    unread: true,
    updatedAt: '2026-06-01T12:00:00Z',
    activityAt: '2026-06-01T12:00:00Z',
    updates: [],
    bookmarked: false,
    reminder: null,
    unsubscribed: false,
    isDone: false,
    newSince: null,
    branchDeletable: false,
    authorLogin: null,
    authorAvatarUrl: null,
    authorAssociation: null,
    checkStatus: null,
  };
}

// jsdom has no layout, so the list's virtualizer reads its viewport size from `clientHeight`.
const originalHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 600 });
});
afterAll(() => {
  if (originalHeight) {
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalHeight);
  }
});

function hold(count: number) {
  const incoming = Array.from({ length: count }, (_, index) => thread(`new-${index}`, `New ${index}`));
  useInboxStore.setState({ incoming });
}

describe('FooterUpdates', () => {
  beforeEach(() => {
    installTauriMocks({});
    useSidebarCollapseStore.setState({ collapsed: false });
    usePreferencesStore.setState({ shortcutKeys: {} });
    useInboxStore.setState({ threads: [thread('old', 'Old')], incoming: null, pending: new Map() });
    useViewStore.setState({ screen: 'inbox', nav: { kind: 'repo', repo: 'acme/web' }, query: 'old', focusedId: null, openId: null, selection: new Set() });
  });

  it('should render nothing while nothing is held', () => {
    render(<FooterUpdates />);

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it.each([
    [1, '1 new notification'],
    [2, '2 new notifications'],
    [10, '10 new notifications'],
    [11, '10+ new notifications'],
  ])('should show %i held items as "%s" and name the button to load them', (count, text) => {
    hold(count);
    render(<FooterUpdates />);

    const button = screen.getByRole('button', { name: `Load ${text}` });
    expect(button).toHaveTextContent(text);
  });

  it('should offer the N key in the tooltip only while the sidebar is collapsed and shortcuts are on', () => {
    hold(11);
    usePreferencesStore.setState({ singleKeyShortcuts: true });
    useSidebarCollapseStore.setState({ collapsed: true });
    render(<FooterUpdates />);

    const button = screen.getByRole('button', { name: /^Load 10\+ new notifications\s*\(n\)$/i });

    act(() => usePreferencesStore.setState({ singleKeyShortcuts: false }));
    expect(button).toHaveAccessibleName('Load 10+ new notifications');

    act(() => {
      usePreferencesStore.setState({ singleKeyShortcuts: true });
      useSidebarCollapseStore.setState({ collapsed: false });
    });
    // A hint left on the tooltip would open an empty one beside the key the button already shows.
    expect(button).toHaveAccessibleDescription('');
    expect(button).toHaveAttribute('aria-keyshortcuts', 'n');
  });

  it.each<[string, 'macos' | 'linux', string | null]>([
    ['Mod+J', 'macos', 'Meta+J'],
    ['Mod+J', 'linux', 'Control+J'],
    ['g j', 'linux', null],
  ])('should give the key %s on %s to assistive technology as %s', (key, os, expected) => {
    vi.mocked(platform).mockReturnValue(os);
    hold(1);
    usePreferencesStore.setState({ singleKeyShortcuts: true, shortcutKeys: { loadNew: key } });
    render(<FooterUpdates />);

    expect(screen.getByRole('button', { name: 'Load 1 new notification' }).getAttribute('aria-keyshortcuts')).toBe(expected);
  });

  it('should show the Inbox with the search cleared and focus the first new row', async () => {
    const user = userEvent.setup();
    useInboxStore.setState({ incoming: [thread('old', 'Old'), thread('new', 'Fresh')] });
    render(
      <>
        <FooterUpdates />
        <section id="thread-list">
          <ThreadList />
        </section>
      </>
    );

    await user.click(screen.getByRole('button', { name: 'Load 1 new notification' }));

    expect(useViewStore.getState().nav).toEqual({ kind: 'inbox' });
    expect(useViewStore.getState().query).toBe('');
    await vi.waitFor(() => expect(screen.getByRole('row', { name: /Fresh/ })).toHaveFocus());
    expect(screen.queryByRole('button', { name: /Load/ })).not.toBeInTheDocument();
  });

  describe('on the news screen', () => {
    function post(guid: string, title: string, source: NewsPost['source'] = 'changelog'): NewsPost {
      return { guid, source, title, url: `https://github.blog/changelog/${guid}`, publishedAt: new Date().toISOString(), kind: null, labels: [], read: false, bookmarked: false, done: false };
    }

    beforeEach(() => {
      installTauriMocks({ mark_news_seen: () => undefined });
      useViewStore.setState({ screen: 'news' });
      useViewStore.getState().setNewsScope({ source: 'changelog', kind: 'Release' });
      useViewStore.getState().setNewsQuery('old');
      useNewsStore.setState({ posts: [post('old', 'Old post')], incoming: null, loaded: true });
    });

    it('should count held posts, not held notifications', () => {
      hold(3);
      useNewsStore.setState({ incoming: [post('fresh', 'Fresh post'), post('old', 'Old post')] });
      render(<FooterUpdates />);

      expect(screen.getByRole('button', { name: 'Load 1 new post' })).toHaveTextContent('1 new post');
    });

    it('should render nothing while only notifications are held', () => {
      hold(3);
      render(<FooterUpdates />);

      expect(screen.queryByRole('button')).not.toBeInTheDocument();
    });

    it('should show All posts with the search cleared and focus the new post', async () => {
      const user = userEvent.setup();
      useNewsStore.setState({ incoming: [post('fresh', 'Fresh post', 'blog'), post('old', 'Old post')] });
      render(
        <>
          <FooterUpdates />
          <section id="news-list">
            <NewsList />
          </section>
        </>
      );

      await user.click(screen.getByRole('button', { name: 'Load 1 new post' }));

      expect(useViewStore.getState().news).toMatchObject({ scope: null, query: '' });
      await vi.waitFor(() => expect(screen.getByRole('row', { name: /Fresh post/ })).toHaveFocus());
      expect(screen.queryByRole('button', { name: /Load/ })).not.toBeInTheDocument();
    });
  });
});
