import { CounterLabel, TreeView } from '@primer/react';
import type { ReactNode } from 'react';
import { countName, type CountNoun } from '../nav-strip/count-name';
import type { Expansion } from './expansion';
import dividerStyles from './row-divider.module.css';
import styles from './sidebar-item.module.css';

type SidebarItemProps = {
  id: string;
  label: string;
  /** The count of the row's list, unread items unless `countNoun` says otherwise. Hidden at zero, and omitted for a row that counts nothing. */
  count?: number;
  countNoun?: CountNoun;
  /** Omitted for a nested row whose label is enough. The label then lines up with its parent's. */
  icon?: ReactNode;
  current?: boolean;
  /** Draws a divider above the row. */
  divided?: boolean;
  /** Omitted for a parent that only expands and collapses. */
  onSelect?: () => void;
  expansion?: Expansion;
  /** A `TreeView.SubTree` for a row with children. */
  children?: ReactNode;
};

/** A sidebar row: an icon when it has one, a label, and a counter when it has something to count. */
export function SidebarItem({ id, label, count = 0, countNoun, icon, current, divided = false, onSelect, expansion, children }: SidebarItemProps) {
  return (
    <TreeView.Item
      id={id}
      className={divided ? dividerStyles.divided : undefined}
      expanded={expansion?.expanded}
      onExpandedChange={expansion?.onExpandedChange}
      // The counter is visual only; the item's name carries the count.
      aria-label={count > 0 ? countName(label, count, countNoun) : undefined}
      current={current}
      onSelect={onSelect}
    >
      {icon ? <TreeView.LeadingVisual>{icon}</TreeView.LeadingVisual> : null}
      {icon ? label : <span className={styles.withoutIcon}>{label}</span>}
      {count > 0 ? (
        <TreeView.TrailingVisual>
          <CounterLabel>{count}</CounterLabel>
        </TreeView.TrailingVisual>
      ) : null}
      {children}
    </TreeView.Item>
  );
}
