import { useCallback, useMemo, useState } from 'react';
import type { AttentionEventRef } from '../../ipc/bindings/AttentionEventRef';
import type { ConversationItem } from '../../ipc/bindings/ConversationItem';
import { collapseToEvents, hiddenRunIds } from './collapse-to-events';
import { initialExpandedRuns } from './expanded-runs';

/**
 * How much of the thread an attention item's panel shows:
 * - `loading`: the conversation has not loaded, so its hidden runs are unknown.
 * - `collapsed`: at least one hidden run is still collapsed.
 * - `expanded`: the reader expanded every hidden run, so the whole thread shows.
 * - `nothing-hidden`: the item's events are the whole thread.
 */
export type AttentionView = 'loading' | 'collapsed' | 'expanded' | 'nothing-hidden';

export type AttentionExpansion = {
  view: AttentionView;
  /** First item ids of the hidden runs that show. */
  expanded: Set<string>;
  expand: (firstId: string) => void;
  expandAll: () => void;
  collapseAll: () => void;
};

const NONE = new Set<string>();

/**
 * The expanded hidden runs of the open attention item. They belong to one open of one item: opening another item,
 * or the same one again, starts collapsed, so the panel shows only the item's events until the reader asks for more.
 */
export function useAttentionExpansion(itemKey: string | null, items: ConversationItem[] | null, events: AttentionEventRef[] | null): AttentionExpansion {
  const [state, setState] = useState<{ itemKey: string | null; expanded: Set<string> }>(() => ({ itemKey, expanded: initialExpandedRuns(itemKey) }));
  if (state.itemKey !== itemKey) {
    setState({ itemKey, expanded: initialExpandedRuns(itemKey) });
  }
  const expanded = state.itemKey === itemKey ? state.expanded : NONE;
  const expand = useCallback((firstId: string) => setState((current) => ({ itemKey, expanded: new Set(current.itemKey === itemKey ? current.expanded : NONE).add(firstId) })), [itemKey]);
  const runIds = useMemo(() => (items === null || events === null ? null : hiddenRunIds(collapseToEvents(items, events))), [items, events]);

  let view: AttentionView;
  if (runIds === null) {
    view = 'loading';
  } else if (runIds.length === 0) {
    view = 'nothing-hidden';
  } else {
    view = runIds.every((id) => expanded.has(id)) ? 'expanded' : 'collapsed';
  }

  return {
    view,
    expanded,
    expand,
    expandAll: () => setState({ itemKey, expanded: new Set(runIds) }),
    collapseAll: () => setState({ itemKey, expanded: NONE }),
  };
}
