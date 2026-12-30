import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installTauriMocks } from '../test/tauri-mocks';
import { useAppUpdateStore } from './app-update-store';
import { useDeleteMergedBranchesStore } from './delete-merged-branches-store';
import { useInboxStore } from './inbox-store';
import { answerReplaceRequest } from './replace-request';
import { useRestoreStore } from './restore-store';
import { useSessionStore } from './session-store';
import { useViewStore } from './view-store';

function open(role: string) {
  document.body.appendChild(document.createElement('div')).setAttribute('role', role);
}

const blockers: [string, () => void][] = [
  ['Settings is showing', () => useViewStore.setState({ screen: 'settings' })],
  ['the palette is open', () => useViewStore.setState({ paletteOpen: true })],
  ['a dialog is open', () => open('dialog')],
  ['an alert dialog is open', () => open('alertdialog')],
  ['a menu is open', () => open('menu')],
  ['an action failed', () => useViewStore.setState({ failure: { message: "Couldn't mark the thread as read." } })],
  ['an update failed to install', () => useAppUpdateStore.setState({ installFailures: 1 })],
  ['a sign-out failed', () => useSessionStore.setState({ signOutError: { kind: 'other' } })],
  ['an update is installing', () => useAppUpdateStore.setState({ installing: true })],
  ['a thread action is under way', () => useInboxStore.setState({ pending: new Map([['a', 'removed']]) })],
  ['merged branches are being deleted', () => useDeleteMergedBranchesStore.setState({ running: true })],
  ['a branch deletion result is unseen', () => useDeleteMergedBranchesStore.setState({ endNotice: { end: 'allDeleted', buttonFocused: false } })],
  ['the page is being restored', () => useRestoreStore.setState({ content: 40 })],
];

describe('answerReplaceRequest', () => {
  const replaceWebview = vi.fn();

  beforeEach(() => {
    for (const store of [useViewStore, useInboxStore, useAppUpdateStore, useSessionStore, useDeleteMergedBranchesStore, useRestoreStore]) {
      // Each store's own initial state, so one case's blocker does not reach the next.
      (store.setState as (state: unknown, replace: true) => void)(store.getInitialState(), true);
    }
    document.body.replaceChildren();
    replaceWebview.mockClear();
    installTauriMocks({ replace_webview: replaceWebview });
  });

  it('should ask for a new page with the current view when nothing is in the way', () => {
    useViewStore.setState({ query: 'flaky' });

    answerReplaceRequest();

    expect(replaceWebview).toHaveBeenCalledOnce();
    expect(JSON.parse((replaceWebview.mock.calls[0][0] as { view: string }).view)).toMatchObject({ view: { query: 'flaky' } });
  });

  it.each(blockers)('should stay silent while %s', (_, block) => {
    block();

    answerReplaceRequest();

    expect(replaceWebview).not.toHaveBeenCalled();
  });
});
