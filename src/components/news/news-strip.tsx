import { ActionList } from '@primer/react';
import { useViewStore } from '../../store/view-store';
import { NavStripButton } from '../nav-strip/nav-strip-button';
import { NavStripMenuButton, NavStripMenuItem } from '../nav-strip/nav-strip-menu-button';
import { NavToolbar } from '../nav-strip/nav-toolbar';
import { newsKind, newsScopeLabel } from './news-kind';
import { ALL_POSTS_ICON, NEWS_SOURCES, useNewsTree } from './news-sources';

/** The collapsed news sidebar: a button for All posts, and one per source with its types or sections in a menu. */
export function NewsStrip() {
  const tree = useNewsTree();
  const scope = useViewStore((state) => state.news.scope);
  return (
    <NavToolbar label="Lists">
      <NavStripButton label={newsScopeLabel(null)} count={tree.unread} icon={ALL_POSTS_ICON} current={scope === null} onClick={() => useViewStore.getState().setNewsScope(null)} />
      {NEWS_SOURCES.filter(({ source }) => tree[source].kinds.length > 0).map(({ source, title, icon }) => {
        const current = scope?.source === source;
        return (
          <NavStripMenuButton key={source} label={title} count={tree[source].unread} icon={icon} current={current}>
            <ActionList.Group>
              {/* Names the group for a screen reader. */}
              <ActionList.GroupHeading>{title}</ActionList.GroupHeading>
              {tree[source].kinds.map(({ kind, unread }) => (
                <NavStripMenuItem key={kind} label={newsKind(source, kind).label} count={unread} selected={current && scope.kind === kind} onSelect={() => useViewStore.getState().setNewsScope({ source, kind })} />
              ))}
            </ActionList.Group>
          </NavStripMenuButton>
        );
      })}
    </NavToolbar>
  );
}
