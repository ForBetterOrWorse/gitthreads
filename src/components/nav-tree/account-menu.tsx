import { ActionList, ActionMenu, Avatar, Stack, VisuallyHidden } from '@primer/react';
import { KeybindingHint } from '@primer/react/experimental';
import { platform } from '@tauri-apps/plugin-os';
import { useEffect, useRef, useState } from 'react';
import type { Account } from '../../ipc/bindings/Account';
import { queuedActionCount, quitApp } from '../../ipc/commands';
import { usePreferencesStore } from '../../store/preferences-store';
import { useAppUpdateStore } from '../../store/app-update-store';
import { useSessionStore } from '../../store/session-store';
import { SignOutDialog } from '../dialogs/sign-out-dialog';
import { UpdateDot } from '../update-dot/update-dot';
import styles from './account-menu.module.css';

type AccountMenuProps = {
  account: Account;
  /** Opens the Settings page. Receives the menu trigger, which gets focus back when the page closes. */
  onShowSettings: (returnFocus: HTMLElement | null) => void;
  /** Receives the menu trigger, which gets focus back when the dialog closes. Without it, the Keyboard shortcuts item does not render. */
  onShowShortcuts?: (returnFocus: HTMLElement | null) => void;
};

export function AccountMenu({ account, onShowSettings, onShowShortcuts }: AccountMenuProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const singleKeyShortcuts = usePreferencesStore((state) => state.singleKeyShortcuts);
  const signOut = useSessionStore((state) => state.signOut);
  const versionReady = useAppUpdateStore((state) => state.appUpdate?.ready != null);

  const [signOutOpen, setSignOutOpen] = useState(false);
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
            {onShowShortcuts ? (
              <ActionList.Item onSelect={() => onShowShortcuts(triggerRef.current)}>
                Keyboard shortcuts
                {singleKeyShortcuts ? (
                  <ActionList.TrailingVisual className={styles.shortcutHint}>
                    <KeybindingHint keys="Shift+/" />
                  </ActionList.TrailingVisual>
                ) : null}
              </ActionList.Item>
            ) : null}
            <ActionList.Item onSelect={() => onShowSettings(triggerRef.current)}>
              Settings
              {versionReady ? <UpdateDot /> : null}
            </ActionList.Item>
            <ActionList.Divider />
            <ActionList.Item onSelect={() => void handleSignOut()}>Sign out</ActionList.Item>
            {showQuit ? <ActionList.Item onSelect={() => void quitApp()}>Quit GitThreads</ActionList.Item> : null}
          </ActionList>
        </ActionMenu.Overlay>
      </ActionMenu>
      {signOutOpen ? <SignOutDialog onClose={() => setSignOutOpen(false)} /> : null}
    </>
  );
}
