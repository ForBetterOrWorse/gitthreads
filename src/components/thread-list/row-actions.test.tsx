import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Thread } from '../../ipc/bindings/Thread';
import type { TriageKind } from '../../store/inbox-store';
import { usePreferencesStore } from '../../store/preferences-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { RowActions } from './row-actions';

function makeThread(overrides: Partial<Thread> = {}): Thread {
  return {
    id: 't1',
    repoFullName: 'acme/web',
    orgLogin: 'acme',
    orgAvatarUrl: '',
    repoName: 'web',
    isPrivate: false,
    subjectType: 'Issue',
    title: 'A thread',
    number: 1,
    reason: 'subscribed',
    ownerType: 'organization',
    attention: [],
    isAuthor: false,
    openedByBot: false,
    subjectState: null,
    isDraft: false,
    closeReason: null,
    unread: true,
    updatedAt: '2026-01-01T00:00:00Z',
    bookmarked: false,
    unsubscribed: false,
    isDone: false,
    newSince: null,
    branchDeletable: false,
    ...overrides,
  };
}

function renderActions(thread: Thread, options: { tabbable?: boolean; unavailableReason?: string | null; onAction?: (kind: TriageKind, id: string) => void } = {}) {
  const { tabbable = true, unavailableReason = null, onAction = vi.fn() } = options;
  render(<RowActions thread={thread} tabbable={tabbable} unavailableReason={unavailableReason} onAction={onAction} />);
}

