import { ActionList, ActionMenu, Avatar, Stack, VisuallyHidden } from '@primer/react';
import { GearIcon, InboxIcon, MegaphoneIcon, SignOutIcon, UploadIcon, XCircleIcon } from '@primer/octicons-react';
import { KeybindingHint } from '@primer/react/experimental';
import { platform } from '@tauri-apps/plugin-os';
import { useEffect, useRef, useState } from 'react';
import type { Account } from '../../ipc/bindings/Account';
import { queuedActionCount, quitApp, restartToUpdate } from '../../ipc/commands';
import { usePreferencesStore } from '../../store/preferences-store';
import { useAppUpdateStore } from '../../store/app-update-store';
import { useNewsStore } from '../../store/news-store';
import { useSessionStore } from '../../store/session-store';
import { useViewStore } from '../../store/view-store';
import { navigateToListScreen } from '../../hooks/navigate-to-list-screen';
import { FAILED_DESCRIPTION_MACOS, FAILED_DESCRIPTION_OTHER, FAILED_TITLE, PASSWORD_DESCRIPTION } from '../app-update/update-messages';
import { SignOutDialog } from '../dialogs/sign-out-dialog';
import { announce } from '../live-region/announce';
import { UpdateDot } from '../update-dot/update-dot';
import styles from './account-menu.module.css';

/** Bootstrap Icons "keyboard". Octicons has no keyboard icon. */
function KeyboardIcon() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="currentColor" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M14 5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM2 4a2 2 0 0 0-2 2v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z" />
      <path d="M13 10.25a.25.25 0 0 1 .25-.25h.5a.25.25 0 0 1 .25.25v.5a.25.25 0 0 1-.25.25h-.5a.25.25 0 0 1-.25-.25zm0-2a.25.25 0 0 1 .25-.25h.5a.25.25 0 0 1 .25.25v.5a.25.25 0 0 1-.25.25h-.5a.25.25 0 0 1-.25-.25zm-5 0A.25.25 0 0 1 8.25 8h.5a.25.25 0 0 1 .25.25v.5a.25.25 0 0 1-.25.25h-.5A.25.25 0 0 1 8 8.75zm2 0a.25.25 0 0 1 .25-.25h1.5a.25.25 0 0 1 .25.25v.5a.25.25 0 0 1-.25.25h-1.5a.25.25 0 0 1-.25-.25zm1 2a.25.25 0 0 1 .25-.25h.5a.25.25 0 0 1 .25.25v.5a.25.25 0 0 1-.25.25h-.5a.25.25 0 0 1-.25-.25zm-5-2A.25.25 0 0 1 6.25 8h.5a.25.25 0 0 1 .25.25v.5a.25.25 0 0 1-.25.25h-.5A.25.25 0 0 1 6 8.75zm-2 0A.25.25 0 0 1 4.25 8h.5a.25.25 0 0 1 .25.25v.5a.25.25 0 0 1-.25.25h-.5A.25.25 0 0 1 4 8.75zm-2 0A.25.25 0 0 1 2.25 8h.5a.25.25 0 0 1 .25.25v.5a.25.25 0 0 1-.25.25h-.5A.25.25 0 0 1 2 8.75zm11-2a.25.25 0 0 1 .25-.25h.5a.25.25 0 0 1 .25.25v.5a.25.25 0 0 1-.25.25h-.5a.25.25 0 0 1-.25-.25zm-2 0a.25.25 0 0 1 .25-.25h.5a.25.25 0 0 1 .25.25v.5a.25.25 0 0 1-.25.25h-.5a.25.25 0 0 1-.25-.25zm-2 0A.25.25 0 0 1 9.25 6h.5a.25.25 0 0 1 .25.25v.5a.25.25 0 0 1-.25.25h-.5A.25.25 0 0 1 9 6.75zm-2 0A.25.25 0 0 1 7.25 6h.5a.25.25 0 0 1 .25.25v.5a.25.25 0 0 1-.25.25h-.5A.25.25 0 0 1 7 6.75zm-2 0A.25.25 0 0 1 5.25 6h.5a.25.25 0 0 1 .25.25v.5a.25.25 0 0 1-.25.25h-.5A.25.25 0 0 1 5 6.75zm-3 0A.25.25 0 0 1 2.25 6h1.5a.25.25 0 0 1 .25.25v.5a.25.25 0 0 1-.25.25h-1.5A.25.25 0 0 1 2 6.75zm0 4a.25.25 0 0 1 .25-.25h.5a.25.25 0 0 1 .25.25v.5a.25.25 0 0 1-.25.25h-.5a.25.25 0 0 1-.25-.25zm2 0a.25.25 0 0 1 .25-.25h5.5a.25.25 0 0 1 .25.25v.5a.25.25 0 0 1-.25.25h-5.5a.25.25 0 0 1-.25-.25z" />
    </svg>
  );
}

type AccountMenuProps = {
  account: Account;
  /** Opens the Settings page. Receives the menu trigger, which gets focus back when the page closes. */
  onShowSettings: (returnFocus: HTMLElement | null) => void;
  /** Receives the menu trigger, which gets focus back when the dialog closes. Without it, the Keyboard shortcuts item does not render. */
  onShowShortcuts?: (returnFocus: HTMLElement | null) => void;
};

