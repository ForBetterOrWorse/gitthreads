import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeleteBranchesSummary } from '../ipc/bindings/DeleteBranchesSummary';
import type { Thread } from '../ipc/bindings/Thread';
import { emitMockEvent, installTauriMocks } from '../test/tauri-mocks';
import { runCounts, selectProgressPercent, selectRunEnd, useDeleteMergedBranchesStore } from './delete-merged-branches-store';

const thread = (id: string) => ({ id, title: `PR ${id}` }) as Thread;
const emptySummary: DeleteBranchesSummary = { deleted: [], alreadyGone: [], refused: [], skipped: [], stopped: null, notTried: [] };
const serverStop = (notTried: string[]): DeleteBranchesSummary => ({ ...emptySummary, stopped: { kind: 'serverError' }, notTried });

const store = useDeleteMergedBranchesStore;

async function settle() {
  await vi.waitFor(() => expect(store.getState().running).toBe(false));
}

describe('Delete merged branches store', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    store.setState({ dialogOpen: false, confirming: null, running: false, run: null, serverErrorStops: 0 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('should wait 15 s, 30 s, then 1 minute after each server error in a row, and start over after a run that gets through', async () => {
    const answers = [serverStop(['a']), serverStop(['a']), serverStop(['a']), serverStop(['a']), { ...emptySummary, deleted: ['a'] }, serverStop(['a'])];
    installTauriMocks({ delete_merged_branches: () => answers.shift() ?? emptySummary });
    store.getState().openDialog([thread('a')]);
    store.getState().confirm();
    await settle();
    const waits: number[] = [];
    function noteWait() {
      const { run } = store.getState();
      waits.push(run!.retryAt! - run!.stoppedAt!);
    }
    noteWait();
    for (let i = 0; i < 3; i++) {
      store.getState().retryNotTried();
      await settle();
      noteWait();
    }
    expect(waits).toEqual([15_000, 30_000, 60_000, 60_000]);
    store.getState().retryNotTried();
    await settle();
    expect(store.getState().run?.retryAt).toBeNull();
    store.getState().openDialog([thread('a')]);
    store.getState().confirm();
    await settle();
    expect(store.getState().run!.retryAt! - store.getState().run!.stoppedAt!).toBe(15_000);
  });

  it('should count a skipped pull request out of the total, so deleted, not deleted, and remaining add up', async () => {
    let finish: (summary: DeleteBranchesSummary) => void = () => undefined;
    installTauriMocks({ delete_merged_branches: () => new Promise<DeleteBranchesSummary>((resolve) => (finish = resolve)) });
    store.getState().openDialog([thread('a'), thread('b'), thread('c'), thread('d')]);
    store.getState().confirm();
    await vi.waitFor(() => expect(store.getState().running).toBe(true));
    await vi.waitFor(async () => {
      await emitMockEvent('delete-branches-progress', { kind: 'deleted', threadId: 'a' });
      expect(runCounts(store.getState().run).deleted).toBe(1);
    });
    await emitMockEvent('delete-branches-progress', { kind: 'skipped', threadId: 'b' });
    await emitMockEvent('delete-branches-progress', { kind: 'refused', refused: { threadId: 'c', owner: 'acme', repo: 'web', branch: null, reason: { kind: 'protected' } } });
    await vi.waitFor(() => expect(runCounts(store.getState().run).skipped).toBe(1));
    const counts = runCounts(store.getState().run);
    expect([counts.deleted, counts.refused.length, counts.pending, counts.total]).toEqual([1, 1, 1, 3]);
    expect(selectProgressPercent(store.getState())).toBe(66);
    finish({ ...emptySummary, deleted: ['a', 'd'], skipped: ['b'], refused: [{ threadId: 'c', owner: 'acme', repo: 'web', branch: null, reason: { kind: 'protected' } }] });
    await settle();
    expect(selectRunEnd(store.getState())).toBe('someNotDeleted');
  });

  it('should delete only the pull requests a stopped run did not try, and keep the earlier results', async () => {
    const run = vi.fn((_args: { threadIds: string[] }) => emptySummary);
    installTauriMocks({
      delete_merged_branches: (args) => {
        run(args);
        return run.mock.calls.length === 1 ? { ...serverStop(['b', 'c']), deleted: ['a'] } : { ...emptySummary, deleted: ['b', 'c'] };
      },
    });
    store.getState().openDialog([thread('a'), thread('b'), thread('c')]);
    store.getState().confirm();
    await settle();
    expect(selectRunEnd(store.getState())).toBe('stopped');
    store.getState().retryNotTried();
    await settle();
    expect(run.mock.calls[1][0].threadIds).toEqual(['b', 'c']);
    expect(runCounts(store.getState().run).deleted).toBe(3);
    expect(selectRunEnd(store.getState())).toBe('allDeleted');
  });
});
