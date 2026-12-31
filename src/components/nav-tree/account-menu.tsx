import { ActionList, ActionMenu, Avatar, Stack, Tooltip, VisuallyHidden } from '@primer/react';
import { GearIcon, InboxIcon, MegaphoneIcon, SignOutIcon, UploadIcon, XCircleIcon } from '@primer/octicons-react';
import { platform } from '@tauri-apps/plugin-os';
import { useEffect, useRef, useState } from 'react';
import type { Account } from '../../ipc/bindings/Account';
import { queuedActionCount, quitApp } from '../../ipc/commands';
import { useAppUpdateStore } from '../../store/app-update-store';
import { useNewsStore } from '../../store/news-store';
import { useSessionStore } from '../../store/session-store';
import { useSidebarCollapseStore } from '../../store/sidebar-collapse-store';
import { useViewStore } from '../../store/view-store';
import { navigateToListScreen } from '../../hooks/navigate-to-list-screen';
import { msUntilNextLevel, updateLevel, type UpdateLevel } from '../app-update/update-level';
import { PASSWORD_DESCRIPTION } from '../app-update/update-messages';
import { SignOutDialog } from '../dialogs/sign-out-dialog';
import { announce } from '../live-region/announce';
import { openOnRightArrow } from '../nav-strip/nav-strip-menu-button';
import { ShortcutMenuItem } from '../shortcut-menu-item';
import { sizedAvatarUrl } from '../sized-avatar-url';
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

const LEVEL_LABELS: Record<UpdateLevel, string> = {
  ready: 'New GitThreads version ready',
  soon: 'GitThreads update recommended',
  urgent: 'GitThreads update strongly recommended',
};

/** Timers pause while the computer sleeps, so one long wait would fire days late. Each step rereads the wall clock. */
const LEVEL_CHECK_STEP_MS = 60 * 60 * 1000;

