import { useNewsStore } from '../../store/news-store';
import { useViewStore } from '../../store/view-store';

/** Opens a post in the right pane. Opening an unread post marks it read. */
export function openPost(guid: string) {
  useViewStore.getState().setNewsOpenId(guid);
  const { posts, setRead } = useNewsStore.getState();
  if (posts.some((post) => post.guid === guid && !post.read)) {
    void setRead([guid], true);
  }
}
