import { BaseStyles, ThemeProvider } from '@primer/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppShell } from './components/app-shell/app-shell';
import { CommandPalette } from './components/command-palette/command-palette';
import { ReminderDialog } from './components/dialogs/reminder-dialog';
import { ShortcutsDialog } from './components/dialogs/shortcuts-dialog';
import { FadePanel, FadeStack } from './components/fade-panel/fade-panel';
import { KeySequenceHint } from './components/key-sequence-hint/key-sequence-hint';
import { GithubStatusPage } from './components/github-status/github-status-page';
import { LiveRegion } from './components/live-region/live-region';
import { AccountMenu } from './components/nav-tree/account-menu';
import { NoticePill } from './components/notice/notice-pill';
import { OutOfDateScreen } from './components/out-of-date/out-of-date-screen';
import { SettingsPage } from './components/settings/settings-page';
import { SignInScreen } from './components/sign-in/sign-in-screen';
import { focusPane, focusWithRing } from './hooks/focus-pane';
import { useBackShortcut } from './hooks/use-back-shortcut';
import { handleAlertClick } from './inbox/handle-alert-click';
import { isOn } from './inbox/sidebar-rows';
import { useKeyboardShortcuts } from './hooks/use-keyboard-shortcuts';
import { useZoom } from './hooks/use-zoom';
import type { LaunchState } from './ipc/bindings/LaunchState';
import { firstScreenRendered, getLaunchState, getSavedView, setYourPrsShown } from './ipc/commands';
import { onAlertClicked, onReplaceRequested } from './ipc/events';
import { stopListening } from './ipc/stop-listening';
import { useAppUpdateStore } from './store/app-update-store';
import { useInboxStore } from './store/inbox-store';
import { usePreferencesStore, type ColorModePreference } from './store/preferences-store';
import { answerReplaceRequest } from './store/replace-request';
import { isRestoring, useRestoreStore } from './store/restore-store';
import { restoreView } from './store/saved-view';
import { useSessionStore } from './store/session-store';
import { useViewStore, type SettingsSection } from './store/view-store';
import { useWindowVisibilityStore } from './store/window-visibility-store';

const PRIMER_COLOR_MODE = { auto: 'auto', light: 'day', dark: 'night', dark_dimmed: 'night' } as const satisfies Record<ColorModePreference, string>;

/** Dark dimmed applies only when chosen. System's dark side stays plain Dark. */
function nightSchemeFor(colorMode: ColorModePreference): string {
  return colorMode === 'dark_dimmed' ? 'dark_dimmed' : 'dark';
}

function SignedInApp() {
  const session = useSessionStore((state) => state.session);
  const [showTokenForOAuth, setShowTokenForOAuth] = useState(false);
  const [settingsVisit, setSettingsVisit] = useState(0);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const screen = useViewStore((state) => state.screen);
  const shortcutsReturnFocusRef = useRef<HTMLElement | null>(null);
  const settingsReturnFocusRef = useRef<HTMLElement | null>(null);

  const openShortcuts = useCallback((returnFocus: HTMLElement | null) => {
    shortcutsReturnFocusRef.current = returnFocus;
    setShortcutsOpen(true);
  }, []);
  const openSettings = useCallback((returnFocus: HTMLElement | null, section: SettingsSection = 'general') => {
    settingsReturnFocusRef.current = returnFocus;
    setShowTokenForOAuth(false);
    setSettingsVisit((visit) => visit + 1);
    useViewStore.getState().openSettings(section);
  }, []);
  useKeyboardShortcuts({ onShowShortcuts: openShortcuts, onOpenSettings: openSettings });

  // The app shell stays mounted behind Settings, so the element that opened Settings can take focus back. Only Back returns
  // there: a screen shortcut focuses the sidebar of the screen it picks, and a desktop alert focuses its item.
  const closeSettings = useCallback(() => {
    useViewStore.getState().closeSettings();
    requestAnimationFrame(() => {
      if (settingsReturnFocusRef.current?.isConnected) {
        focusWithRing(settingsReturnFocusRef.current);
      } else {
        focusPane('navigation');
      }
    });
  }, []);

  const closeStatus = useCallback(() => {
    useViewStore.getState().closeStatus();
    requestAnimationFrame(() => focusPane('navigation'));
  }, []);

  // Listened for only while signed in: signing in sends the user to the browser, so the sign-in screen is never replaced.
  useEffect(() => {
    const unlisten = onReplaceRequested(answerReplaceRequest);
    return () => stopListening(unlisten);
  }, []);

  // Rust asks GitHub about workflow approvals only while the Your PRs row is on.
  const yourPrsShown = usePreferencesStore((state) => isOn(state.sidebarRows, 'group', 'your-prs'));
  useEffect(() => {
    void setYourPrsShown(yourPrsShown);
  }, [yourPrsShown]);

  useBackShortcut(screen === 'settings' ? closeSettings : screen === 'status' ? closeStatus : undefined);

  function openReplaceToken(returnFocus: HTMLElement | null) {
    settingsReturnFocusRef.current = returnFocus;
    setShowTokenForOAuth(true);
    setSettingsVisit((visit) => visit + 1);
    useViewStore.getState().openSettings('replace-token');
  }

  if (!session?.account) {
    return null;
  }

  return (
    <>
      <FadeStack>
        {/* The app shell hosts both the inbox and the news screen. */}
        <FadePanel active={screen === 'inbox' || screen === 'news'}>
          <AppShell navFooter={<AccountMenu account={session.account} onShowSettings={openSettings} onShowShortcuts={openShortcuts} />} onReplaceToken={openReplaceToken} />
        </FadePanel>
        <FadePanel active={screen === 'settings'} unmountWhenHidden>
          <SettingsPage key={settingsVisit} showTokenForOAuth={showTokenForOAuth} onBack={closeSettings} />
        </FadePanel>
        <FadePanel active={screen === 'status'} unmountWhenHidden>
          <GithubStatusPage onBack={closeStatus} />
        </FadePanel>
      </FadeStack>
      <KeySequenceHint />
      <ReminderDialog />
      <CommandPalette />
      {shortcutsOpen ? (
        <ShortcutsDialog
          returnFocusRef={shortcutsReturnFocusRef}
          onClose={() => setShortcutsOpen(false)}
          onOpenSettings={() => {
            setShortcutsOpen(false);
            openSettings(shortcutsReturnFocusRef.current, 'shortcuts');
          }}
        />
      ) : null}
    </>
  );
}

