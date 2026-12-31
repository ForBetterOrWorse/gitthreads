import { ArrowLeftIcon, BellIcon, CheckIcon, DatabaseIcon, GearIcon, GoalIcon, InfoIcon, KeyIcon, RepoIcon, ShieldLockIcon, SidebarExpandIcon } from '@primer/octicons-react';
import { IconButton, Stack, TreeView } from '@primer/react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { focusAfterLastInput, navEntry } from '../../hooks/focus-pane';
import { backShortcut } from '../../hooks/use-back-shortcut';
import { useSessionStore } from '../../store/session-store';
import { useViewStore, type AlertPage, type SettingsSection, type SidebarPage } from '../../store/view-store';
import { FadePanel, FadeStack } from '../fade-panel/fade-panel';
import { KeyboardIcon } from '../keyboard-icon';
import { PRIORITY_ICONS } from '../nav-icons';
import { ScrollContent } from '../scroll-content/scroll-content';
import { SidebarItem } from '../sidebar-tree/sidebar-item';
import { Title } from '../title';
import { AboutHeading, AboutSettings } from './about-settings';
import { AlertIntro, AlertSettings } from './alert-settings';
import { AutoDoneSettings } from './auto-done-settings';
import { DataSettings } from './data-settings';
import { GeneralSettings } from './general-settings';
import { PermissionsIntro, PermissionsSettings } from './permissions-settings';
import { ReplaceTokenForm } from './replace-token-form';
import { ShortcutSettings } from './shortcut-settings';
import { SidebarIntro, SidebarSettings } from './sidebar-settings';
import { ConnectionBanner } from './connection-banner';
import styles from './settings-page.module.css';

type Section = { id: SettingsSection; label: string; icon: ReactNode; rulePage?: { kind: 'alerts'; page: AlertPage } | { kind: 'sidebar'; page: SidebarPage } };

const GENERAL: Section = { id: 'general', label: 'General', icon: <GearIcon /> };
const SHORTCUTS: Section = { id: 'shortcuts', label: 'Keyboard shortcuts', icon: <KeyboardIcon /> };
const AUTO_DONE: Section = { id: 'auto-done', label: 'Auto-done', icon: <CheckIcon /> };
const PERMISSIONS: Section = { id: 'permissions', label: 'Permissions', icon: <ShieldLockIcon /> };
const DATA: Section = { id: 'data', label: 'Data', icon: <DatabaseIcon /> };
const REPLACE_TOKEN: Section = { id: 'replace-token', label: 'Replace token', icon: <KeyIcon /> };
const ABOUT: Section = { id: 'about', label: 'About', icon: <InfoIcon /> };

/** One page per part of the inbox sidebar, so each page stays short. */
const ALERT_SECTIONS: Section[] = [
  { id: 'alerts-bookmarked', label: 'Bookmarked', icon: PRIORITY_ICONS.bookmarked, rulePage: { kind: 'alerts', page: 'bookmarked' } },
  { id: 'alerts-reminders', label: 'Reminders', icon: PRIORITY_ICONS.reminders, rulePage: { kind: 'alerts', page: 'reminders' } },
  { id: 'alerts-priority', label: 'Priority', icon: <GoalIcon />, rulePage: { kind: 'alerts', page: 'priority' } },
  { id: 'alerts-repositories', label: 'Repositories', icon: <RepoIcon />, rulePage: { kind: 'alerts', page: 'repositories' } },
];

const SIDEBAR_SECTIONS: Section[] = [
  { id: 'sidebar-bookmarked', label: 'Bookmarked', icon: PRIORITY_ICONS.bookmarked, rulePage: { kind: 'sidebar', page: 'bookmarked' } },
  { id: 'sidebar-done', label: 'Done', icon: PRIORITY_ICONS.done, rulePage: { kind: 'sidebar', page: 'done' } },
  { id: 'sidebar-priority', label: 'Priority', icon: <GoalIcon />, rulePage: { kind: 'sidebar', page: 'priority' } },
  { id: 'sidebar-repositories', label: 'Repositories', icon: <RepoIcon />, rulePage: { kind: 'sidebar', page: 'repositories' } },
];

/** Named the way the account menu names each screen. */
const BACK_LABELS = { inbox: 'Back to inbox', news: 'Back to GitHub news' } as const;

/** The tree item id. The prefix keeps it unique in the document, where the inbox sidebar's tree stays mounted behind Settings. */
function settingsItemId(id: SettingsSection | 'sidebar' | 'alerts'): string {
  return `settings:${id}`;
}

function SectionItem({ section: { id, label, icon }, current }: { section: Section; current: SettingsSection }) {
  return <SidebarItem id={settingsItemId(id)} label={label} icon={icon} current={current === id} onSelect={() => useViewStore.getState().openSettings(id)} />;
}

/**
 * A row that only folds and unfolds its pages. It starts folded on each visit to Settings, unless the visit opens on one of its pages.
 * Within a visit, only its own rows open its pages, so it is already unfolded when one becomes current.
 */
function SectionGroup({ id, label, icon, sections, current }: { id: 'sidebar' | 'alerts'; label: string; icon: ReactNode; sections: Section[]; current: SettingsSection }) {
  const [expanded, setExpanded] = useState(() => sections.some((section) => section.id === current));
  return (
    <SidebarItem id={settingsItemId(id)} label={label} icon={icon} expansion={{ expanded, onExpandedChange: setExpanded }}>
      <TreeView.SubTree>
        {sections.map((section) => (
          <SectionItem key={section.id} section={section} current={current} />
        ))}
      </TreeView.SubTree>
    </SidebarItem>
  );
}

