import { CounterLabel, TreeView } from '@primer/react';
import type { ReactNode } from 'react';
import { countName, type CountNoun } from '../nav-strip/count-name';
import type { Expansion } from './expansion';

type SidebarItemProps = {
  id: string;
  label: string;
  /** The count of the row's list, unread items unless `countNoun` says otherwise. Hidden at zero, and omitted for a row that counts nothing. */
  count?: number;
  countNoun?: CountNoun;
  /** Every top-level row has one. Omitted for a nested row, except an owner, whose logo tells it apart. */
  icon?: ReactNode;
  current?: boolean;
  /** Omitted for a parent that only expands and collapses. */
  onSelect?: () => void;
  expansion?: Expansion;
  /** A `TreeView.SubTree` for a row with children. */
  children?: ReactNode;
};

/** A sidebar row: an icon when it has one, a label, and a counter when it has something to count. */
export function SidebarItem({ id, label, count = 0, countNoun, icon, current, onSelect, expansion, children }: SidebarItemProps) {
  return (
    <TreeView.Item
      id={id}
      expanded={expansion?.expanded}
      onExpandedChange={expansion?.onExpandedChange}
      // The counter is visual only; the item's name carries the count.
      aria-label={count > 0 ? countName(label, count, countNoun) : undefined}
      current={current}
      onSelect={onSelect}
    >
      {icon ? <TreeView.LeadingVisual>{icon}</TreeView.LeadingVisual> : null}
      {label}
      {count > 0 ? (
        <TreeView.TrailingVisual>
          <CounterLabel>{count}</CounterLabel>
        </TreeView.TrailingVisual>
      ) : null}
      {children}
    </TreeView.Item>
  );
}