export function App() {
  const [launch, setLaunch] = useState<LaunchState | null>(null);
  const status = useSessionStore((state) => state.session?.status);
  const colorMode = usePreferencesStore((state) => state.colorMode);
  const inboxLoaded = useInboxStore((state) => state.loaded);
  const restoring = useRestoreStore(isRestoring);

  // ThemeProvider scopes tokens to its own wrapper, so <html> (page background) is kept in step here.
  useEffect(() => {
    const root = document.documentElement.dataset;
    root.colorMode = colorMode === 'dark_dimmed' ? 'dark' : colorMode;
    root.darkTheme = nightSchemeFor(colorMode);
  }, [colorMode]);

  // Before the launch state is read, so the first screen renders at the right size.
  useZoom();

  // A page that replaces another has its view put back before the launch state lets the signed-in screens mount.
  useEffect(() => {
    let current = true;
    void Promise.all([getLaunchState(), getSavedView()]).then(([state, saved]) => {
      if (!current) {
        return;
      }
      if (saved !== null) {
        restoreView(saved);
      }
      setLaunch(state);
    });
    return () => {
      current = false;
    };
  }, []);

  // Rust keeps this page out of sight until its first screen has real content, so a page that replaces another on
  // sign-in or sign-out never shows blank. Effects run after the children's, so the screen is already committed.
  const firstScreenReady = launch === 'outOfDate' || status === 'signedOut' || status === 'tokenInvalid' || (status === 'signedIn' && inboxLoaded && !restoring);
  useEffect(() => {
    if (firstScreenReady) {
      void firstScreenRendered();
    }
  }, [firstScreenReady]);

  // Read only after a ready launch: a failed read falls back to the sign-in screen, which an out-of-date app must not show.
  useEffect(() => {
    if (launch !== 'ready') {
      return undefined;
    }
    const { load, subscribe } = useSessionStore.getState();
    const unlisten = subscribe();
    load().catch(() => useSessionStore.setState({ session: { status: 'signedOut', account: null, authMethod: null, tokenExpiresAt: null, mockMode: false } }));
    return () => stopListening(unlisten);
  }, [launch]);

  // Independent of the session: the check for a new version waits for a visible window on every screen.
  useEffect(() => {
    const unlisten = useWindowVisibilityStore.getState().subscribe();
    return () => stopListening(unlisten);
  }, []);

  // Independent of the session: a version that becomes ready while signed out shows after sign-in.
  useEffect(() => {
    const { load, subscribe } = useAppUpdateStore.getState();
    const unlisten = subscribe();
    void load();
    return () => stopListening(unlisten);
  }, []);

  useEffect(() => {
    if (launch !== 'ready') {
      return undefined;
    }
    const unlisten = onAlertClicked(handleAlertClick);
    return () => stopListening(unlisten);
  }, [launch]);

  return (
    <ThemeProvider colorMode={PRIMER_COLOR_MODE[colorMode]} nightScheme={nightSchemeFor(colorMode)}>
      <BaseStyles>
        <LiveRegion />
        {launch === 'outOfDate' ? <OutOfDateScreen /> : null}
        {status === 'signedIn' ? <SignedInApp /> : null}
        {status === 'signedOut' || status === 'tokenInvalid' ? <SignInScreen /> : null}
        <NoticePill />
      </BaseStyles>
    </ThemeProvider>
  );
}