/** The level of a version that has waited since `waitingSince`, re-rendered when the wait crosses into the next level. */
function useUpdateLevel(waitingSince: string | null): UpdateLevel | null {
  const [tick, setTick] = useState(0);
  const level = waitingSince === null ? null : updateLevel(waitingSince, new Date());

  useEffect(() => {
    if (waitingSince === null) {
      return undefined;
    }
    const delay = msUntilNextLevel(waitingSince, new Date());
    if (delay === null) {
      return undefined;
    }
    const timer = setTimeout(() => setTick((count) => count + 1), Math.min(delay, LEVEL_CHECK_STEP_MS));
    return () => clearTimeout(timer);
  }, [waitingSince, tick]);

  return level;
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
  const signOut = useSessionStore((state) => state.signOut);
  const hasUnseenNews = useNewsStore((state) => state.hasUnseen);
  const inNews = useViewStore((state) => state.screen === 'news');
  const ready = useAppUpdateStore((state) => state.appUpdate?.ready ?? null);
  const level = useUpdateLevel(ready?.waitingSince ?? null);
  const installing = useAppUpdateStore((state) => state.installing);
  const restartToUpdate = useAppUpdateStore((state) => state.restartToUpdate);
  const collapsed = useSidebarCollapseStore((state) => state.collapsed);

  const [menuOpen, setMenuOpen] = useState(false);
  const [signOutOpen, setSignOutOpen] = useState(false);
  // macOS quits from the app menu and Cmd+Q. Elsewhere closing the window only hides it, and a
  // Linux desktop may show no tray, so the menu carries the exit.
  const showQuit = platform() !== 'macos';

  async function handleSignOut() {
    if ((await queuedActionCount()) === 0) {
      await signOut();
    } else {
      setSignOutOpen(true);
    }
  }

  // The menu stays open while the item shows its spinner. A successful install restarts the app, so getting past the
  // await means the install didn't happen, and the menu closes to uncover the app banner that says why.
  async function handleRestartToUpdate() {
    announce('Installing the new version');
    await restartToUpdate();
    setMenuOpen(false);
  }

  function switchScreen() {
    navigateToListScreen(inNews ? 'inbox' : 'news');
  }

  return (
    <>
      <ActionMenu anchorRef={triggerRef} open={menuOpen} onOpenChange={setMenuOpen}>
        {/* Always wrapped, with no text while expanded or open, so a toggle keeps the button mounted and focused. A label tooltip replaces the button's name, so with an update waiting it only describes, and the name keeps the update message. */}
        <Tooltip text={collapsed && !menuOpen ? account.login : ''} type={level === null ? 'label' : 'description'} direction="e">
          <ActionMenu.Button
            variant="invisible"
            alignContent={collapsed ? 'center' : 'start'}
            className={collapsed ? `${styles.button} ${styles.compact}` : styles.button}
            data-level={level ?? undefined}
            onKeyDown={collapsed ? openOnRightArrow : undefined}
            // The avatar alone names the compact button.
            leadingVisual={<Avatar src={sizedAvatarUrl(account.avatarUrl)} size={20} alt={!collapsed ? '' : level === null ? account.login : `${account.login} ${LEVEL_LABELS[level]}`} />}
            notificationIndicator={level !== null ? 'leadingVisual' : undefined}
            // Passing the prop at all replaces the menu button's caret.
            {...(collapsed ? { trailingAction: null } : {})}
          >
            {collapsed ? null : (
              <Stack as="span" direction="horizontal" align="center" gap="condensed" className={styles.trigger}>
                <span className={styles.login}>{account.login}</span>
                {level !== null ? (
                  <>
                    {' '}
                    <VisuallyHidden>{LEVEL_LABELS[level]}</VisuallyHidden>
                  </>
                ) : null}
              </Stack>
            )}
          </ActionMenu.Button>
        </Tooltip>
        {/* Beside the collapsed sidebar, like its other menus. The bottoms line up because the button sits in the window's bottom corner. */}
        <ActionMenu.Overlay side={collapsed ? 'outside-right' : 'outside-top'} align={collapsed ? 'end' : 'start'}>
          <ActionList>
            {onShowShortcuts ? (
              <ShortcutMenuItem onSelect={() => onShowShortcuts(triggerRef.current)} shortcut="showShortcuts" hintClassName={styles.trailing}>
                <ActionList.LeadingVisual>
                  <KeyboardIcon />
                </ActionList.LeadingVisual>
                Keyboard shortcuts
              </ShortcutMenuItem>
            ) : null}
            <ShortcutMenuItem onSelect={() => onShowSettings(triggerRef.current)} shortcut="openSettings" hintClassName={styles.trailing}>
              <ActionList.LeadingVisual>
                <GearIcon />
              </ActionList.LeadingVisual>
              Settings
            </ShortcutMenuItem>
            <ActionList.Divider className={styles.divider} />
            <ShortcutMenuItem onSelect={switchScreen} shortcut={inNews ? 'goToInbox' : 'goToNews'} hintClassName={styles.trailing}>
              <ActionList.LeadingVisual>{inNews ? <InboxIcon /> : <MegaphoneIcon />}</ActionList.LeadingVisual>
              <Stack as="span" direction="horizontal" align="center" gap="condensed">
                {inNews ? 'Inbox' : 'GitHub news'}
                {!inNews && hasUnseenNews ? <UpdateDot label="New posts are available" /> : null}
              </Stack>
            </ShortcutMenuItem>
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
            {ready && level !== null ? (
              <>
                <ActionList.Divider className={styles.divider} />
                <ActionList.Item
                  className={styles.updateItem}
                  data-level={level}
                  loading={installing}
                  onSelect={(event) => {
                    event.preventDefault();
                    void handleRestartToUpdate();
                  }}
                >
                  <ActionList.LeadingVisual>
                    <UploadIcon />
                  </ActionList.LeadingVisual>
                  Restart to update GitThreads
                  {ready.installsOnQuit ? null : <ActionList.Description variant="block">{PASSWORD_DESCRIPTION}</ActionList.Description>}
                </ActionList.Item>
              </>
            ) : null}
          </ActionList>
        </ActionMenu.Overlay>
      </ActionMenu>
      {signOutOpen ? <SignOutDialog returnFocusRef={triggerRef} onClose={() => setSignOutOpen(false)} /> : null}
    </>
  );
}
