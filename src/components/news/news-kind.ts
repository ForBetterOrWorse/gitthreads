import { AlertIcon, BookIcon, FileDiffIcon, MegaphoneIcon, SparkleFillIcon, TagIcon, type Icon } from '@primer/octicons-react';
import type { Source } from '../../ipc/bindings/Source';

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
    return { label: kind, icon: BookIcon, tone: 'muted' };
  }
  return KIND_ITEMS.get(kind) ?? { label: kind, icon: TagIcon, tone: 'muted' };
}

/** A changelog type with its own icon and label. Other types show their name on the row. */
export function isKnownNewsKind(kind: string): boolean {
  return KIND_ITEMS.has(kind);
}

/** The name of a left-pane item. */
export function newsScopeLabel(source: Source, kind: string | null): string {
  if (kind === null) {
    return source === 'changelog' ? 'All updates' : 'All posts';
  }
  return newsKind(source, kind).label;
}
