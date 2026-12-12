import { create } from 'zustand';
import { describeDeleteMergedBranchesEnd, DELETE_MERGED_BRANCHES_STARTED } from '../components/feedback/github-errors';
import { announce } from '../components/live-region/announce';
import type { ConversationError } from '../ipc/bindings/ConversationError';
import type { DeleteBranchesSummary } from '../ipc/bindings/DeleteBranchesSummary';
import type { DeleteBranchProgress } from '../ipc/bindings/DeleteBranchProgress';
import type { RefusedBranch } from '../ipc/bindings/RefusedBranch';
import type { Thread } from '../ipc/bindings/Thread';
import { deleteMergedBranches } from '../ipc/commands';
import { onDeleteBranchesProgress } from '../ipc/events';

/** How long the button waits after each server-error stop in a row: the first, the second, then every later one. In memory, so an app restart starts over at the first. */
export const SERVER_ERROR_WAITS_MS = [15_000, 30_000, 60_000];

/** How one pull request of a run ended. A skipped one left the inbox mid-run and has no result line. */
export type RunOutcome = { kind: 'deleted' } | { kind: 'alreadyGone' } | { kind: 'refused'; refused: RefusedBranch } | { kind: 'skipped' };

/** The run the dialog shows. A run the user continues after a stop keeps the earlier results, so the counts always cover every pull request in `threadIds`. */
export type Run = {
  threadIds: string[];
  /** Titles taken when the user confirmed. The list reloads during a run, so nothing looks a title up later. */
  titles: Record<string, string>;
  outcomes: Record<string, RunOutcome>;
  /** Why the run stopped, or `null` while it goes and after it went through every pull request. */
  stopped: ConversationError | null;
  /** When the run stopped, in epoch milliseconds. */
  stoppedAt: number | null;
  /** When the button works again after a server error, in epoch milliseconds. */
  retryAt: number | null;
  /** The command answered, so `stopped` and the outcomes are final until the user continues. */
  ended: boolean;
};

export type RunCounts = {
  /** Deleted, and already gone before the run reached them. */
  deleted: number;
  refused: RefusedBranch[];
  skipped: number;
  /** No result yet: still to come while the run goes, not tried after it stopped. */
  pending: number;
  /** Every pull request that counts: skipped ones come off. Deleted + refused + pending always equals it. */
  total: number;
};

/** How the last run ended, for what the app shows after it. `null` while it goes or before any run. */
export type RunEnd = 'allDeleted' | 'someNotDeleted' | 'stopped';

type ConfirmScope = { threadIds: string[]; titles: Record<string, string> };

type DeleteMergedBranchesState = {
  /** The dialog is open. It shows the confirmation while `confirming` is set, and the run otherwise. */
  dialogOpen: boolean;
  /** The pull requests the confirmation asks about, snapshotted when the dialog opened. */
  confirming: ConfirmScope | null;
  running: boolean;
  /** The current or last run. */
  run: Run | null;
  /** How many server-error stops came in a row. A run that gets through resets it. */
  serverErrorStops: number;
  /** Opens the dialog: the current run while it goes or when it stopped with pull requests not tried, else a new confirmation for `deletable`. */
  openDialog: (deletable: Thread[]) => void;
  closeDialog: () => void;
  /** Starts a run over the confirmation's pull requests and closes the dialog. The run goes on in the background. */
  confirm: () => void;
  /** Deletes the pull requests a stopped run did not try. The dialog stays open. */
  retryNotTried: () => void;
};

export function runCounts(run: Run | null): RunCounts {
  const counts: RunCounts = { deleted: 0, refused: [], skipped: 0, pending: 0, total: 0 };
  if (run === null) {
    return counts;
  }
  for (const id of run.threadIds) {
    const outcome = run.outcomes[id];
    switch (outcome?.kind) {
      case undefined:
        counts.pending += 1;
        break;
      case 'deleted':
      case 'alreadyGone':
        counts.deleted += 1;
        break;
      case 'refused':
        counts.refused.push(outcome.refused);
        break;
      case 'skipped':
        counts.skipped += 1;
        break;
    }
  }
  counts.total = counts.deleted + counts.refused.length + counts.pending;
  return counts;
}

/** The pull requests a stopped run left untried. */
export function notTriedIds(run: Run): string[] {
  return run.threadIds.filter((id) => run.outcomes[id] === undefined);
}

/** Finished pull requests over the total, from 0 to 100. */
export function selectProgressPercent(state: Pick<DeleteMergedBranchesState, 'run'>): number {
  const { deleted, refused, total } = runCounts(state.run);
  return total === 0 ? 0 : Math.floor(((deleted + refused.length) / total) * 100);
}

export function selectRunEnd(state: Pick<DeleteMergedBranchesState, 'run' | 'running'>): RunEnd | null {
  const { run, running } = state;
  if (run === null || running || !run.ended) {
    return null;
  }
  if (run.stopped !== null) {
    return 'stopped';
  }
  return runCounts(run).refused.length > 0 ? 'someNotDeleted' : 'allDeleted';
}

