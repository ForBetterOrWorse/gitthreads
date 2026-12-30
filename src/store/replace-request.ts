import { OWN_KEYS_SELECTOR } from '../hooks/use-keyboard-shortcuts';
import { replaceWebview } from '../ipc/commands';
import { useAppUpdateStore } from './app-update-store';
import { useDeleteMergedBranchesStore } from './delete-merged-branches-store';
import { useInboxStore } from './inbox-store';
import { isRestoring, useRestoreStore } from './restore-store';
import { saveView } from './saved-view';
import { useSessionStore } from './session-store';
import { useViewStore } from './view-store';

/** Whether a new page would lose nothing: no work under way, and nothing on screen that the saved view leaves out. */
function canBeReplaced(): boolean {
  const { screen, paletteOpen, failure } = useViewStore.getState();
  const { installing, installFailures } = useAppUpdateStore.getState();
  const { running, endNotice } = useDeleteMergedBranchesStore.getState();
  return (
    screen !== 'settings' &&
    !paletteOpen &&
    // The failure banners hold state that is not saved.
    failure === null &&
    installFailures === 0 &&
    useSessionStore.getState().signOutError === null &&
    !installing &&
    useInboxStore.getState().pending.size === 0 &&
    !running &&
    endNotice === null &&
    !isRestoring(useRestoreStore.getState()) &&
    // Several dialogs and menus keep their open state in components, so the page itself is checked.
    document.querySelector(OWN_KEYS_SELECTOR) === null
  );
}

/** Answers the app's request to replace this page with a new one. Saying nothing keeps this page. */
export function answerReplaceRequest(): void {
  if (canBeReplaced()) {
    void replaceWebview(saveView());
  }
}
