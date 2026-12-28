import type { StackEntry } from '../../ipc/bindings/StackEntry';

export const AUTO_MERGE_TITLE = 'Auto-merge is on';

/** What auto-merge does for `subject`, one of the stack's `entries`. Every pull request of the stack that auto-merge covers merges together with it. A pull request in no stack has no entries. */
export function autoMergeDescription(entries: StackEntry[], subject?: StackEntry): string {
  const others = entries.filter((entry) => entry.autoMerge && entry !== subject).length;
  if (others === 0) {
    return 'This pull request will merge automatically when it meets the merge requirements.';
  }
  return `This pull request and ${others} ${others === 1 ? 'other' : 'others'} in the stack will merge automatically when they all meet the merge requirements.`;
}
