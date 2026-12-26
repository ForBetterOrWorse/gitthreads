import { BookmarkFillIcon, BookmarkIcon, CheckIcon, DotFillIcon, ReadIcon } from '@primer/octicons-react';
import type { NewsPost } from '../../ipc/bindings/NewsPost';
import { useNewsStore } from '../../store/news-store';
import { OpenOnGithubButton } from '../external-button';
import { ShortcutIconButton } from '../shortcut-icon-button';
import { SHORTCUT_KEYS } from '../thread-list/row-actions';

type PostActionButtonsProps = {
  post: NewsPost;
  /** Set inside an `ActionBar`, which manages focus. Otherwise the buttons are a list row's, outside the tab order. */
  inActionBar?: boolean;
};

/** A post's actions as icon buttons, in the order a thread shows them. A Done post can't be marked. The caller supplies the container. */
export function PostActionButtons({ post, inActionBar = false }: PostActionButtonsProps) {
  const { markDone, setRead, setBookmarked } = useNewsStore.getState();
  const buttonProps = inActionBar ? { inActionBar } : ({ variant: 'invisible', size: 'small', tabIndex: -1 } as const);
  return (
    <>
      {post.done ? null : (
        <>
          <ShortcutIconButton {...buttonProps} icon={CheckIcon} aria-label="Mark as done" shortcut={SHORTCUT_KEYS.done} onClick={() => void markDone([post.guid])} />
          <ShortcutIconButton
            {...buttonProps}
            icon={post.read ? DotFillIcon : ReadIcon}
            aria-label={post.read ? 'Mark as unread' : 'Mark as read'}
            shortcut={SHORTCUT_KEYS[post.read ? 'unread' : 'read']}
            onClick={() => void setRead([post.guid], !post.read)}
          />
        </>
      )}
      <OpenOnGithubButton {...buttonProps} link={{ url: post.url }} />
      <ShortcutIconButton
        {...buttonProps}
        icon={post.bookmarked ? BookmarkFillIcon : BookmarkIcon}
        aria-label={post.bookmarked ? 'Remove bookmark' : 'Bookmark'}
        shortcut={SHORTCUT_KEYS[post.bookmarked ? 'unbookmark' : 'bookmark']}
        onClick={() => void setBookmarked([post.guid], !post.bookmarked)}
      />
    </>
  );
}
