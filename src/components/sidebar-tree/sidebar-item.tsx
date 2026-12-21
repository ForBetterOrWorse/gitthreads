import { CounterLabel, TreeView } from '@primer/react';
import type { ReactNode } from 'react';
import type { Expansion } from './expansion';

type SidebarItemProps = {
  id: string;
  label: string;
  /** Unread items in the row's list. Hidden at zero. */
  count: number;
  icon: ReactNode;
  current?: boolean;
  /** Omitted for a parent that only expands and collapses. */
  onSelect?: () => void;
  expansion?: Expansion;
  /** A `TreeView.SubTree` for a row with children. */
  children?: ReactNode;
};

/** A sidebar row: an icon, a label, and an unread counter. */
export function SidebarItem({ id, label, count, icon, current, onSelect, expansion, children }: SidebarItemProps) {
  return (
    <TreeView.Item
      id={id}
      expanded={expansion?.expanded}
      onExpandedChange={expansion?.onExpandedChange}
      // The counter is visual only; the item's name carries the count.
      aria-label={count > 0 ? `${label}, ${count} unread` : undefined}
      current={current}
      onSelect={onSelect}
    >
      <TreeView.LeadingVisual>{icon}</TreeView.LeadingVisual>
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
