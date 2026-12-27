import { AlertIcon, BookIcon, FileDiffIcon, MegaphoneIcon, SparkleFillIcon, TagIcon, type Icon } from '@primer/octicons-react';
import type { Source } from '../../ipc/bindings/Source';
import type { NewsScope } from '../../store/view-store';

type KindVisual = {
  label: string;
  icon: Icon;
  tone: 'success' | 'accent' | 'done' | 'danger' | 'muted';
};

const KIND_ITEMS = new Map<string, KindVisual>([
  ['Release', { label: 'New releases', icon: SparkleFillIcon, tone: 'success' }],
  ['Improvement', { label: 'Improvements', icon: FileDiffIcon, tone: 'accent' }],
  ['Announcement', { label: 'Announcements', icon: MegaphoneIcon, tone: 'done' }],
  ['Retired', { label: 'Retired', icon: AlertIcon, tone: 'danger' }],
]);

/** Every blog section looks the same, so the book icon says "blog post" and the name says which section. */
export function newsKind(source: Source, kind: string): KindVisual {
  if (source === 'blog') {
    return { label: kind, icon: BookIcon, tone: 'accent' };
  }
  return KIND_ITEMS.get(kind) ?? { label: kind, icon: TagIcon, tone: 'muted' };
}

/** A changelog type with its own icon and label. Other types show their name on the row. */
export function isKnownNewsKind(kind: string): boolean {
  return KIND_ITEMS.has(kind);
}

/** The name of a left-pane item. */
export function newsScopeLabel(scope: NewsScope | null): string {
  if (scope === null) {
    return 'All posts';
  }
  return scope === 'bookmarked' ? 'Bookmarked' : newsKind(scope.source, scope.kind).label;
}
