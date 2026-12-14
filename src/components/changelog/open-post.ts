import { useChangelogStore } from '../../store/changelog-store';
import { useViewStore } from '../../store/view-store';

/** Opens a post in the right pane. Opening an unread post marks it read. */
export function openPost(guid: string) {
  useViewStore.getState().setChangelogOpenId(guid);
  const { posts, setRead } = useChangelogStore.getState();
  if (posts.some((post) => post.guid === guid && !post.read)) {
    void setRead([guid], true);
  }
}
