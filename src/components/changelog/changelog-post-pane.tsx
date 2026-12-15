import { DotFillIcon, ReadIcon } from '@primer/octicons-react';
import { Button, Heading, Label, Stack } from '@primer/react';
import '@primer/css/dist/markdown.css';
import { useEffect, useState } from 'react';
import { getChangelogPostBody, openLink } from '../../ipc/commands';
import type { ChangelogPost } from '../../ipc/bindings/ChangelogPost';
import { useChangelogStore } from '../../store/changelog-store';
import { useViewStore } from '../../store/view-store';
import { formatDate } from '../app-shell/format-time';
import { ExternalButton } from '../external-button';
import { MissingContent } from '../feedback/missing-content';
import { LinkDelegation } from '../link-delegation';
import styles from './changelog-post-pane.module.css';

function PostBody({ guid }: { guid: string }) {
  const [html, setHtml] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    void getChangelogPostBody(guid).then((body) => {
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
  // The HTML is sanitized in Rust (changelog/sanitize.rs) before it reaches the webview, as conversation bodies are.
  return (
    <LinkDelegation>
      <div className={`markdown-body ${styles.markdown}`} dangerouslySetInnerHTML={{ __html: html }} />
    </LinkDelegation>
  );
}

function PostHeader({ post }: { post: ChangelogPost }) {
  return (
    <Stack direction="vertical" gap="condensed" padding="normal" className={styles.header}>
      <Heading as="h2" variant="medium">
        {post.title}
      </Heading>
      <Stack direction="horizontal" align="center" gap="condensed" wrap="wrap" className={styles.meta}>
        <span>{formatDate(post.publishedAt)}</span>
        {post.kind === null ? null : <Label variant="secondary">{post.kind}</Label>}
        {post.products.length === 0 ? null : <span>{post.products.join(', ')}</span>}
      </Stack>
      <Stack direction="horizontal" align="center" gap="condensed">
        <Button size="small" leadingVisual={post.read ? DotFillIcon : ReadIcon} onClick={() => void useChangelogStore.getState().setRead([post.guid], !post.read)}>
          {post.read ? 'Mark as unread' : 'Mark as read'}
        </Button>
        <ExternalButton size="small" onClick={() => void openLink(post.url)}>
          Open on GitHub
        </ExternalButton>
      </Stack>
    </Stack>
  );
}

/** The open post: its header and sanitized body. */
export function ChangelogPostPane() {
  const openId = useViewStore((state) => state.changelog.openId);
  const post = useChangelogStore((state) => state.posts.find((candidate) => candidate.guid === openId));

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
