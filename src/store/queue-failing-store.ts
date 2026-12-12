import type { UnlistenFn } from '@tauri-apps/api/event';
import { create } from 'zustand';
import type { Inbox } from '../ipc/bindings/Inbox';
import type { QueueFailing } from '../ipc/bindings/QueueFailing';
import { onQueueFailing } from '../ipc/events';

type QueueFailingState = {
  failing: QueueFailing | null;
  /** The user closed the notice. It stays closed until nothing is failing, so a new retry time does not bring it back. */
  dismissed: boolean;
  setFailing: (failing: QueueFailing) => void;
  dismiss: () => void;
  /** Takes the queue state of the launch snapshot. An event that arrived first wins. */
  applySnapshot: (snapshot: Pick<Inbox, 'queueFailing'>) => void;
  subscribe: () => Promise<UnlistenFn>;
};

export function isQueueFailing(failing: QueueFailing | null): failing is QueueFailing {
  return failing !== null && (failing.kinds.length > 0 || failing.autoDone);
}

export const useQueueFailingStore = create<QueueFailingState>()((set) => ({
  failing: null,
  dismissed: false,
  setFailing: (failing) => set((state) => ({ failing, dismissed: isQueueFailing(failing) && state.dismissed })),
  dismiss: () => set({ dismissed: true }),
  applySnapshot: ({ queueFailing }) => set((state) => (state.failing === null ? { failing: queueFailing } : state)),
  subscribe: () => onQueueFailing((failing) => useQueueFailingStore.getState().setFailing(failing)),
}));
