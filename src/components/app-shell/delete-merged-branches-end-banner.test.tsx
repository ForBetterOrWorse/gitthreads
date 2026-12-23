import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeleteBranchesSummary } from '../../ipc/bindings/DeleteBranchesSummary';
import type { Thread } from '../../ipc/bindings/Thread';
import { useDeleteMergedBranchesStore } from '../../store/delete-merged-branches-store';
import { useSyncStore } from '../../store/sync-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { DeleteMergedBranchesDialog } from '../thread-list/delete-merged-branches';
import { setAnnouncer } from '../live-region/announce';
import { DeleteMergedBranchesEndBanner } from './delete-merged-branches-end-banner';
import { setReportedOnline } from '../../test/reported-connection';

const store = useDeleteMergedBranchesStore;
const thread = (id: string) => ({ id, title: `PR ${id}` }) as Thread;
const emptySummary: DeleteBranchesSummary = { deleted: [], alreadyGone: [], refused: [], skipped: [], stopped: null, notTried: [] };
const refused = (threadId: string) => ({ threadId, owner: 'acme', repo: 'web', branch: `fix/${threadId}`, reason: { kind: 'protected' } as const });

/** Starts a run over two pull requests, and returns what finishes it. */
async function startRun(dialogOpenAtEnd = false) {
  let finish: (summary: DeleteBranchesSummary) => void = () => undefined;
  installTauriMocks({ delete_merged_branches: () => new Promise<DeleteBranchesSummary>((resolve) => (finish = resolve)) });
  store.getState().openDialog([thread('a'), thread('b')]);
  store.getState().confirm();
  await waitFor(() => expect(store.getState().running).toBe(true));
  if (dialogOpenAtEnd) {
    act(() => store.getState().openDialog([]));
  }
  return async (summary: DeleteBranchesSummary) => {
    await act(async () => {
      finish(summary);
    });
    await waitFor(() => expect(store.getState().running).toBe(false));
  };
}

function renderBanner() {
  return render(
    <>
      <DeleteMergedBranchesEndBanner onDismissed={() => undefined} />
      <DeleteMergedBranchesDialog />
    </>
  );
}

describe('DeleteMergedBranchesEndBanner', () => {
  beforeEach(() => {
    store.setState({ dialogOpen: false, confirming: null, running: false, run: null, endNotice: null, serverErrorStops: 0 });
    useSyncStore.setState({ syncStatus: null, rateLimitResumeAt: null, rateLimitWaiters: new Map() });
    setAnnouncer(null);
  });

  it('should show a success banner without an action when every branch is deleted and the dialog is closed', async () => {
    renderBanner();
    const end = await startRun();
    await end({ ...emptySummary, deleted: ['a'], alreadyGone: ['b'] });
    expect(screen.getByRole('region', { name: 'Deleted 2 merged branches.' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Show details' })).toBeNull();
  });

  it('should show a warning banner with Show details when some branches are not deleted, and open the results from it', async () => {
    renderBanner();
    const end = await startRun();
    await end({ ...emptySummary, deleted: ['a'], refused: [refused('b')] });
    expect(screen.getByText("Couldn't delete 1 merged branch.")).toBeVisible();
    await userEvent.click(screen.getAllByRole('button', { name: 'Show details' })[0]);
    expect(screen.getByRole('dialog')).toHaveTextContent('Not deleted: 1');
    expect(store.getState().endNotice).toBeNull();
  });

  it.each([
    [{ kind: 'serverError' } as const, "Couldn't finish deleting merged branches. GitHub is having trouble."],
    [{ kind: 'offline' } as const, "Can't delete branches while you're offline. Check your connection."],
  ])('should say why a run stopped on %j', async (stopped, text) => {
    setReportedOnline(false);
    renderBanner();
    const end = await startRun();
    await end({ ...emptySummary, deleted: ['a'], stopped, notTried: ['b'] });
    expect(screen.getByText(text)).toBeVisible();
    expect(screen.getAllByRole('button', { name: 'Show details' }).length).toBeGreaterThan(0);
  });

  it('should show no banner when the dialog is open as the run ends', async () => {
    renderBanner();
    const end = await startRun(true);
    await end({ ...emptySummary, deleted: ['a'], refused: [refused('b')] });
    expect(store.getState().endNotice).toBeNull();
    expect(screen.queryByRole('button', { name: 'Show details' })).toBeNull();
  });

  it.each([{ kind: 'signInUnreadable' } as const, { kind: 'sessionEnded' } as const])('should show no end banner for a run that stopped on $kind', async (stopped) => {
    renderBanner();
    const end = await startRun();
    await end({ ...emptySummary, deleted: ['a'], stopped, notTried: ['b'] });
    expect(store.getState().endNotice).toBeNull();
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('should clear a finished run when the banner is dismissed, but keep a stopped run the dialog can continue', async () => {
    renderBanner();
    const end = await startRun();
    await end({ ...emptySummary, deleted: ['a'], refused: [refused('b')] });
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss banner' }));
    expect(store.getState().run).toBeNull();

    const endStopped = await startRun();
    await endStopped({ ...emptySummary, deleted: ['a'], stopped: { kind: 'serverError' }, notTried: ['b'] });
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss banner' }));
    expect(store.getState().run).not.toBeNull();
  });

  it('should announce the banner once', async () => {
    const announce = vi.fn();
    setAnnouncer(announce);
    renderBanner();
    const end = await startRun();
    await end({ ...emptySummary, deleted: ['a', 'b'] });
    expect(announce.mock.calls.filter(([message]) => message === 'Deleted 2 merged branches.')).toHaveLength(1);
  });
});
