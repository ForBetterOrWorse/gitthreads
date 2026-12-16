import { CheckIcon, DotFillIcon, ReadIcon } from '@primer/octicons-react';
import { Checkbox, IconButton, Label, RelativeTime, Stack } from '@primer/react';
import type { ChangeEvent, CSSProperties, KeyboardEvent, MouseEvent } from 'react';
import type { NewsPost } from '../../ipc/bindings/NewsPost';
import { usePreferencesStore } from '../../store/preferences-store';
import { OPENS_BROWSER_ICON } from '../external-button';
import { SHORTCUT_KEYS } from '../thread-list/row-actions';
import { formatRelative } from '../thread-list/thread-row';
import styles from '../thread-list/thread-row.module.css';
import { newsKind, isKnownNewsKind } from './news-kind';

type NewsRowProps = {
  post: NewsPost;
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
  onOpenOnGithub: (post: NewsPost) => void;
};

export function NewsRow({ post, index, offset, open, tabbable, selected, onToggleSelect, registerRow, onOpen, onKeyDown, onFocusRow, onDone, onToggleRead, onOpenOnGithub }: NewsRowProps) {
  const singleKeyShortcuts = usePreferencesStore((state) => state.singleKeyShortcuts);
  const unread = !post.read;
  const labels = post.labels.join(', ');
  // GitHub's page shows the first label and how many more. The row's name and the post header list them all.
  const [firstProduct, ...moreProducts] = post.labels;
  const shownProducts = moreProducts.length === 0 ? (firstProduct ?? '') : `${firstProduct} +${moreProducts.length}`;
  const label = [unread ? 'Unread' : null, post.title, post.kind, labels, formatRelative(post.publishedAt)].filter(Boolean).join(', ');
  const visual = post.kind === null ? null : newsKind(post.source, post.kind);
  const blog = post.source === 'blog';
  const showKind = !blog && post.kind !== null && !isKnownNewsKind(post.kind);
  // A blog post has no labels, so its section fills the line a changelog post gives to labels.
  const meta = blog ? (post.kind ?? '') : shownProducts;
  const position = { '--row-offset': `${offset}px` } as CSSProperties;

  function handleClick(event: MouseEvent<HTMLDivElement>) {
    // A click in a row control bubbles here through React's tree.
    if ((event.target as HTMLElement).closest('input, button, a')) {
      return;
    }
    onOpen(post.guid);
  }

  function handleSelectChange(event: ChangeEvent<HTMLInputElement>) {
    const click = event.nativeEvent;
    onToggleSelect(post.guid, click instanceof MouseEvent && click.shiftKey);
  }

  return (
    <div
      ref={(element) => registerRow(post.guid, element)}
      role="row"
      aria-label={label}
      aria-rowindex={index + 1}
      aria-current={open ? 'true' : undefined}
      aria-selected={selected}
      data-item-key={post.guid}
      data-unread={unread}
      data-selected={selected}
      tabIndex={tabbable ? 0 : -1}
      className={`${styles.row} ${styles.threeActions}`}
      style={position}
      onClick={handleClick}
      onFocus={() => onFocusRow(post.guid)}
      onKeyDown={onKeyDown}
    >
      <div role="gridcell" className={styles.cell}>
        <Checkbox aria-label={`Select ${post.title}`} checked={selected} onChange={handleSelectChange} tabIndex={-1} />
      </div>
      <div role="gridcell" className={`${styles.cell} ${styles.content}`}>
        <span className={styles.dot} data-testid={unread ? 'unread-dot' : undefined} aria-hidden="true" />
        {visual === null ? <span className={styles.icon} aria-hidden="true" /> : <visual.icon className={styles.icon} data-tone={visual.tone} aria-label={post.kind ?? undefined} />}
        <div className={styles.text}>
          <div className={styles.titleLine}>
            <div title={post.title} className={styles.title}>
              {post.title}
            </div>
          </div>
          {showKind || meta !== '' ? (
            <div className={showKind ? `${styles.meta} ${styles.labeledMeta}` : styles.meta}>
              {showKind ? <Label variant="secondary">{post.kind}</Label> : null}
              <span title={blog ? meta : labels} className={styles.repo}>
                {meta}
              </span>
            </div>
          ) : null}
        </div>
      </div>
      <div role="gridcell" className={`${styles.cell} ${styles.trailing}`}>
        <span className={styles.time}>
          <RelativeTime date={new Date(post.publishedAt)} />
        </span>
        <div className={styles.actions}>
          <Stack direction="horizontal" align="center" gap="tight">
            <IconButton icon={CheckIcon} aria-label="Mark as done" keybindingHint={singleKeyShortcuts ? SHORTCUT_KEYS.done : undefined} variant="invisible" size="small" tabIndex={-1} onClick={() => onDone(post)} />
            <IconButton
              icon={unread ? ReadIcon : DotFillIcon}
              aria-label={unread ? 'Mark as read' : 'Mark as unread'}
              keybindingHint={singleKeyShortcuts ? SHORTCUT_KEYS[unread ? 'read' : 'unread'] : undefined}
              variant="invisible"
              size="small"
              tabIndex={-1}
              onClick={() => onToggleRead(post)}
            />
            <IconButton icon={OPENS_BROWSER_ICON} aria-label="Open on GitHub" keybindingHint={singleKeyShortcuts ? 'o' : undefined} variant="invisible" size="small" tabIndex={-1} onClick={() => onOpenOnGithub(post)} />
          </Stack>
        </div>
      </div>
    </div>
  );
}
