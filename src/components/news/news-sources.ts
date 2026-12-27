import { BookIcon, BookmarkIcon, GlobeIcon, RssIcon, type Icon } from '@primer/octicons-react';
import { useMemo } from 'react';
import type { Source } from '../../ipc/bindings/Source';
import { newsTree, type NewsTree } from '../../news/select-posts';
import { useNewsStore } from '../../store/news-store';

// What the expanded sidebar and the collapsed strip both show, so the two never disagree.

export const ALL_POSTS_ICON = RssIcon;
export const BOOKMARKED_ICON = BookmarkIcon;

/** `icon` marks the source where there is no room for its title, and in the filter menu. */
export const NEWS_SOURCES: readonly { source: Source; title: string; icon: Icon }[] = [
  { source: 'changelog', title: 'Changelog', icon: GlobeIcon },
  { source: 'blog', title: 'Blog', icon: BookIcon },
];

export function useNewsTree(): NewsTree {
  const posts = useNewsStore((state) => state.posts);
  return useMemo(() => newsTree(posts), [posts]);
}