type SettingsPageProps = {
  showTokenForOAuth?: boolean;
  /** The Back button. The caller closes Settings and returns focus to whatever opened it. */
  onBack: () => void;
};

export function SettingsPage({ showTokenForOAuth = false, onBack }: SettingsPageProps) {
  const section = useViewStore((state) => state.settingsSection);
  const returnScreen = useViewStore((state) => state.settingsReturnScreen);
  const authMethod = useSessionStore((state) => state.session?.authMethod);
  const showToken = authMethod !== 'oauth' || showTokenForOAuth;
  const sections = [GENERAL, SHORTCUTS, ...SIDEBAR_SECTIONS, ...ALERT_SECTIONS, AUTO_DONE, PERMISSIONS, DATA, ...(showToken ? [REPLACE_TOKEN] : []), ABOUT];
  const navRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLElement>(null);
  const autoDoneHeadingRef = useRef<HTMLHeadingElement>(null);

  // The screen that held focus is hidden behind the page, so focus starts on the current page's row, as it does on the other screens.
  useEffect(() => {
    focusAfterLastInput(navEntry(navRef.current));
  }, []);

  // The content column keeps its scroll position across sections, so each section starts at its top.
  useEffect(() => {
    if (contentRef.current) {
      contentRef.current.scrollTop = 0;
    }
  }, [section]);

  return (
    <div className={styles.page}>
      {/* These banners are about the whole app, so they span the window above both panes and stay put while the section changes. */}
      <div className={styles.banner}>
        <ConnectionBanner />
      </div>
      <div className={styles.body}>
        <div className={styles.pane}>
          <Stack direction="horizontal" align="center" gap="condensed" padding="normal">
            <IconButton icon={ArrowLeftIcon} aria-label={BACK_LABELS[returnScreen]} description={BACK_LABELS[returnScreen]} variant="invisible" keybindingHint={backShortcut()} onClick={onBack} />
            <Title level="page" as="h1">
              Settings
            </Title>
          </Stack>
          <nav ref={navRef} aria-label="Settings sections" className={styles.nav}>
            <TreeView aria-label="Settings sections">
              <SectionItem section={GENERAL} current={section} />
              <SectionItem section={SHORTCUTS} current={section} />
              <SectionGroup id="sidebar" label="Sidebar" icon={<SidebarExpandIcon />} sections={SIDEBAR_SECTIONS} current={section} />
              <SectionGroup id="alerts" label="Desktop alerts" icon={<BellIcon />} sections={ALERT_SECTIONS} current={section} />
              <SectionItem section={AUTO_DONE} current={section} />
              <SectionItem section={PERMISSIONS} current={section} />
              <SectionItem section={DATA} current={section} />
              {showToken ? <SectionItem section={REPLACE_TOKEN} current={section} /> : null}
              <SectionItem section={ABOUT} current={section} />
            </TreeView>
          </nav>
        </div>
        <main ref={contentRef} className={styles.content}>
          <ScrollContent contentKey={section}>
            <FadeStack>
              {sections.map(({ id, label, rulePage }) => (
                <FadePanel key={id} active={section === id} unmountWhenHidden>
                  <Stack gap="spacious" className={styles.section}>
                    <Stack gap="normal">
                      <div className={styles.title}>
                        {id === 'about' ? (
                          <AboutHeading />
                        ) : (
                          <Title level="page" as="h2" {...(id === 'auto-done' ? { ref: autoDoneHeadingRef, tabIndex: -1, className: styles.heading } : {})}>
                            {rulePage ? `${rulePage.kind === 'alerts' ? 'Desktop alerts' : 'Sidebar'}: ${label}` : label}
                          </Title>
                        )}
                      </div>
                      {/* Auto-done draws its own intro, so its whole content sits here, at the intro's distance from the title. */}
                      {rulePage?.kind === 'sidebar' ? (
                        <SidebarIntro page={rulePage.page} />
                      ) : rulePage?.kind === 'alerts' ? (
                        <AlertIntro page={rulePage.page} />
                      ) : id === 'auto-done' ? (
                        <AutoDoneSettings headingRef={autoDoneHeadingRef} />
                      ) : id === 'permissions' ? (
                        <PermissionsIntro />
                      ) : null}
                    </Stack>
                    {rulePage?.kind === 'alerts' ? (
                      <AlertSettings page={rulePage.page} />
                    ) : rulePage?.kind === 'sidebar' ? (
                      <SidebarSettings page={rulePage.page} />
                    ) : id === 'replace-token' ? (
                      <ReplaceTokenForm />
                    ) : id === 'auto-done' ? null : id === 'permissions' ? (
                      <PermissionsSettings />
                    ) : id === 'data' ? (
                      <DataSettings />
                    ) : id === 'shortcuts' ? (
                      <ShortcutSettings />
                    ) : id === 'about' ? (
                      <AboutSettings />
                    ) : (
                      <GeneralSettings />
                    )}
                  </Stack>
                </FadePanel>
              ))}
            </FadeStack>
          </ScrollContent>
        </main>
      </div>
    </div>
  );
}
