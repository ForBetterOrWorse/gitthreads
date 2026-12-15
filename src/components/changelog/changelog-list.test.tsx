import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChangelogPost } from '../../ipc/bindings/ChangelogPost';
import { useChangelogStore } from '../../store/changelog-store';
import { useViewStore } from '../../store/view-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { ChangelogNav } from './changelog-nav';
import { ChangelogList } from './changelog-list';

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

function post(overrides: Partial<ChangelogPost>): ChangelogPost {
  return { guid: 'g', title: 'A post', url: 'https://github.blog/changelog/a', publishedAt: new Date().toISOString(), kind: 'Improvement', products: ['Actions'], read: false, ...overrides };
}

const POSTS = [post({ guid: 'a', title: 'Actions runner update', kind: 'Improvement', products: ['Actions'] }), post({ guid: 'b', title: 'Copilot chat release', kind: 'Release', products: ['Copilot'] })];

describe('ChangelogList', () => {
  const setRead = vi.fn();

  beforeEach(() => {
    setRead.mockReset();
    useChangelogStore.setState({ posts: POSTS, lastCheck: null, loaded: true, hasUnseen: false });
    useViewStore.setState({ screen: 'changelog' });
    useViewStore.getState().setChangelogKind(null);
    useViewStore.getState().setChangelogOpenId(null);
    installTauriMocks({
      set_changelog_read: (args) => {
        setRead(args);
      },
    });
  });

  it('should mark an unread post as read when it is opened', async () => {
    const user = userEvent.setup();
    render(<ChangelogList />);

    await user.click(screen.getByRole('row', { name: /Actions runner update/ }));

    expect(useViewStore.getState().changelog.openId).toBe('a');
    expect(setRead).toHaveBeenCalledWith({ guids: ['a'], read: true });
    expect(useChangelogStore.getState().posts.find((candidate) => candidate.guid === 'a')?.read).toBe(true);
  });

  it('should identify post types through their icons and preserve unfamiliar types', () => {
    useChangelogStore.setState({
      posts: [
        post({ guid: 'release', title: 'Release post', kind: 'Release' }),
        post({ guid: 'improvement', title: 'Improvement post', kind: 'Improvement' }),
        post({ guid: 'announcement', title: 'Announcement post', kind: 'Announcement' }),
        post({ guid: 'retired', title: 'Retired post', kind: 'Retired' }),
        post({ guid: 'other', title: 'Other post', kind: 'Other type' }),
      ],
    });
    render(<ChangelogList />);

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

  it('should list only the selected type, and its count drops once a post is read', async () => {
    const user = userEvent.setup();
    render(
      <>
        <ChangelogNav />
        <ChangelogList />
      </>
    );

    await user.click(screen.getByRole('treeitem', { name: 'New releases, 1 unread' }));

    const grid = screen.getByRole('grid');
    expect(within(grid).getAllByRole('row')).toHaveLength(1);
    expect(within(grid).getByRole('row', { name: /Copilot chat release/ })).toBeInTheDocument();

    await user.click(within(grid).getByRole('row', { name: /Copilot chat release/ }));

    expect(screen.getByRole('treeitem', { name: 'New releases' })).toBeInTheDocument();
    expect(screen.getByRole('treeitem', { name: 'All updates, 1 unread' })).toBeInTheDocument();
  });
});