/** The dialog can show the run: it goes, or it stopped with pull requests not tried. */
export function selectRunReopenable(state: Pick<DeleteMergedBranchesState, 'run' | 'running'>): boolean {
  const { run, running } = state;
  return running || (run !== null && run.ended && run.stopped !== null && notTriedIds(run).length > 0);
}

function outcomeOf(progress: DeleteBranchProgress): [string, RunOutcome] {
  switch (progress.kind) {
    case 'deleted':
      return [progress.threadId, { kind: 'deleted' }];
    case 'alreadyGone':
      return [progress.threadId, { kind: 'alreadyGone' }];
    case 'refused':
      return [progress.refused.threadId, { kind: 'refused', refused: progress.refused }];
    case 'skipped':
      return [progress.threadId, { kind: 'skipped' }];
  }
}

/** The summary lists every pull request the run finished, so it fills in any the progress events did not deliver. */
function outcomesOfSummary(summary: DeleteBranchesSummary): Record<string, RunOutcome> {
  const outcomes: Record<string, RunOutcome> = {};
  for (const id of summary.deleted) {
    outcomes[id] = { kind: 'deleted' };
  }
  for (const id of summary.alreadyGone) {
    outcomes[id] = { kind: 'alreadyGone' };
  }
  for (const refused of summary.refused) {
    outcomes[refused.threadId] = { kind: 'refused', refused };
  }
  for (const id of summary.skipped) {
    outcomes[id] = { kind: 'skipped' };
  }
  return outcomes;
}

function announceEnd(run: Run): void {
  const counts = runCounts(run);
  const end = selectRunEnd({ run, running: false });
  if (end === null) {
    return;
  }
  const message =
    end === 'stopped' && run.stopped !== null
      ? describeDeleteMergedBranchesEnd({ kind: 'stopped', stop: run.stopped })
      : end === 'someNotDeleted'
        ? describeDeleteMergedBranchesEnd({ kind: 'someNotDeleted', notDeleted: counts.refused.length })
        : describeDeleteMergedBranchesEnd({ kind: 'allDeleted', deleted: counts.deleted });
  if (message !== null) {
    announce(message);
  }
}

export const useDeleteMergedBranchesStore = create<DeleteMergedBranchesState>()((set, get) => {
  function applyProgress(progress: DeleteBranchProgress) {
    const [id, outcome] = outcomeOf(progress);
    set((state) => (state.run === null ? state : { run: { ...state.run, outcomes: { ...state.run.outcomes, [id]: outcome } } }));
  }

  function applySummary(summary: DeleteBranchesSummary) {
    const { run, serverErrorStops } = get();
    if (run === null) {
      return;
    }
    const stopped = summary.stopped;
    const waitsAfterStop = stopped?.kind === 'serverError' || stopped?.kind === 'other';
    const now = Date.now();
    const ended: Run = {
      ...run,
      outcomes: { ...run.outcomes, ...outcomesOfSummary(summary) },
      stopped,
      stoppedAt: stopped === null ? null : now,
      retryAt: waitsAfterStop ? now + SERVER_ERROR_WAITS_MS[Math.min(serverErrorStops, SERVER_ERROR_WAITS_MS.length - 1)] : null,
      ended: true,
    };
    set({ run: ended, running: false, serverErrorStops: waitsAfterStop ? serverErrorStops + 1 : stopped === null ? 0 : serverErrorStops });
    announceEnd(ended);
  }

  async function execute(batch: string[]) {
    let unlisten: (() => void) | null = null;
    try {
      unlisten = await onDeleteBranchesProgress(applyProgress);
      applySummary(await deleteMergedBranches(batch));
    } finally {
      unlisten?.();
      set({ running: false });
    }
  }

  function start(run: Run, batch: string[]) {
    set({ run, running: true, confirming: null });
    announce(DELETE_MERGED_BRANCHES_STARTED);
    void execute(batch);
  }

  return {
    dialogOpen: false,
    confirming: null,
    running: false,
    run: null,
    serverErrorStops: 0,
    openDialog: (deletable) => {
      if (selectRunReopenable(get())) {
        set({ dialogOpen: true, confirming: null });
        return;
      }
      set({
        dialogOpen: true,
        confirming: { threadIds: deletable.map((thread) => thread.id), titles: Object.fromEntries(deletable.map((thread) => [thread.id, thread.title])) },
      });
    },
    closeDialog: () => set({ dialogOpen: false, confirming: null }),
    confirm: () => {
      const { confirming, running } = get();
      if (confirming === null || running) {
        return;
      }
      set({ dialogOpen: false });
      start({ threadIds: confirming.threadIds, titles: confirming.titles, outcomes: {}, stopped: null, stoppedAt: null, retryAt: null, ended: false }, confirming.threadIds);
    },
    retryNotTried: () => {
      const { run, running } = get();
      if (run === null || running) {
        return;
      }
      const batch = notTriedIds(run);
      if (batch.length === 0) {
        return;
      }
      start({ ...run, stopped: null, stoppedAt: null, retryAt: null, ended: false }, batch);
    },
  };
});
