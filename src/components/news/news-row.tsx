import { CheckIcon, DotFillIcon, ReadIcon } from '@primer/octicons-react';
import { Label, Stack } from '@primer/react';
import type { KeyboardEvent } from 'react';
import type { NewsPost } from '../../ipc/bindings/NewsPost';
import { OpenOnGithubButton } from '../external-button';
import { ShortcutIconButton } from '../shortcut-icon-button';
import { SHORTCUT_KEYS } from '../thread-list/row-actions';
import { formatRelative } from '../thread-list/list-metrics';
import { ListRow, type RowLayout } from '../thread-list/list-row';
import styles from '../thread-list/list-row.module.css';
import { newsKind, isKnownNewsKind } from './news-kind';
import { NEWS_SOURCES } from './news-sources';

type NewsRowProps = {
  post: NewsPost;
  /** Tags the row with its source, for a list that mixes them. */
  showSource: boolean;
  /** Zero-based position, exposed as `aria-rowindex`. */
  index: number;
  /** Vertical position in pixels, applied through the `--row-offset` custom property. */
  offset: number;
  open: boolean;
  /** The one row in the tab order. */
  tabbable: boolean;
  selected: boolean;
  /** `range` is true when Shift was held for the click. */
  onToggleSelect: (guid: string, range: boolean) => void;
  registerRow: (guid: string, element: HTMLElement | null) => void;
  onOpen: (guid: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  onFocusRow: (guid: string) => void;
  onDone: (post: NewsPost) => void;
  onToggleRead: (post: NewsPost) => void;
  /** Rows slide to a new offset instead of jumping while the list changes. */
  sliding?: boolean;
  /** The row just joined the list and fades in. */
  entering?: boolean;
  /** A decorative copy of a row that just left the list, kept briefly so it can fade out. */
  exiting?: boolean;
};

export function NewsRow({ post, showSource, index, offset, open, tabbable, selected, onToggleSelect, registerRow, onOpen, onKeyDown, onFocusRow, onDone, onToggleRead, sliding = false, entering = false, exiting = false }: NewsRowProps) {
  const unread = !post.read;
  const labels = post.labels.join(', ');
  // GitHub's page shows the first label and how many more. The row's name and the post header list them all.
  const [firstProduct, ...moreProducts] = post.labels;
  const shownProducts = moreProducts.length === 0 ? (firstProduct ?? '') : `${firstProduct} +${moreProducts.length}`;
  const source = showSource ? NEWS_SOURCES.find((entry) => entry.source === post.source)?.title : undefined;
  const label = [unread ? 'Unread' : null, post.title, post.kind, source, labels, formatRelative(post.publishedAt)].filter(Boolean).join(', ');
  const visual = post.kind === null ? null : newsKind(post.source, post.kind);
  const blog = post.source === 'blog';
  const showKind = !blog && post.kind !== null && !isKnownNewsKind(post.kind);
  // A blog post has no labels, so its section fills the line a changelog post gives to labels.
  const meta = blog ? (post.kind ?? '') : shownProducts;

  const layout: RowLayout = showKind || source !== undefined ? 'labeledMeta' : meta !== '' ? 'meta' : 'title';

  return (
    <ListRow
      id={post.guid}
      index={index}
      offset={offset}
      label={label}
      title={post.title}
      unread={unread}
      time={post.publishedAt}
      layout={layout}
      open={open}
      tabbable={tabbable}
      selected={selected}
      icon={visual === null ? <span className={styles.icon} aria-hidden="true" /> : <visual.icon className={styles.icon} data-tone={visual.tone} aria-label={post.kind ?? undefined} />}
      actions={
        <Stack direction="horizontal" align="center" gap="tight">
          <ShortcutIconButton icon={CheckIcon} aria-label="Mark as done" shortcut={SHORTCUT_KEYS.done} variant="invisible" size="small" tabIndex={-1} onClick={() => onDone(post)} />
          <ShortcutIconButton
            icon={unread ? ReadIcon : DotFillIcon}
            aria-label={unread ? 'Mark as read' : 'Mark as unread'}
            shortcut={SHORTCUT_KEYS[unread ? 'read' : 'unread']}
            variant="invisible"
            size="small"
            tabIndex={-1}
            onClick={() => onToggleRead(post)}
          />
          <OpenOnGithubButton link={{ url: post.url }} variant="invisible" size="small" tabIndex={-1} />
        </Stack>
      }
      className={styles.threeActions}
      onToggleSelect={onToggleSelect}
      registerRow={registerRow}
      onOpen={onOpen}
      onKeyDown={onKeyDown}
      onFocusRow={onFocusRow}
      sliding={sliding}
      entering={entering}
      exiting={exiting}
    >
      <div className={styles.titleLine}>
        <div title={post.title} className={styles.title}>
          {post.title}
        </div>
      </div>
      {layout !== 'title' ? (
        <div className={styles.meta}>
          {source === undefined ? null : <Label variant="secondary">{source}</Label>}
          {showKind ? <Label variant="secondary">{post.kind}</Label> : null}
          <span title={blog ? meta : labels} className={styles.repo}>
            {meta}
          </span>
        </div>
      ) : null}
    </ListRow>
  );
}
