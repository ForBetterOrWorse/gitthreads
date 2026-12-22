import { BookIcon, GlobeIcon, type Icon } from '@primer/octicons-react';
import { useMemo } from 'react';
import type { Source } from '../../ipc/bindings/Source';
import { newsTree, type NewsTree } from '../../news/select-posts';
import { useNewsStore } from '../../store/news-store';

// What the expanded sidebar and the collapsed strip both show, so the two never disagree.

/** `allIcon` marks the source's All item, and the source itself where there is no room for its title. */
export const NEWS_SOURCES: readonly { source: Source; title: string; allIcon: Icon }[] = [
  { source: 'changelog', title: 'Changelog', allIcon: GlobeIcon },
  { source: 'blog', title: 'Blog', allIcon: BookIcon },
];

export function useNewsTree(): NewsTree {
  const posts = useNewsStore((state) => state.posts);
  return useMemo(() => newsTree(posts), [posts]);
}
