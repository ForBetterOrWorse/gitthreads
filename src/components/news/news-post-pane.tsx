import { CheckIcon, DotFillIcon, ReadIcon } from '@primer/octicons-react';
import { ActionBar, Heading, Label, Stack } from '@primer/react';
import '@primer/css/dist/markdown.css';
import { useEffect, useState } from 'react';
import { getNewsPostBody, openLink } from '../../ipc/commands';
import type { NewsPost } from '../../ipc/bindings/NewsPost';
import { useNewsStore } from '../../store/news-store';
import { usePreferencesStore } from '../../store/preferences-store';
import { useViewStore } from '../../store/view-store';
import { formatDate } from '../app-shell/format-time';
import { OPENS_BROWSER_ICON } from '../external-button';
import { MissingContent } from '../feedback/missing-content';
import { LinkDelegation } from '../link-delegation';
import { SHORTCUT_KEYS } from '../thread-list/row-actions';
import { newsKind } from './news-kind';
import styles from './news-post-pane.module.css';

function PostBody({ guid }: { guid: string }) {
  const [html, setHtml] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    void getNewsPostBody(guid).then((body) => {
      if (current) {
        setHtml(body);
      }
    });
    return () => {
      current = false;
    };
  }, [guid]);

  if (html === null) {
    return null;
  }
  // The HTML is sanitized in Rust (news/sanitize.rs) before it reaches the webview, as conversation bodies are.
  return (
    <LinkDelegation>
      <div className={`markdown-body ${styles.markdown}`} dangerouslySetInnerHTML={{ __html: html }} />
    </LinkDelegation>
  );
}

function PostHeader({ post }: { post: NewsPost }) {
  const kindVisual = post.kind === null ? null : newsKind(post.source, post.kind);
  const singleKeyShortcuts = usePreferencesStore((state) => state.singleKeyShortcuts);

  return (
    <Stack direction="vertical" gap="condensed" padding="normal" className={styles.header}>
      <Stack direction="horizontal" align="start" gap="normal" className={styles.titleRow}>
        <Heading as="h2" variant="small" className={styles.title}>
          {post.title}
        </Heading>
        <time className={styles.date} dateTime={post.publishedAt}>
          {formatDate(post.publishedAt)}
        </time>
      </Stack>
      <Stack direction="horizontal" align="center" gap="condensed" wrap="wrap" className={styles.meta}>
        {kindVisual === null ? null : (
          <Label variant="secondary" size="large" className={styles.kind} data-tone={kindVisual.tone}>
            <Stack direction="horizontal" align="center" gap="tight">
              <kindVisual.icon className={styles.kindIcon} aria-hidden="true" />
              {post.kind}
            </Stack>
          </Label>
        )}
        {post.labels.length === 0 ? null : <span>{post.labels.join(', ')}</span>}
        <ActionBar aria-label="News post actions" size="small" flush className={styles.actions}>
          <ActionBar.IconButton icon={CheckIcon} aria-label="Mark as done" keybindingHint={singleKeyShortcuts ? SHORTCUT_KEYS.done : undefined} onClick={() => void useNewsStore.getState().markDone([post.guid])} />
          <ActionBar.IconButton
            icon={post.read ? DotFillIcon : ReadIcon}
            aria-label={post.read ? 'Mark as unread' : 'Mark as read'}
            keybindingHint={singleKeyShortcuts ? SHORTCUT_KEYS[post.read ? 'unread' : 'read'] : undefined}
            onClick={() => void useNewsStore.getState().setRead([post.guid], !post.read)}
          />
          <ActionBar.IconButton icon={OPENS_BROWSER_ICON} aria-label="Open on GitHub" keybindingHint={singleKeyShortcuts ? 'o' : undefined} onClick={() => void openLink(post.url)} />
        </ActionBar>
      </Stack>
    </Stack>
  );
}

/** The open post: its header and sanitized body. */
export function NewsPostPane() {
  const openId = useViewStore((state) => state.news.openId);
  const post = useNewsStore((state) => state.posts.find((candidate) => candidate.guid === openId));

  if (post === undefined) {
    return (
      <div className={styles.pane}>
        <div className={styles.empty}>
          <MissingContent title="Select a post to read it" />
        </div>
      </div>
    );
  }
  return (
    <div className={styles.pane}>
      <PostHeader post={post} />
      <div className={styles.body}>
        <PostBody key={post.guid} guid={post.guid} />
      </div>
    </div>
  );
}