describe('RowActions', () => {
  beforeEach(() => {
    usePreferencesStore.setState({ singleKeyShortcuts: false });
  });

  it.each([
    { name: 'an unread thread', thread: makeThread(), labels: ['Mark as done', 'Mark as read', 'Bookmark', 'More actions'] },
    { name: 'a read, bookmarked thread', thread: makeThread({ unread: false, bookmarked: true }), labels: ['Mark as done', 'Mark as unread', 'Remove bookmark', 'More actions'] },
    { name: 'a Done, bookmarked thread', thread: makeThread({ isDone: true, bookmarked: true }), labels: ['Remove bookmark', 'Open on GitHub'] },
  ])('should offer $labels for $name', ({ thread, labels }) => {
    renderActions(thread);

    expect(screen.getAllByRole('button')).toHaveLength(labels.length);
    for (const label of labels) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    }
  });

  it.each<[string, TriageKind, Partial<Thread>]>([
    ['Mark as done', 'done', {}],
    ['Mark as read', 'read', {}],
    ['Bookmark', 'bookmark', {}],
  ])('should call onAction with the kind and thread id when %s is chosen', async (label, kind, overrides) => {
    const user = userEvent.setup();
    const onAction = vi.fn();
    renderActions(makeThread(overrides), { onAction });

    await user.click(screen.getByRole('button', { name: label }));

    expect(onAction).toHaveBeenCalledExactlyOnceWith(kind, 't1');
  });

  it.each(['Mark as done', 'Mark as read'])('should make %s unavailable with the reason and ignore activation', async (label) => {
    const user = userEvent.setup();
    const onAction = vi.fn();
    renderActions(makeThread(), { unavailableReason: 'Unavailable offline', onAction });
    const button = screen.getByRole('button', { name: label });

    await user.click(button);

    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();
    expect(button).toHaveAccessibleDescription('Unavailable offline');
    expect(onAction).not.toHaveBeenCalled();
  });

  it.each([
    { thread: makeThread(), label: 'Bookmark', kind: 'bookmark' },
    { thread: makeThread({ bookmarked: true }), label: 'Remove bookmark', kind: 'unbookmark' },
    { thread: makeThread({ unread: false }), label: 'Mark as unread', kind: 'unread' },
  ])('should keep $label available while GitHub is unavailable', async ({ thread, label, kind }) => {
    const user = userEvent.setup();
    const onAction = vi.fn();
    renderActions(thread, { unavailableReason: 'Unavailable offline', onAction });
    const button = screen.getByRole('button', { name: label });

    await user.click(button);

    expect(button).not.toHaveAttribute('aria-disabled', 'true');
    expect(onAction).toHaveBeenCalledExactlyOnceWith(kind, 't1');
  });

  describe('More actions menu', () => {
    it.each<[string, TriageKind, Partial<Thread>]>([
      ['Unsubscribe', 'unsubscribe', {}],
      ['Subscribe', 'subscribe', { unsubscribed: true }],
    ])('should call onAction with the kind and thread id when %s is chosen', async (label, kind, overrides) => {
      const user = userEvent.setup();
      const onAction = vi.fn();
      renderActions(makeThread(overrides), { onAction });

      await user.click(screen.getByRole('button', { name: 'More actions' }));
      await user.click(screen.getByRole('menuitem', { name: label }));

      expect(onAction).toHaveBeenCalledExactlyOnceWith(kind, 't1');
    });

    it('should show Unsubscribe unavailable with the reason and ignore it while GitHub is unavailable', async () => {
      const user = userEvent.setup();
      const onAction = vi.fn();
      renderActions(makeThread(), { unavailableReason: 'Unavailable offline', onAction });

      await user.click(screen.getByRole('button', { name: 'More actions' }));
      const item = screen.getByRole('menuitem', { name: /Unsubscribe/ });
      expect(item).toHaveTextContent('Unavailable offline');
      await user.click(item);

      expect(onAction).not.toHaveBeenCalled();
    });

    it.each([
      { name: 'available', unavailableReason: null },
      { name: 'unavailable', unavailableReason: 'Unavailable offline' },
    ])('should open the row thread on GitHub while GitHub is $name', async ({ unavailableReason }) => {
      const user = userEvent.setup();
      const openOnGithub = vi.fn();
      installTauriMocks({ open_on_github: openOnGithub });
      renderActions(makeThread({ unread: false }), { unavailableReason });

      await user.click(screen.getByRole('button', { name: 'More actions' }));
      await user.click(screen.getByRole('menuitem', { name: /Open on GitHub/ }));

      expect(openOnGithub).toHaveBeenCalledExactlyOnceWith({ threadId: 't1', target: { kind: 'thread', newSince: null } });
    });
  });

  it('should open a Done thread on GitHub from its own button', async () => {
    const user = userEvent.setup();
    const openOnGithub = vi.fn();
    installTauriMocks({ open_on_github: openOnGithub });
    renderActions(makeThread({ isDone: true, bookmarked: true, unread: false }));

    await user.click(screen.getByRole('button', { name: 'Open on GitHub' }));

    expect(openOnGithub).toHaveBeenCalledExactlyOnceWith({ threadId: 't1', target: { kind: 'thread', newSince: null } });
  });

  it.each([
    { tabbable: true, tabIndex: '0' },
    { tabbable: false, tabIndex: '-1' },
  ])('should set tabindex $tabIndex on the buttons when tabbable is $tabbable', ({ tabbable, tabIndex }) => {
    renderActions(makeThread(), { tabbable });

    for (const button of screen.getAllByRole('button')) {
      expect(button).toHaveAttribute('tabindex', tabIndex);
    }
  });

  describe('shortcut hints', () => {
    const hints = [
      { label: 'Mark as done', thread: makeThread(), hint: 'e' },
      { label: 'Mark as read', thread: makeThread(), hint: 'r' },
      { label: 'Mark as unread', thread: makeThread({ unread: false }), hint: 'shift r' },
      { label: 'Bookmark', thread: makeThread(), hint: 'b' },
      { label: 'Remove bookmark', thread: makeThread({ bookmarked: true }), hint: 'shift b' },
    ];

    it.each(hints)('should name $label with no key while single-key shortcuts are off', ({ label, thread }) => {
      renderActions(thread);

      const button = screen.getByRole('button', { name: label });
      expect(button).toHaveAccessibleName(label);
      expect(button).toHaveAccessibleDescription('');
    });

    it.each(hints)('should add the $hint key to the name of $label once, with no description, while single-key shortcuts are on', ({ label, thread, hint }) => {
      usePreferencesStore.setState({ singleKeyShortcuts: true });
      renderActions(thread);

      const button = screen.getByRole('button', { name: new RegExp(`^${label}`) });
      expect(button).toHaveAccessibleName(new RegExp(`^${label}\\s*\\(${hint}\\)$`, 'i'));
      expect(button).toHaveAccessibleDescription('');
    });

    it('should keep the label as the name and add the key to the offline reason while single-key shortcuts are on', () => {
      usePreferencesStore.setState({ singleKeyShortcuts: true });
      renderActions(makeThread(), { unavailableReason: 'Unavailable offline' });

      const button = screen.getByRole('button', { name: 'Mark as done' });
      expect(button).toHaveAccessibleDescription(/^Unavailable offline\s*\(e\)$/i);
    });
  });
});
