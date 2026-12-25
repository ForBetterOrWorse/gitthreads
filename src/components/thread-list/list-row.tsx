import { Checkbox, RelativeTime } from '@primer/react';
import type { ChangeEvent, CSSProperties, KeyboardEvent, MouseEvent, ReactNode } from 'react';
import styles from './list-row.module.css';

/** What sits under the title. It decides the row's vertical rhythm (see `list-row.module.css`). */
export type RowLayout = 'title' | 'meta' | 'labeledMeta' | 'updateLine';

type ListRowProps = {
  id: string;
  /** Zero-based position, exposed as `aria-rowindex`. */
  index: number;
  /** Vertical position in pixels, applied through the `--row-offset` custom property. */
  offset: number;
  /** The row's accessible name, built by the page. */
  label: string;
  /** Used for the checkbox name, "Select {title}". */
  title: string;
  /** Draws the blue dot, the bold title, and the tint. */
  unread: boolean;
  /** A due reminder: the same bold title and tint, with an orange dot. */
  due?: boolean;
  /** ISO time shown in the time cell. */
  time: string;
  /** What changed since the user last read it, shown under the time. The accessible name in `label` lists it in full. */
  update?: string | null;
  /** Ends a tall row's third line. Like the time, it gives way to the row's actions. */
  corner?: ReactNode;
  open: boolean;
  /** The one row (and its controls) in the tab order. */
  tabbable: boolean;
  selected: boolean;
  /** The subject or kind icon. */
  icon: ReactNode;
  layout: RowLayout;
  /** A third line under the layout's two, which makes the row taller. */
  tall?: boolean;
  /** The title line and metadata, inside the content cell's text block. */
  children: ReactNode;
  actions: ReactNode;
  /** Extra row class, such as `threeActions` for news. */
  className?: string;
  /** `range` is true when Shift was held for the click. */
  onToggleSelect: (id: string, range: boolean) => void;
  registerRow: (id: string, element: HTMLElement | null) => void;
  onOpen: (id: string) => void;
  /** Row-level key handling (`j`/`k`, arrows, `Enter`) lives in the list. */
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  onFocusRow: (id: string) => void;
  /** Rows slide to a new offset instead of jumping while the list changes. */
  sliding?: boolean;
  /** The row was inserted by a sync and fades in. */
  entering?: boolean;
  /** Renders a decorative `aria-hidden` and `inert` copy without row semantics, kept briefly so it can fade out. */
  exiting?: boolean;
};

export function ListRow({
  id,
  index,
  offset,
  label,
  title,
  unread,
  due = false,
  time,
  update = null,
  corner,
  layout,
  tall = false,
  open,
  tabbable,
  selected,
  icon,
  children,
  actions,
  className,
  onToggleSelect,
  registerRow,
  onOpen,
  onKeyDown,
  onFocusRow,
  sliding = false,
  entering = false,
  exiting = false,
}: ListRowProps) {
  const position = { '--row-offset': `${offset}px` } as CSSProperties;

  function handleClick(event: MouseEvent<HTMLDivElement>) {
    // A click in the row's action menu bubbles here through React's tree, though the menu renders outside the row.
    if (!event.currentTarget.contains(event.target as Node) || (event.target as HTMLElement).closest('input, button, a')) {
      return;
    }
    onOpen(id);
  }

  function handleSelectChange(event: ChangeEvent<HTMLInputElement>) {
    const click = event.nativeEvent;
    onToggleSelect(id, click instanceof MouseEvent && click.shiftKey);
  }

  function handleFocus() {
    onFocusRow(id);
  }

  const interactive = exiting
    ? { 'aria-hidden': true, inert: true }
    : {
        ref: (element: HTMLDivElement | null) => registerRow(id, element),
        role: 'row',
        'aria-label': label,
        'aria-rowindex': index + 1,
        'aria-current': open ? ('true' as const) : undefined,
        'aria-selected': selected,
        'data-item-key': id,
        tabIndex: tabbable ? 0 : -1,
        onClick: handleClick,
        onFocus: handleFocus,
        onKeyDown,
      };

  return (
    <div
      {...interactive}
      data-unread={unread}
      data-due={due}
      data-layout={layout}
      data-tall={tall}
      data-selected={selected}
      data-sliding={sliding}
      data-entering={entering}
      data-exiting={exiting}
      className={className === undefined ? styles.row : `${styles.row} ${className}`}
      style={position}
    >
      <div role="gridcell" className={`${styles.cell} ${styles.leading}`}>
        <span className={styles.dot} data-testid={unread ? 'unread-dot' : undefined} aria-hidden="true" />
        <Checkbox aria-label={`Select ${title}`} checked={selected} onChange={handleSelectChange} tabIndex={-1} />
      </div>
      <div role="gridcell" className={`${styles.cell} ${styles.content}`}>
        {icon}
        <div className={styles.text}>{children}</div>
      </div>
      <div role="gridcell" className={`${styles.cell} ${styles.trailing}`}>
        <div className={styles.stamp}>
          <span className={styles.time}>
            <RelativeTime date={new Date(time)} />
          </span>
          {update ? <span className={styles.update}>{update}</span> : null}
        </div>
        {corner ? <div className={styles.corner}>{corner}</div> : null}
        <div className={styles.actions}>{actions}</div>
      </div>
    </div>
  );
}
