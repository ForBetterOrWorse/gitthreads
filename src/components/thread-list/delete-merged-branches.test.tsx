import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { platform } from '@tauri-apps/plugin-os';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeleteBranchesSummary } from '../../ipc/bindings/DeleteBranchesSummary';
import type { Thread } from '../../ipc/bindings/Thread';
import { formatTime } from '../app-shell/format-time';
import { useDeleteMergedBranchesStore, type Run } from '../../store/delete-merged-branches-store';
import { useInboxStore } from '../../store/inbox-store';
import { useSyncStore } from '../../store/sync-store';
import { NO_FILTERS, useViewStore, type NavKey } from '../../store/view-store';
import { emitMockEvent, installTauriMocks } from '../../test/tauri-mocks';
import { DeleteMergedBranchesEndBanner } from '../app-shell/delete-merged-branches-end-banner';
import { setAnnouncer } from '../live-region/announce';
import { DeleteMergedBranchesDialog } from './delete-merged-branches';
import { ThreadList } from './thread-list';
import { setReportedOnline } from '../../test/reported-connection';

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
    advisoryId: null,
    deploymentRun: null,
    isFromViewerPr: false,
    ciOutcome: null,
    rowKey: id,
    notificationIds: [id],
    canUnsubscribe: true,
    failedWorkflows: [],
    workflowsNeedApproval: false,
    openedByBot: false,
    subjectState: 'merged',
    isDraft: false,
    closeReason: null,
    unread: false,
    updatedAt: '2026-06-01T12:00:00Z',
    activityAt: '2026-06-01T12:00:00Z',
    updates: [],
    bookmarked: false,
    reminder: null,
    unsubscribed: false,
    isDone: false,
    newSince: null,
    branchDeletable: true,
    authorLogin: null,
    authorAvatarUrl: null,
    authorAssociation: null,
    checkStatus: null,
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

function renderList() {
  return render(
    <>
      <ThreadList />
      <DeleteMergedBranchesDialog />
    </>
  );
}

const resetStore = { dialogOpen: false, confirming: null, running: false, run: null, endNotice: null, serverErrorStops: 0 };

/** A run that ended, with its dialog open, for the states the button can't reach yet. */
function showRun(overrides: Partial<Run> & Pick<Run, 'threadIds'>, running = false) {
  const run: Run = {
    titles: Object.fromEntries(overrides.threadIds.map((id) => [id, `PR ${id}`])),
    outcomes: {},
    stopped: null,
    stoppedAt: Date.now(),
    retryAt: null,
    ended: !running,
    ...overrides,
  };
  render(<DeleteMergedBranchesDialog />);
  act(() => useDeleteMergedBranchesStore.setState({ dialogOpen: true, confirming: null, running, run }));
}

const deleted = { kind: 'deleted' } as const;
const refusedAt = (threadId: string, owner: string, repo = 'web') => ({ kind: 'refused', refused: { threadId, owner, repo, branch: `fix/${threadId}`, reason: { kind: 'protected' } } }) as const;
const PROTECTED = 'A branch protection rule or ruleset forbids deleting it.';
const dialog = () => screen.queryByRole('dialog') ?? screen.getByRole('alertdialog');
const redButton = () => within(dialog()).getByRole('button', { name: /^Delete merged branches/ });

