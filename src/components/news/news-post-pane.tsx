import { LinkIcon } from '@primer/octicons-react';
import { ActionBar, Label, Stack } from '@primer/react';
import '@primer/css/dist/markdown.css';
import { useCallback, useEffect, useId, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { getNewsPostBody } from '../../ipc/commands';
import type { NewsPost } from '../../ipc/bindings/NewsPost';
import { useNewsStore } from '../../store/news-store';
import { useRestoredContentScroll } from '../../store/restore-store';
import { useViewStore } from '../../store/view-store';
import { formatDate } from '../app-shell/format-time';
import { MissingContent } from '../feedback/missing-content';
import { LinkDelegation } from '../link-delegation';
import { SanitizedHtml } from '../sanitized-html';
import { ScrollContent } from '../scroll-content/scroll-content';
import { Title } from '../title';
import { newsKind } from './news-kind';
import styles from './news-post-pane.module.css';
import { PostActionButtons } from './post-action-buttons';

function PostBody({ guid, scrollerRef }: { guid: string; scrollerRef: RefObject<HTMLDivElement | null> }) {
  const [html, setHtml] = useState<string | null>(null);
  // Set when the read ends, also without a body.
  const [settled, setSettled] = useState(false);
  useRestoredContentScroll(settled, scrollerRef);
  const [headingLinks, setHeadingLinks] = useState<HTMLAnchorElement[]>([]);

  const attachBody = useCallback((element: HTMLDivElement | null) => {
    setHeadingLinks(element ? Array.from(element.querySelectorAll('h1 > a[href], h2 > a[href], h3 > a[href], h4 > a[href], h5 > a[href], h6 > a[href]')) : []);
  }, []);

  useEffect(() => {
    let current = true;
    void getNewsPostBody(guid)
      .then((body) => {
        if (current) {
          setHtml(body);
        }
      })
      .finally(() => {
        if (current) {
          setSettled(true);
        }
      });
    return () => {
      current = false;
    };
  }, [guid]);

  if (html === null) {
    return null;
  }
  return (
    <LinkDelegation>
      <SanitizedHtml ref={attachBody} className={`markdown-body ${styles.markdown}`} html={html} />
      {headingLinks.map((link, index) => createPortal(<LinkIcon className={styles.headingLinkIcon} verticalAlign="middle" aria-hidden="true" />, link, String(index)))}
    </LinkDelegation>
  );
}

function PostHeader({ post, titleId }: { post: NewsPost; titleId: string }) {
  const kindVisual = post.kind === null ? null : newsKind(post.source, post.kind);

  return (
    <Stack direction="vertical" gap="condensed" padding="normal" className={styles.header}>
      <Stack direction="horizontal" align="start" gap="normal" className={styles.titleRow}>
        <Title level="section" as="h2" id={titleId} className={styles.title}>
          {post.title}
        </Title>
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
          <PostActionButtons post={post} inActionBar />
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
  const bodyRef = useRef<HTMLDivElement>(null);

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
        <div ref={bodyRef} role="region" aria-labelledby={titleId} tabIndex={0} data-pane-body className={styles.body}>
          <ScrollContent contentKey={post.guid}>
            <PostBody key={post.guid} guid={post.guid} scrollerRef={bodyRef} />
          </ScrollContent>
        </div>
      </div>
    </div>
  );
}
