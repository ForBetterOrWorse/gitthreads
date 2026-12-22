import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NewsPost } from '../../ipc/bindings/NewsPost';
import { useNewsStore } from '../../store/news-store';
import { useViewStore } from '../../store/view-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { NewsNav } from './news-nav';
import { NewsList } from './news-list';
import { NewsPostPane } from './news-post-pane';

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

function post(overrides: Partial<NewsPost>): NewsPost {
  return { guid: 'g', source: 'changelog', title: 'A post', url: 'https://github.blog/changelog/a', publishedAt: new Date().toISOString(), kind: 'Improvement', labels: ['Actions'], read: false, ...overrides };
}

const POSTS = [post({ guid: 'a', title: 'Actions runner update', kind: 'Improvement', labels: ['Actions'] }), post({ guid: 'b', title: 'Copilot chat release', kind: 'Release', labels: ['Copilot'] })];

describe('NewsList', () => {
  const setRead = vi.fn();

  beforeEach(() => {
    setRead.mockReset();
    useNewsStore.setState({ posts: POSTS, lastCheck: null, loaded: true, hasUnseen: false });
    useViewStore.setState({ screen: 'news' });
    useViewStore.getState().setNewsScope(null);
    useViewStore.getState().setNewsOpenId(null);
    installTauriMocks({
      set_news_read: (args) => {
        setRead(args);
      },
      get_news_post_body: () => '<p>Body</p>',
    });
  });

  it("should focus the opened post's body when Enter opens a row", async () => {
    const user = userEvent.setup();
    render(
      <>
        <section data-pane="list" tabIndex={-1} aria-label="News posts">
          <NewsList />
        </section>
        <section data-pane="content" tabIndex={-1} aria-label="News post">
          <NewsPostPane />
        </section>
      </>
    );

    act(() => screen.getByRole('row', { name: /Copilot chat release/ }).focus());
    await user.keyboard('{Enter}');
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

    expect(screen.getByRole('region', { name: 'Copilot chat release' })).toHaveFocus();
  });

  it('should open the heading link when its icon is clicked', async () => {
    const user = userEvent.setup();
    const openLink = vi.fn();
    installTauriMocks({
      get_news_post_body: () => '<h2><a href="https://github.com/example#availability">Availability</a></h2>',
      open_link: openLink,
    });
    useViewStore.getState().setNewsOpenId('a');
    render(<NewsPostPane />);

    const link = await screen.findByRole('link', { name: 'Availability' });
    // eslint-disable-next-line testing-library/no-node-access -- the decorative icon is hidden from the accessibility tree.
    const icon = link.querySelector('svg');
    expect(icon).not.toBeNull();
    await user.click(icon!);

    expect(openLink).toHaveBeenCalledWith({ url: 'https://github.com/example#availability' });
  });

  it('should mark an unread post as read when it is opened', async () => {
    const user = userEvent.setup();
    render(<NewsList />);

    await user.click(screen.getByRole('row', { name: /Actions runner update/ }));

    expect(useViewStore.getState().news.openId).toBe('a');
    expect(setRead).toHaveBeenCalledWith({ guids: ['a'], read: true });
    expect(useNewsStore.getState().posts.find((candidate) => candidate.guid === 'a')?.read).toBe(true);
  });

  it('should identify post types through their icons and preserve unfamiliar types', () => {
    useNewsStore.setState({
      posts: [
        post({ guid: 'release', title: 'Release post', kind: 'Release' }),
        post({ guid: 'improvement', title: 'Improvement post', kind: 'Improvement' }),
        post({ guid: 'announcement', title: 'Announcement post', kind: 'Announcement' }),
        post({ guid: 'retired', title: 'Retired post', kind: 'Retired' }),
        post({ guid: 'other', title: 'Other post', kind: 'Other type' }),
      ],
    });
    render(<NewsList />);

    for (const kind of ['Release', 'Improvement', 'Announcement', 'Retired']) {
      const row = screen.getByRole('row', { name: new RegExp(`${kind} post, ${kind}`) });
      expect(within(row).getByRole('img', { name: kind })).toBeInTheDocument();
      expect(within(row).queryByText(kind)).not.toBeInTheDocument();
      expect(within(row).getByText('Actions')).toBeInTheDocument();
    }

    const other = screen.getByRole('row', { name: /Other post, Other type/ });
    expect(within(other).getByText('Other type')).toBeInTheDocument();
    expect(within(other).getByRole('img', { name: 'Other type' })).toBeInTheDocument();
  });

  it('should name the source on each row only while the list mixes sources', () => {
    useNewsStore.setState({ posts: [POSTS[1], post({ guid: 'c', source: 'blog', title: 'Passkeys explained', kind: 'Security', labels: [] })] });
    render(<NewsList />);

    expect(screen.getByRole('row', { name: /Copilot chat release, Release, Changelog, Copilot/ })).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /Passkeys explained, Security, Blog/ })).toBeInTheDocument();

    act(() => useViewStore.getState().setNewsScope({ source: 'blog', kind: 'Security' }));

    expect(screen.getByRole('row', { name: /Passkeys explained, Security/ })).not.toHaveAccessibleName(/Blog/);
  });

  it('should offer to clear a Source filter that hides every post', async () => {
    const user = userEvent.setup();
    useViewStore.getState().setNewsFilters({ sources: ['blog'], readStates: [], labels: [] });
    render(<NewsList />);

    await user.click(screen.getByRole('button', { name: 'Clear filters' }));

    expect(screen.getAllByRole('row', { name: /Changelog/ })).toHaveLength(2);
  });

  it('should list only the selected type, and its count drops once a post is read', async () => {
    const user = userEvent.setup();
    render(
      <>
        <NewsNav />
        <NewsList />
      </>
    );

    await user.click(screen.getByRole('treeitem', { name: 'New releases, 1 unread' }));

    const grid = screen.getByRole('grid');
    expect(within(grid).getAllByRole('row')).toHaveLength(1);
    expect(within(grid).getByRole('row', { name: /Copilot chat release/ })).toBeInTheDocument();

    await user.click(within(grid).getByRole('row', { name: /Copilot chat release/ }));

    expect(screen.getByRole('treeitem', { name: 'New releases' })).toBeInTheDocument();
    expect(screen.getByRole('treeitem', { name: 'All posts, 1 unread' })).toBeInTheDocument();
  });
});
