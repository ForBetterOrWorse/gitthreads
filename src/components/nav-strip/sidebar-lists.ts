import { useMemo } from 'react';
import { buildNavTree } from '../../inbox/build-nav-tree';
import { sidebarShown, type OwnerGroupKey } from '../../inbox/sidebar-rows';
import { applyPending, useInboxStore } from '../../store/inbox-store';
import { usePreferencesStore } from '../../store/preferences-store';
import { useSessionStore } from '../../store/session-store';
import type { NavKey } from '../../store/view-store';

// What the expanded sidebar and the collapsed strip both show, so the two never disagree.

/** The name over Your PRs, Your issues, and Need attention. */
export const PRIORITY_TITLE = 'Priority';

/** The name over the owner groups. */
export const REPOSITORIES_TITLE = 'Repositories';

export const OWNER_GROUPS: readonly { key: OwnerGroupKey; title: string; square: boolean }[] = [
  { key: 'viewer', title: 'Your repositories', square: false },
  { key: 'organizations', title: 'Organizations', square: true },
  { key: 'people', title: 'People', square: false },
];

export function navId(key: NavKey): string {
  switch (key.kind) {
    case 'inbox':
      return 'inbox';
    case 'attention':
      return key.category ? `attention:${key.category}` : 'attention';
    case 'bookmarked':
      return 'bookmarked';
    case 'reminders':
      return 'reminders';
    case 'done':
      return 'done';
    case 'authored':
      return `authored:${key.subject}`;
    case 'repo':
      return `repo:${key.repo}`;
  }
}

/** `tree` holds every count, and `shown` the rows that Settings leaves on. */
export function useSidebarLists() {
  const threads = useInboxStore((state) => state.threads);
  const pending = useInboxStore((state) => state.pending);
  const accountLogin = useSessionStore((state) => state.session?.account?.login);
  const sidebarRows = usePreferencesStore((state) => state.sidebarRows);
  const visible = useMemo(() => applyPending(threads, pending), [threads, pending]);
  const tree = useMemo(() => buildNavTree(visible, accountLogin), [visible, accountLogin]);
  const shown = useMemo(() => sidebarShown(tree, sidebarRows), [tree, sidebarRows]);
  return { threads, tree, shown };
}