describe('Delete merged branches', () => {
  beforeEach(() => {
    useSyncStore.setState({ syncStatus: null, rateLimitResumeAt: null, rateLimitWaiters: new Map() });
    useDeleteMergedBranchesStore.setState(resetStore);
    useViewStore.setState({ nav: yourPrs, filters: NO_FILTERS, query: '', scope: 'view', selection: new Set(), focusedId: null, openId: null });
  });

  it('should count only the deletable Your PRs pull requests the search shows', () => {
    installTauriMocks({});
    setThreads([pr('a'), pr('b'), pr('c', { branchDeletable: false }), pr('d', { isDone: true }), pr('e', { isAuthor: false })]);
    useViewStore.setState({ query: 'PR a' });
    renderList();
    expect(screen.getByRole('button', { name: BUTTON_NAME })).toHaveTextContent('1');
  });

  it.each([
    ['another view', [pr('a')], { kind: 'inbox' } as NavKey],
    ['no pull request has a deletable branch', [pr('a', { branchDeletable: false })], yourPrs],
  ])('should hide the button when %s', (_name, threads, nav) => {
    installTauriMocks({});
    setThreads(threads, nav);
    renderList();
    expect(screen.queryByRole('button', { name: BUTTON_NAME })).toBeNull();
  });

  it('should ask with the count, delete exactly the deletable Your PRs on confirm, and close the dialog', async () => {
    const run = vi.fn((_args: { threadIds: string[] }) => ({ ...emptySummary, deleted: ['a', 'b'] }));
    installTauriMocks({ delete_merged_branches: run });
    setThreads([pr('a'), pr('b'), pr('c', { branchDeletable: false }), pr('x', { isAuthor: false })]);
    renderList();
    await userEvent.click(screen.getByRole('button', { name: BUTTON_NAME }));
    const confirmation = screen.getByRole('alertdialog', { name: 'Delete merged branches?' });
    expect(confirmation).toHaveTextContent('Branches to delete: 2');
    expect(run).not.toHaveBeenCalled();
    await userEvent.click(within(confirmation).getByRole('button', { name: 'Delete merged branches' }));
    await waitFor(() => expect(run).toHaveBeenCalledOnce());
    expect(run.mock.calls[0][0].threadIds.slice().sort()).toEqual(['a', 'b']);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('should not run when the confirmation is cancelled', async () => {
    const run = vi.fn(() => emptySummary);
    installTauriMocks({ delete_merged_branches: run });
    setThreads([pr('a')]);
    renderList();
    await userEvent.click(screen.getByRole('button', { name: BUTTON_NAME }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(run).not.toHaveBeenCalled();
  });

  it('should keep running after the user leaves Your PRs, and show the results when the dialog opens again', async () => {
    let finish: (summary: DeleteBranchesSummary) => void = () => undefined;
    installTauriMocks({ delete_merged_branches: () => new Promise<DeleteBranchesSummary>((resolve) => (finish = resolve)) });
    setThreads([pr('a'), pr('b')]);
    renderList();
    await userEvent.click(screen.getByRole('button', { name: BUTTON_NAME }));
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete merged branches' }));
    act(() => useViewStore.setState({ nav: { kind: 'inbox' } }));
    await act(async () => {
      finish({ ...emptySummary, deleted: ['a'], refused: [{ threadId: 'b', owner: 'acme', repo: 'web', branch: 'fix/b', reason: { kind: 'protected' } }] });
    });
    act(() => useDeleteMergedBranchesStore.setState({ dialogOpen: true }));
    expect(dialog()).toHaveTextContent('Deleted: 1');
    expect(dialog()).toHaveTextContent('Not deleted: 1');
    expect(within(dialog()).getByRole('rowheader')).toHaveTextContent('PR b');
  });

  it('should list the not deleted branches in one table, repositories in alphabetical order, with the full reason and a link per pull request', async () => {
    installTauriMocks({ open_on_github: () => undefined });
    showRun({
      threadIds: ['1', '2', '3', '4'],
      outcomes: { '1': deleted, '2': refusedAt('2', 'zeta', 'api'), '3': refusedAt('3', 'acme'), '4': refusedAt('4', 'Beta') },
      stopped: null,
    });
    const table = within(dialog()).getByRole('table', { name: 'Details' });
    const [, acme, beta, zeta] = within(table).getAllByRole('row');
    expect(acme).toHaveTextContent('acme/web');
    expect(beta).toHaveTextContent('Beta/web');
    expect(within(zeta).getByRole('rowheader')).toHaveTextContent('PR 2');
    expect(zeta).toHaveTextContent('zeta/api');
    expect(zeta).toHaveTextContent('fix/2');
    expect(zeta).toHaveTextContent(PROTECTED);
    expect(within(zeta).getByRole('button', { name: 'Open on GitHub' })).toHaveAccessibleDescription('PR 2 zeta/api');
  });

  describe('the button during and after a run', () => {
    async function startRun(threads: Thread[]) {
      let finish: (summary: DeleteBranchesSummary) => void = () => undefined;
      installTauriMocks({ delete_merged_branches: () => new Promise<DeleteBranchesSummary>((resolve) => (finish = resolve)) });
      setThreads(threads);
      render(
        <>
          <ThreadList />
          <DeleteMergedBranchesDialog />
          <DeleteMergedBranchesEndBanner onDismissed={() => undefined} />
        </>
      );
      await userEvent.click(screen.getByRole('button', { name: BUTTON_NAME }));
      await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete merged branches' }));
      await waitFor(() => expect(useDeleteMergedBranchesStore.getState().running).toBe(true));
      return finish;
    }

    it('should name the progress and open the run in progress', async () => {
      await startRun([pr('a'), pr('b'), pr('c'), pr('d')]);
      expect(screen.getByRole('button', { name: 'Delete merged branches, 0% done.' })).toBeVisible();
      await waitFor(async () => {
        await emitMockEvent('delete-branches-progress', { kind: 'deleted', threadId: 'a' });
        expect(screen.getByRole('button', { name: 'Delete merged branches, 25% done.' })).toBeVisible();
      });
      await userEvent.click(screen.getByRole('button', { name: /% done\.$/ }));
      expect(dialog()).toHaveTextContent('Remaining: 3');
    });

    it('should open a stopped run that has pull requests not tried', async () => {
      const finish = await startRun([pr('a'), pr('b')]);
      await act(async () => {
        finish({ ...emptySummary, deleted: ['a'], stopped: { kind: 'serverError' }, notTried: ['b'] });
      });
      await waitFor(() => expect(useDeleteMergedBranchesStore.getState().running).toBe(false));
      const button = screen.getByRole('button', { name: BUTTON_NAME });
      await userEvent.click(button);
      expect(dialog()).toHaveTextContent('Not tried: 1');
    });

    async function end(finish: (summary: DeleteBranchesSummary) => void, summary: Partial<DeleteBranchesSummary>) {
      await act(async () => {
        finish({ ...emptySummary, ...summary });
      });
      await waitFor(() => expect(useDeleteMergedBranchesStore.getState().running).toBe(false));
    }

    describe('focus and announcements', () => {
      const announce = vi.fn();
      beforeEach(() => {
        announce.mockClear();
        setAnnouncer(announce);
        return () => setAnnouncer(null);
      });

      it('should move focus to the end banner, without announcing it, when focus was on the button as a run ended with a branch not deleted', async () => {
        const finish = await startRun([pr('a')]);
        screen.getByRole('button', { name: /% done\.$/ }).focus();
        await end(finish, { refused: [refusedAt('a', 'acme').refused] });
        // The list reloads after the run's answer, so the button is still there when the run ends.
        await waitFor(() => expect(screen.getByRole('region', { name: "Couldn't delete 1 merged branch." })).toHaveFocus());
        act(() => useInboxStore.setState({ threads: [pr('a', { branchDeletable: false })] }));
        expect(screen.getByRole('region', { name: "Couldn't delete 1 merged branch." })).toHaveFocus();
        expect(screen.queryByRole('button', { name: BUTTON_NAME })).toBeNull();
        expect(announce).not.toHaveBeenCalledWith("Couldn't delete 1 merged branch.");
      });

      it('should move focus to the result, without announcing it, when focus was on the button as every branch was deleted', async () => {
        const finish = await startRun([pr('a')]);
        screen.getByRole('button', { name: /% done\.$/ }).focus();
        await end(finish, { deleted: ['a'] });
        expect(screen.getByText('1 branch deleted')).toHaveFocus();
        expect(announce).not.toHaveBeenCalledWith('1 branch deleted');
      });

      it('should leave focus in the search box when a search brings the result back', async () => {
        const finish = await startRun([pr('a')]);
        screen.getByRole('button', { name: /% done\.$/ }).focus();
        await end(finish, { deleted: ['a'] });
        act(() => useInboxStore.setState({ threads: [pr('a'), pr('b')] }));
        const search = screen.getByRole('textbox');
        await userEvent.type(search, 'PR a');
        expect(await screen.findByText('1 branch deleted')).toBeVisible();
        expect(search).toHaveFocus();
      });

      it('should announce a run that deleted every branch from another view, and keep the result until the user has been in Your PRs and left', async () => {
        const finish = await startRun([pr('a'), pr('b')]);
        act(() => useViewStore.getState().openList({ kind: 'inbox' }));
        await end(finish, { deleted: ['a'], alreadyGone: ['b'] });
        expect(announce.mock.calls.filter(([message]) => message === '2 branches deleted')).toHaveLength(1);
        expect(screen.queryByText('2 branches deleted')).toBeNull();
        act(() => useViewStore.getState().openList({ kind: 'authored', subject: 'pr' }));
        expect(screen.getByText('2 branches deleted')).toBeVisible();
        act(() => useViewStore.getState().openList({ kind: 'inbox' }));
        act(() => useViewStore.getState().openList({ kind: 'authored', subject: 'pr' }));
        expect(screen.queryByText('2 branches deleted')).toBeNull();
      });
    });

    it('should show the result instead of the button until the list has another deletable branch', async () => {
      const finish = await startRun([pr('a')]);
      await end(finish, { deleted: ['a'] });
      expect(screen.getByText('1 branch deleted')).toBeVisible();
      expect(screen.queryByRole('button', { name: BUTTON_NAME })).toBeNull();
      act(() => useInboxStore.setState({ threads: [pr('a'), pr('b')] }));
      expect(screen.getByRole('button', { name: BUTTON_NAME })).toHaveTextContent('1');
      expect(screen.queryByText('1 branch deleted')).toBeNull();
    });

    it('should keep the warning banner when the user leaves Your PRs', async () => {
      const finish = await startRun([pr('a')]);
      await end(finish, { refused: [refusedAt('a', 'acme').refused] });
      act(() => useViewStore.getState().openList({ kind: 'inbox' }));
      // A dismissed banner stays in the page until its exit animation ends, which jsdom never runs, so the notice itself is checked.
      expect(useDeleteMergedBranchesStore.getState().endNotice?.end).toBe('someNotDeleted');
    });
  });

  describe('states', () => {
    type Case = { name: string; run: Partial<Run> & Pick<Run, 'threadIds'>; running?: boolean; banner: string | null; lines: string[]; deleteButton: 'none' | 'unavailable' | 'available' };
    const ids = ['1', '2', '3'];
    const stoppedAfterOne = { threadIds: ids, outcomes: { '1': deleted } };
    const cases: Case[] = [
      { name: 'running', running: true, run: stoppedAfterOne, banner: 'Deleting merged branches…', lines: ['Deleted: 1', 'Remaining: 2'], deleteButton: 'unavailable' },
      { name: 'every branch deleted', run: { threadIds: ['1', '2'], outcomes: { '1': deleted, '2': { kind: 'alreadyGone' } } }, banner: 'Deleted 2 merged branches.', lines: ['Deleted: 2'], deleteButton: 'none' },
      {
        name: 'some not deleted',
        run: { threadIds: ids, outcomes: { '1': deleted, '2': refusedAt('2', 'acme'), '3': refusedAt('3', 'acme') } },
        banner: "Couldn't delete 2 merged branches.",
        lines: ['Deleted: 1', 'Not deleted: 2'],
        deleteButton: 'none',
      },
      {
        name: 'one not deleted',
        run: { threadIds: ['1', '2'], outcomes: { '1': deleted, '2': refusedAt('2', 'acme') } },
        banner: "Couldn't delete 1 merged branch.",
        lines: ['Not deleted: 1'],
        deleteButton: 'none',
      },
      {
        name: 'a server error',
        run: { ...stoppedAfterOne, stopped: { kind: 'serverError' }, retryAt: Date.now() + 15_000 },
        banner: "Couldn't finish deleting merged branches. GitHub is having trouble.",
        lines: ['Deleted: 1', 'Not tried: 2'],
        deleteButton: 'unavailable',
      },
      {
        name: 'another HTTP error',
        run: { ...stoppedAfterOne, stopped: { kind: 'other', message: 'Bad gateway' }, retryAt: Date.now() + 15_000 },
        banner: "Couldn't finish deleting merged branches. GitHub is having trouble.",
        lines: ['Not tried: 2'],
        deleteButton: 'unavailable',
      },
      {
        name: 'a sign-in the app can not read',
        run: { ...stoppedAfterOne, stopped: { kind: 'signInUnreadable' } },
        banner: "Couldn't read your GitHub sign-in. To try again, press Delete merged branches and choose Always Allow when macOS asks.",
        lines: ['Not tried: 2'],
        deleteButton: 'available',
      },
    ];

    it.each(cases)('should show the banner, counts, and buttons for $name', ({ run, running, banner, lines, deleteButton }) => {
      vi.mocked(platform).mockReturnValue('macos');
      installTauriMocks({});
      showRun(run, running);
      expect(within(dialog()).queryAllByRole('region')).toHaveLength(banner === null ? 0 : 1);
      expect(within(dialog()).queryAllByText(banner ?? 'no banner')).toHaveLength(banner === null ? 0 : 1);
      for (const line of lines) {
        expect(dialog()).toHaveTextContent(line);
      }
      const red = within(dialog()).queryByRole('button', { name: /^Delete merged branches/ });
      const redState = red === null ? 'none' : red.getAttribute('aria-disabled') === 'true' ? 'unavailable' : 'available';
      expect(redState).toBe(deleteButton);
    });

    it('should gate a confirmation when the connection drops while the dialog is open, then allow it on reconnect', async () => {
      setReportedOnline(false);
      installTauriMocks({});
      setThreads([pr('a')]);
      renderList();
      await userEvent.click(screen.getByRole('button', { name: BUTTON_NAME }));
      act(() => useSyncStore.setState({ syncStatus: { state: 'offline', lastUpdatedAt: null, firstSyncLeft: null } }));
      const banner = within(screen.getByRole('alertdialog')).getByRole('region');
      expect(banner).toHaveTextContent("Can't delete branches while you're offline. Check your connection.");
      expect(redButton()).toHaveAttribute('aria-disabled', 'true');
      expect(redButton()).toHaveAttribute('aria-describedby', banner.id);
      act(() => useSyncStore.setState({ syncStatus: { state: 'idle', lastUpdatedAt: null, firstSyncLeft: null } }));
      expect(redButton()).toHaveAttribute('aria-disabled', 'false');
    });

    it('should not open the confirmation from the toolbar button while offline', async () => {
      installTauriMocks({});
      useSyncStore.setState({ syncStatus: { state: 'offline', lastUpdatedAt: null, firstSyncLeft: null } });
      setThreads([pr('a')]);
      renderList();
      const button = screen.getByRole('button', { name: BUTTON_NAME });
      expect(button).toHaveAttribute('aria-disabled', 'true');
      await userEvent.click(button);
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      act(() => useSyncStore.setState({ syncStatus: { state: 'idle', lastUpdatedAt: null, firstSyncLeft: null } }));
      expect(screen.getByRole('button', { name: BUTTON_NAME })).toHaveAttribute('aria-disabled', 'false');
    });

    it('should gate on the rate limit time the app banner shows, not on the time the run stopped with', async () => {
      const run = vi.fn(() => emptySummary);
      installTauriMocks({ delete_merged_branches: run });
      const shown = new Date(Date.now() + 3_600_000).toISOString();
      useSyncStore.setState({ rateLimitResumeAt: shown });
      showRun({ ...stoppedAfterOne, stopped: { kind: 'rateLimited', resumeAt: new Date(Date.now() - 1000).toISOString() } });
      expect(within(dialog()).getByRole('region')).toHaveTextContent(`You can delete them after ${formatTime(shown)}.`);
      expect(redButton()).toHaveAttribute('aria-disabled', 'true');
      await userEvent.click(redButton());
      expect(run).not.toHaveBeenCalled();
      act(() => useSyncStore.setState({ rateLimitResumeAt: null }));
      expect(redButton()).toHaveAttribute('aria-disabled', 'false');
    });

    it('should keep the button unavailable after an offline stop until the sync passes again', () => {
      installTauriMocks({});
      const stoppedAt = Date.now();
      useSyncStore.setState({ syncStatus: { state: 'idle', lastUpdatedAt: new Date(stoppedAt - 5000).toISOString(), firstSyncLeft: null } });
      showRun({ ...stoppedAfterOne, stopped: { kind: 'offline' }, stoppedAt });
      expect(redButton()).toHaveAttribute('aria-disabled', 'true');
      act(() => useSyncStore.setState({ syncStatus: { state: 'idle', lastUpdatedAt: new Date(stoppedAt + 5000).toISOString(), firstSyncLeft: null } }));
      expect(redButton()).toHaveAttribute('aria-disabled', 'false');
    });

    it('should count down the server error wait in the button label, then delete only the pull requests not tried', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const run = vi.fn((_args: { threadIds: string[] }) => emptySummary);
        installTauriMocks({ delete_merged_branches: run });
        showRun({ ...stoppedAfterOne, stopped: { kind: 'serverError' }, retryAt: Date.now() + 15_000 });
        expect(redButton()).toHaveTextContent('Delete merged branches (0:15)');
        expect(redButton()).toHaveAttribute('aria-disabled', 'true');
        await act(async () => {
          vi.advanceTimersByTime(15_000);
        });
        expect(redButton()).toHaveAccessibleName('Delete merged branches');
        expect(redButton()).toHaveAttribute('aria-disabled', 'false');
        await userEvent.click(redButton());
        await waitFor(() => expect(run).toHaveBeenCalledOnce());
        expect(run.mock.calls[0][0].threadIds).toEqual(['2', '3']);
      } finally {
        vi.useRealTimers();
      }
    });

    it('should show the progress of a run in the dialog as pull requests finish', async () => {
      installTauriMocks({ delete_merged_branches: () => new Promise<DeleteBranchesSummary>(() => undefined) });
      setThreads([pr('a'), pr('b'), pr('c')]);
      renderList();
      await userEvent.click(screen.getByRole('button', { name: BUTTON_NAME }));
      await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete merged branches' }));
      await userEvent.click(screen.getByRole('button', { name: BUTTON_NAME }));
      await waitFor(async () => {
        await emitMockEvent('delete-branches-progress', { kind: 'deleted', threadId: 'a' });
        expect(dialog()).toHaveTextContent('Deleted: 1');
      });
      await emitMockEvent('delete-branches-progress', { kind: 'skipped', threadId: 'b' });
      await waitFor(() => expect(dialog()).toHaveTextContent('Remaining: 1'));
    });
  });
});
