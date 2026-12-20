import { focusOpenedContent, type OpenInput } from '../../hooks/focus-pane';
import { useNewsStore } from '../../store/news-store';
import { useViewStore } from '../../store/view-store';

/** Opens a post in the right pane and moves focus to its body. Opening an unread post marks it read. */
export function openPost(guid: string, input: OpenInput) {
  const view = useViewStore.getState();
  view.setNewsOpenId(guid);
  view.setNewsFocusedId(guid);
  focusOpenedContent(input);
  const { posts, setRead } = useNewsStore.getState();
  if (posts.some((post) => post.guid === guid && !post.read)) {
    void setRead([guid], true);
  }
}
