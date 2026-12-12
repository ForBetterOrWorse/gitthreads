import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeleteBranchesSummary } from '../../ipc/bindings/DeleteBranchesSummary';
import type { Thread } from '../../ipc/bindings/Thread';
import { useInboxStore } from '../../store/inbox-store';
import { useSyncStore } from '../../store/sync-store';
import { NO_FILTERS, useViewStore, type NavKey } from '../../store/view-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { ThreadList } from './thread-list';

function pr(id: string, overrides: Partial<Thread> = {}): Thread {
  return {
    id,
    repoFullName: 'acme/frontend',
    orgLogin: 'acme',
    orgAvatarUrl: '',
    repoName: 'frontend',
    isPrivate: false,
    subjectType: 'PullRequest',
    title: `PR ${id}`,
    number: 1,
    reason: 'author',
    ownerType: 'organization',
    attention: [],
    isAuthor: true,
    subjectState: 'merged',
    isDraft: false,
    closeReason: null,
    unread: false,
    updatedAt: '2026-06-01T12:00:00Z',
    bookmarked: false,
    unsubscribed: false,
    isDone: false,
    newSince: null,
    branchDeletable: true,
    ...overrides,
  };
}

const yourPrs: NavKey = { kind: 'authored', subject: 'pr' };
const BUTTON_NAME = /^Delete merged branches/;

const emptySummary: DeleteBranchesSummary = { deleted: [], alreadyGone: [], refused: [], skipped: [], stopped: null, notTried: [] };

// jsdom has no layout, so the virtualizer reads its viewport size from `clientHeight`.
const originalHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 600 });
});
afterAll(() => {
  if (originalHeight) {
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalHeight);
  }
});

function setThreads(threads: Thread[], nav: NavKey = yourPrs) {
  useInboxStore.setState({ threads, pending: new Map() });
  useViewStore.setState({ nav });
}

describe('Delete merged branches', () => {
  beforeEach(() => {
    useSyncStore.setState({ syncStatus: null });
    useViewStore.setState({ nav: yourPrs, filters: NO_FILTERS, query: '', scope: 'view', selection: new Set(), focusedId: null, openId: null });
  });

  it('should count only the deletable Your PRs pull requests the search shows', () => {
    installTauriMocks({});
    setThreads([pr('a'), pr('b'), pr('c', { branchDeletable: false }), pr('d', { isDone: true }), pr('e', { isAuthor: false })]);
    useViewStore.setState({ query: 'PR a' });
    render(<ThreadList />);
    expect(screen.getByRole('button', { name: BUTTON_NAME })).toHaveTextContent('1');
  });

  it.each([
    ['another view', [pr('a')], { kind: 'inbox' } as NavKey],
    ['no pull request has a deletable branch', [pr('a', { branchDeletable: false })], yourPrs],
  ])('should hide the button when %s', (_name, threads, nav) => {
    installTauriMocks({});
    setThreads(threads, nav);
    render(<ThreadList />);
    expect(screen.queryByRole('button', { name: BUTTON_NAME })).toBeNull();
  });

  it('should ask with the count and delete exactly the deletable Your PRs on confirm', async () => {
    const run = vi.fn((_args: { threadIds: string[] }) => ({ ...emptySummary, deleted: ['a', 'b'] }));
    installTauriMocks({ delete_merged_branches: run });
    setThreads([pr('a'), pr('b'), pr('c', { branchDeletable: false }), pr('x', { isAuthor: false })]);
    render(<ThreadList />);
    await userEvent.click(screen.getByRole('button', { name: BUTTON_NAME }));
    const dialog = screen.getByRole('alertdialog', { name: 'Delete merged branches?' });
    expect(run).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete merged branches' }));
    await waitFor(() => expect(run).toHaveBeenCalledOnce());
    expect(run.mock.calls[0][0].threadIds.slice().sort()).toEqual(['a', 'b']);
  });

  it('should not run when the confirmation is cancelled', async () => {
    const run = vi.fn(() => emptySummary);
    installTauriMocks({ delete_merged_branches: run });
    setThreads([pr('a')]);
    render(<ThreadList />);
    await userEvent.click(screen.getByRole('button', { name: BUTTON_NAME }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(run).not.toHaveBeenCalled();
  });

  it('should show each count and each refusal with its reason, and leave out a zero count', async () => {
    installTauriMocks({
      delete_merged_branches: () => ({ ...emptySummary, alreadyGone: ['a', 'b'], refused: [{ threadId: 'c', owner: 'acme', repo: 'web', branch: 'fix/flaky', reason: { kind: 'protected' } }] }),
    });
    setThreads([pr('a'), pr('b'), pr('c')]);
    render(<ThreadList />);
    await userEvent.click(screen.getByRole('button', { name: BUTTON_NAME }));
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete merged branches' }));
    expect(await screen.findByText('Already deleted: 2')).toBeVisible();
    expect(screen.getByText('Not deleted: 1')).toBeVisible();
    expect(screen.queryByText(/^Deleted:/)).toBeNull();
    const refused = within(screen.getByRole('list', { name: 'Not deleted: 1' })).getByRole('listitem');
    expect(refused).toHaveTextContent('PR c');
    expect(refused).toHaveTextContent('A branch protection rule or ruleset forbids deleting it.');
  });

  it('should keep the button disabled until the rate limit resets, with the reason linked, and ignore presses', async () => {
    const run = vi.fn(() => ({ ...emptySummary, stopped: { kind: 'rateLimited' as const, resumeAt: new Date(Date.now() + 3_600_000).toISOString() }, notTried: ['a'] }));
    installTauriMocks({ delete_merged_branches: run });
    setThreads([pr('a')]);
    render(<ThreadList />);
    await userEvent.click(screen.getByRole('button', { name: BUTTON_NAME }));
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete merged branches' }));
    const reason = await screen.findByText(/rate limit was reached/);
    const button = screen.getByRole('button', { name: BUTTON_NAME });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveAttribute('aria-describedby', reason.id);
    await userEvent.click(button);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(run).toHaveBeenCalledOnce();
  });
});
