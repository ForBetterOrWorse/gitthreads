import { ActionList } from '@primer/react';
import { useViewStore } from '../../store/view-store';
import { NavStripMenuButton, NavStripMenuItem } from '../nav-strip/nav-strip-menu-button';
import { NavToolbar } from '../nav-strip/nav-toolbar';
import { newsKind, newsScopeLabel } from './news-kind';
import { NEWS_SOURCES, useNewsTree } from './news-sources';

/** The collapsed news sidebar: a button per source, with its All item and types or sections in a menu. */
export function NewsStrip() {
  const tree = useNewsTree();
  const currentSource = useViewStore((state) => state.news.source);
  const currentKind = useViewStore((state) => state.news.kind);
  return (
    <NavToolbar label="Lists">
      {NEWS_SOURCES.map(({ source, title, allIcon }) => {
        const { total, kinds } = tree[source];
        const current = source === currentSource;
        const item = (kind: string | null, label: string, count: number) => (
          <NavStripMenuItem key={kind ?? 'all'} label={label} count={count} selected={current && kind === currentKind} onSelect={() => useViewStore.getState().setNewsScope(source, kind)} />
        );
        return (
          <NavStripMenuButton key={source} label={title} count={total} icon={allIcon} current={current}>
            <ActionList.Group>
              {/* Names the group for a screen reader. */}
              <ActionList.GroupHeading>{title}</ActionList.GroupHeading>
              {item(null, newsScopeLabel(source, null), total)}
              {kinds.map(({ kind, unread }) => item(kind, newsKind(source, kind).label, unread))}
            </ActionList.Group>
          </NavStripMenuButton>
        );
      })}
    </NavToolbar>
  );
}
