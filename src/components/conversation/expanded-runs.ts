import { isRestoring, useRestoreStore } from '../../store/restore-store';
import { useViewStore } from '../../store/view-store';

const NONE = new Set<string>();

/** The hidden runs an item opens with, by first item id: none, except in a page that replaces another, where the item opens as it was. */
export function initialExpandedRuns(itemKey: string | null): Set<string> {
  const { expandedRuns } = useViewStore.getState();
  return expandedRuns !== null && expandedRuns.itemKey === itemKey && isRestoring(useRestoreStore.getState()) ? new Set(expandedRuns.ids) : NONE;
}

/** Notes which hidden runs of the open item show, for a page that replaces this one. */
export function rememberExpandedRuns(itemKey: string, expanded: Set<string>) {
  useViewStore.setState({ expandedRuns: { itemKey, ids: [...expanded] } });
}
