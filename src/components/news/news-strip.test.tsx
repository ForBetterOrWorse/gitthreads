import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { NewsPost } from '../../ipc/bindings/NewsPost';
import { useNewsStore } from '../../store/news-store';
import { useViewStore } from '../../store/view-store';
import { NewsStrip } from './news-strip';

const post: NewsPost = { guid: 'b1', source: 'blog', title: 'A post', url: 'https://github.blog/security/b1', publishedAt: new Date().toISOString(), kind: 'Security', labels: [], read: false, bookmarked: false, done: false };

describe('NewsStrip', () => {
  afterEach(() => {
    useNewsStore.setState(useNewsStore.getInitialState(), true);
    useViewStore.setState(useViewStore.getInitialState(), true);
  });

  it('should show the section picked from the Blog menu with the keyboard', async () => {
    const user = userEvent.setup();
    useNewsStore.setState({ posts: [post] });
    useViewStore.getState().setNewsScope(null);
    render(<NewsStrip />);

    await user.tab();
    await user.keyboard('{ArrowDown}{ArrowRight}');
    await waitFor(() => expect(screen.getByRole('menuitemradio', { name: 'Security, 1 unread' })).toHaveFocus());
    await user.keyboard('{Enter}');

    expect(useViewStore.getState().news.scope).toEqual({ source: 'blog', kind: 'Security' });
    expect(screen.getByRole('button', { name: 'Blog, 1 unread' })).toHaveAttribute('aria-current', 'page');
  });
});
