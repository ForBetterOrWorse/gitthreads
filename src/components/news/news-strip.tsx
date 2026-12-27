import { ActionList } from '@primer/react';
import { mixesSources } from '../../news/select-posts';
import { useViewStore } from '../../store/view-store';
import { NavStripButton } from '../nav-strip/nav-strip-button';
import { NavStripMenuButton, NavStripMenuItem } from '../nav-strip/nav-strip-menu-button';
import { NavToolbar } from '../nav-strip/nav-toolbar';
import { newsKind, newsScopeLabel } from './news-kind';
import { ALL_POSTS_ICON, BOOKMARKED_ICON, NEWS_SOURCES, useNewsTree } from './news-sources';

/** The collapsed news sidebar: a button for All posts, one for Bookmarked while a post is, and one per source with its types or sections in a menu. */
export function NewsStrip() {
  const tree = useNewsTree();
  const scope = useViewStore((state) => state.news.scope);
  return (
    <NavToolbar label="Lists">
      <NavStripButton label={newsScopeLabel(null)} count={tree.unread} icon={ALL_POSTS_ICON} current={scope === null} onClick={() => useViewStore.getState().openNewsList(null)} />
      {tree.hasBookmarks ? <NavStripButton label={newsScopeLabel('bookmarked')} count={tree.bookmarkedUnread} icon={BOOKMARKED_ICON} current={scope === 'bookmarked'} onClick={() => useViewStore.getState().openNewsList('bookmarked')} /> : null}
      {NEWS_SOURCES.filter(({ source }) => tree[source].kinds.length > 0).map(({ source, title, icon }) => {
        const currentKind = !mixesSources(scope) && scope.source === source ? scope.kind : null;
        return (
          <NavStripMenuButton key={source} label={title} count={tree[source].unread} icon={icon} current={currentKind !== null}>
            <ActionList.Group>
              {/* Names the group for a screen reader. */}
              <ActionList.GroupHeading>{title}</ActionList.GroupHeading>
              {tree[source].kinds.map(({ kind, unread }) => (
                <NavStripMenuItem key={kind} label={newsKind(source, kind).label} count={unread} selected={currentKind === kind} onSelect={() => useViewStore.getState().openNewsList({ source, kind })} />
              ))}
            </ActionList.Group>
          </NavStripMenuButton>
        );
      })}
    </NavToolbar>
  );
}
