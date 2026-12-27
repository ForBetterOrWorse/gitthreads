import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import type { NewsPost } from '../../ipc/bindings/NewsPost';
import { useNewsStore } from '../../store/news-store';
import { useSidebarExpansionStore } from '../../store/sidebar-expansion-store';
import { useViewStore } from '../../store/view-store';
import { NewsNav } from './news-nav';

function post(overrides: Partial<NewsPost>): NewsPost {
  return { guid: 'g', source: 'changelog', title: 'A post', url: 'https://github.blog/changelog/a', publishedAt: new Date().toISOString(), kind: 'Improvement', labels: ['Actions'], read: false, bookmarked: false, done: false, ...overrides };
}

const POSTS = [post({ guid: 'c1', kind: 'Release' }), post({ guid: 'b1', source: 'blog', url: 'https://github.blog/security/b1', kind: 'Security', labels: [] })];

describe('NewsNav', () => {
  beforeEach(() => {
    useNewsStore.setState({ posts: POSTS, lastCheck: null, loaded: true, hasUnseen: false });
    useViewStore.getState().setNewsScope(null);
    useSidebarExpansionStore.setState({ expansion: {} });
  });

  it("should move from Changelog's items into Blog's with the arrow keys alone", async () => {
    const user = userEvent.setup();
    render(<NewsNav />);
    act(() => screen.getByRole('treeitem', { name: 'New releases, 1 unread' }).focus());

    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('treeitem', { name: 'Blog' })).toHaveFocus();

    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('treeitem', { name: 'Security, 1 unread' })).toHaveFocus();
  });

  it('should expand a collapsed source when one of its lists is selected', () => {
    render(<NewsNav />);
    const blog = screen.getByRole('treeitem', { name: 'Blog' });
    act(() => useSidebarExpansionStore.getState().setNavParentExpanded('section:blog', false));
    expect(blog).toHaveAttribute('aria-expanded', 'false');

    act(() => useViewStore.getState().setNewsScope({ source: 'blog', kind: 'Security' }));

    expect(blog).toHaveAttribute('aria-expanded', 'true');
  });
});
