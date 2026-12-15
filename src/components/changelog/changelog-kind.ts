import { AlertIcon, FileDiffIcon, MegaphoneIcon, SparkleFillIcon, TagIcon, type Icon } from '@primer/octicons-react';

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

export function changelogKind(kind: string): KindVisual {
  return KIND_ITEMS.get(kind) ?? { label: kind, icon: TagIcon, tone: 'muted' };
}

export function isKnownChangelogKind(kind: string): boolean {
  return KIND_ITEMS.has(kind);
}
