import { CheckIcon, DotFillIcon, LinkIcon, ReadIcon } from '@primer/octicons-react';
import { ActionBar, Heading, Label, Stack } from '@primer/react';
import '@primer/css/dist/markdown.css';
import { useCallback, useEffect, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { getNewsPostBody } from '../../ipc/commands';
import type { NewsPost } from '../../ipc/bindings/NewsPost';
import { useNewsStore } from '../../store/news-store';
import { useViewStore } from '../../store/view-store';
import { formatDate } from '../app-shell/format-time';
import { OpenOnGithubButton } from '../external-button';
import { MissingContent } from '../feedback/missing-content';
import { LinkDelegation } from '../link-delegation';
import { ShortcutIconButton } from '../shortcut-icon-button';
import { SHORTCUT_KEYS } from '../thread-list/row-actions';
import { newsKind } from './news-kind';
import styles from './news-post-pane.module.css';

function PostBody({ guid }: { guid: string }) {
  const [html, setHtml] = useState<string | null>(null);
  const [headingLinks, setHeadingLinks] = useState<HTMLAnchorElement[]>([]);

  const attachBody = useCallback((element: HTMLDivElement | null) => {
    setHeadingLinks(element ? Array.from(element.querySelectorAll('h1 > a[href], h2 > a[href], h3 > a[href], h4 > a[href], h5 > a[href], h6 > a[href]')) : []);
  }, []);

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
      <div ref={attachBody} className={`markdown-body ${styles.markdown}`} dangerouslySetInnerHTML={{ __html: html }} />
      {headingLinks.map((link, index) => createPortal(<LinkIcon className={styles.headingLinkIcon} verticalAlign="middle" aria-hidden="true" />, link, String(index)))}
    </LinkDelegation>
  );
}

function PostHeader({ post, titleId }: { post: NewsPost; titleId: string }) {
  const kindVisual = post.kind === null ? null : newsKind(post.source, post.kind);

  return (
    <Stack direction="vertical" gap="condensed" padding="normal" className={styles.header}>
      <Stack direction="horizontal" align="start" gap="normal" className={styles.titleRow}>
        <Heading as="h2" variant="small" id={titleId} className={styles.title}>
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
          <ShortcutIconButton inActionBar icon={CheckIcon} aria-label="Mark as done" shortcut={SHORTCUT_KEYS.done} onClick={() => void useNewsStore.getState().markDone([post.guid])} />
          <ShortcutIconButton
            inActionBar
            icon={post.read ? DotFillIcon : ReadIcon}
            aria-label={post.read ? 'Mark as unread' : 'Mark as read'}
            shortcut={SHORTCUT_KEYS[post.read ? 'unread' : 'read']}
            onClick={() => void useNewsStore.getState().setRead([post.guid], !post.read)}
          />
          <OpenOnGithubButton inActionBar link={{ url: post.url }} />
        </ActionBar>
      </Stack>
    </Stack>
  );
}

/** The open post: its header and sanitized body. */
export function NewsPostPane() {
  const openId = useViewStore((state) => state.news.openId);
  const post = useNewsStore((state) => state.posts.find((candidate) => candidate.guid === openId));
  const titleId = useId();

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
      <PostHeader post={post} titleId={titleId} />
      <div className={styles.bodyFrame}>
        {/* eslint-disable-next-line jsx-a11y-x/no-noninteractive-tabindex -- a scrollable region must be focusable (WCAG 2.1.1). */}
        <div role="region" aria-labelledby={titleId} tabIndex={0} data-pane-body className={styles.body}>
          <PostBody key={post.guid} guid={post.guid} />
        </div>
      </div>
    </div>
  );
}