export function AccountMenu({ account, onShowSettings, onShowShortcuts }: AccountMenuProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const updatePendingRef = useRef(false);
  const singleKeyShortcuts = usePreferencesStore((state) => state.singleKeyShortcuts);
  const signOut = useSessionStore((state) => state.signOut);
  const hasUnseenNews = useNewsStore((state) => state.hasUnseen);
  const inNews = useViewStore((state) => state.screen === 'news');
  const ready = useAppUpdateStore((state) => state.appUpdate?.ready ?? null);
  const versionReady = ready !== null;

  const [signOutOpen, setSignOutOpen] = useState(false);
  const [updatePending, setUpdatePending] = useState(false);
  const [updateFailed, setUpdateFailed] = useState(false);
  // macOS quits from the app menu and Cmd+Q. Elsewhere closing the window only hides it, and a
  // Linux desktop may show no tray, so the menu carries the exit.
  const showQuit = platform() !== 'macos';

  // The dialog opens from a menu item that is gone by the time it closes, so focus goes back to the trigger by hand.
  const wasSignOutOpen = useRef(false);
  useEffect(() => {
    if (wasSignOutOpen.current && !signOutOpen) {
      triggerRef.current?.focus();
    }
    wasSignOutOpen.current = signOutOpen;
  }, [signOutOpen]);

  async function handleSignOut() {
    if ((await queuedActionCount()) === 0) {
      await signOut();
    } else {
      setSignOutOpen(true);
    }
  }

  async function handleRestartToUpdate() {
    if (updatePendingRef.current) {
      return;
    }

    updatePendingRef.current = true;
    setUpdateFailed(false);
    setUpdatePending(true);
    try {
      await restartToUpdate();
    } catch (error) {
      updatePendingRef.current = false;
      setUpdatePending(false);
      if (typeof error === 'object' && error !== null && 'kind' in error) {
        if (error.kind === 'notReady') {
          return;
        }
        if (error.kind === 'installFailed') {
          setUpdateFailed(true);
          announce(`${FAILED_TITLE} ${failedDescription()}`);
          return;
        }
      }
      throw error;
    }
  }

  function failedDescription() {
    return platform() === 'macos' ? FAILED_DESCRIPTION_MACOS : FAILED_DESCRIPTION_OTHER;
  }

  function switchScreen() {
    navigateToListScreen(inNews ? 'inbox' : 'news');
  }

  return (
    <>
      <ActionMenu anchorRef={triggerRef}>
        <ActionMenu.Button variant="invisible" alignContent="start" className={styles.button} leadingVisual={<Avatar src={account.avatarUrl} size={20} alt="" />} notificationIndicator={versionReady ? 'leadingVisual' : undefined}>
          <Stack as="span" direction="horizontal" align="center" gap="condensed" className={styles.trigger}>
            <span className={styles.login}>{account.login}</span>
            {versionReady ? (
              <>
                {' '}
                <VisuallyHidden>New version ready</VisuallyHidden>
              </>
            ) : null}
          </Stack>
        </ActionMenu.Button>
        <ActionMenu.Overlay side="outside-top" align="start">
          <ActionList>
            {ready ? (
              <>
                <ActionList.Item
                  loading={updatePending}
                  onSelect={(event) => {
                    event.preventDefault();
                    void handleRestartToUpdate();
                  }}
                >
                  <ActionList.LeadingVisual>
                    <UploadIcon />
                  </ActionList.LeadingVisual>
                  Restart to update
                  <ActionList.Description>{updateFailed ? `${FAILED_TITLE} ${failedDescription()}` : `GitThreads ${ready.version} is ready.${ready.installsOnQuit ? '' : ` ${PASSWORD_DESCRIPTION}`}`}</ActionList.Description>
                </ActionList.Item>
                <ActionList.Divider className={styles.divider} />
              </>
            ) : null}
            {onShowShortcuts ? (
              <ActionList.Item onSelect={() => onShowShortcuts(triggerRef.current)}>
                <ActionList.LeadingVisual>
                  <KeyboardIcon />
                </ActionList.LeadingVisual>
                Keyboard shortcuts
                {singleKeyShortcuts ? (
                  <ActionList.TrailingVisual className={styles.trailing}>
                    <KeybindingHint keys="?" />
                  </ActionList.TrailingVisual>
                ) : null}
              </ActionList.Item>
            ) : null}
            <ActionList.Item onSelect={() => onShowSettings(triggerRef.current)}>
              <ActionList.LeadingVisual>
                <GearIcon />
              </ActionList.LeadingVisual>
              Settings
            </ActionList.Item>
            <ActionList.Divider className={styles.divider} />
            <ActionList.Item onSelect={switchScreen}>
              <ActionList.LeadingVisual>{inNews ? <InboxIcon /> : <MegaphoneIcon />}</ActionList.LeadingVisual>
              <Stack as="span" direction="horizontal" align="center" gap="condensed">
                {inNews ? 'Inbox' : 'GitHub news'}
                {!inNews && hasUnseenNews ? <UpdateDot label="New posts are available" /> : null}
              </Stack>
              {singleKeyShortcuts ? (
                <ActionList.TrailingVisual className={styles.trailing}>
                  <KeybindingHint keys={inNews ? 'g n' : 'g b'} />
                </ActionList.TrailingVisual>
              ) : null}
            </ActionList.Item>
            <ActionList.Divider className={styles.divider} />
            <ActionList.Item onSelect={() => void handleSignOut()}>
              <ActionList.LeadingVisual>
                <SignOutIcon />
              </ActionList.LeadingVisual>
              Sign out
            </ActionList.Item>
            {showQuit ? (
              <ActionList.Item onSelect={() => void quitApp()}>
                <ActionList.LeadingVisual>
                  <XCircleIcon />
                </ActionList.LeadingVisual>
                Quit GitThreads
              </ActionList.Item>
            ) : null}
          </ActionList>
        </ActionMenu.Overlay>
      </ActionMenu>
      {signOutOpen ? <SignOutDialog onClose={() => setSignOutOpen(false)} /> : null}
    </>
  );
}
