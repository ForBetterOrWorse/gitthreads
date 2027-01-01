import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Thread } from '../../ipc/bindings/Thread';
import { useInboxStore, type TriageKind } from '../../store/inbox-store';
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
    advisoryId: null,
    deploymentRun: null,
    isFromViewerPr: false,
    ciOutcome: null,
    rowKey: overrides.id ?? 't1',
    notificationIds: [overrides.id ?? 't1'],
    canUnsubscribe: true,
    failedWorkflows: [],
    workflowsNeedApproval: false,
    openedByBot: false,
    subjectState: null,
    isDraft: false,
    closeReason: null,
    unread: true,
    updatedAt: '2026-01-01T00:00:00Z',
    activityAt: '2026-01-01T00:00:00Z',
    updates: [],
    bookmarked: false,
    reminder: null,
    unsubscribed: false,
    isDone: false,
    newSince: null,
    branchDeletable: false,
    authorLogin: null,
    authorAvatarUrl: null,
    authorAssociation: null,
    checkStatus: null,
    ...overrides,
  };
}

function renderActions(thread: Thread, options: { unavailableReason?: string | null; onAction?: (kind: TriageKind, id: string) => void } = {}) {
  const { unavailableReason = null, onAction = vi.fn() } = options;
  render(<RowActions thread={thread} unavailableReason={unavailableReason} onAction={onAction} />);
}

describe('RowActions', () => {
  beforeEach(() => {
    usePreferencesStore.setState({ singleKeyShortcuts: false });
  });

  it.each([
    { name: 'an unread thread', thread: makeThread(), labels: ['Mark as done', 'Mark as read', 'Open on GitHub', 'More actions'] },
    { name: 'a read, bookmarked thread', thread: makeThread({ unread: false, bookmarked: true }), labels: ['Mark as done', 'Mark as unread', 'Open on GitHub', 'More actions'] },
    { name: 'a Done, bookmarked thread', thread: makeThread({ isDone: true, bookmarked: true }), labels: ['Open on GitHub', 'Set reminder', 'Remove bookmark', 'Copy link'] },
  ])('should offer $labels for $name', ({ thread, labels }) => {
    renderActions(thread);

    expect(screen.getAllByRole('button')).toHaveLength(labels.length);
    for (const label of labels) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    }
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

  it('should keep Mark as unread available while GitHub is unavailable', async () => {
    const user = userEvent.setup();
    const onAction = vi.fn();
    renderActions(makeThread({ unread: false }), { unavailableReason: 'Unavailable offline', onAction });
    const button = screen.getByRole('button', { name: 'Mark as unread' });

    await user.click(button);

    expect(button).not.toHaveAttribute('aria-disabled', 'true');
    expect(onAction).toHaveBeenCalledExactlyOnceWith('unread', 't1');
  });

  it.each([
    { name: 'available', unavailableReason: null },
    { name: 'unavailable', unavailableReason: 'Unavailable offline' },
  ])('should open the row thread on GitHub while GitHub is $name', async ({ unavailableReason }) => {
    const user = userEvent.setup();
    const openOnGithub = vi.fn();
    installTauriMocks({ open_on_github: openOnGithub });
    const thread = makeThread({ unread: false });
    useInboxStore.setState({ threads: [thread], pending: new Map() });
    renderActions(thread, { unavailableReason });

    await user.click(screen.getByRole('button', { name: 'Open on GitHub' }));

    expect(openOnGithub).toHaveBeenCalledExactlyOnceWith({ threadId: 't1', target: { kind: 'thread', newSince: null } });
  });

  describe('More actions menu', () => {
    it('should offer neither Subscribe nor Unsubscribe on a row with no subscription to change', async () => {
      const user = userEvent.setup();
      renderActions(makeThread({ canUnsubscribe: false }));

      await user.click(screen.getByRole('button', { name: 'More actions' }));

      expect(screen.getByRole('menuitem', { name: /Bookmark/ })).toBeInTheDocument();
      expect(screen.queryByRole('menuitem', { name: /subscribe/i })).not.toBeInTheDocument();
    });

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

    it.each<[string, TriageKind, Partial<Thread>]>([
      ['Bookmark', 'bookmark', {}],
      ['Remove bookmark', 'unbookmark', { bookmarked: true }],
    ])('should run %s while GitHub is unavailable', async (label, kind, overrides) => {
      const user = userEvent.setup();
      const onAction = vi.fn();
      renderActions(makeThread(overrides), { unavailableReason: 'Unavailable offline', onAction });

      await user.click(screen.getByRole('button', { name: 'More actions' }));
      await user.click(screen.getByRole('menuitem', { name: label }));

      expect(onAction).toHaveBeenCalledExactlyOnceWith(kind, 't1');
    });
  });

  describe('shortcut hints', () => {
    it('should keep the label as the name and add the key to the offline reason while single-key shortcuts are on', () => {
      usePreferencesStore.setState({ singleKeyShortcuts: true });
      renderActions(makeThread(), { unavailableReason: 'Unavailable offline' });

      const button = screen.getByRole('button', { name: 'Mark as done' });
      expect(button).toHaveAccessibleDescription(/^Unavailable offline\s*\(e\)$/i);
    });
  });
});
