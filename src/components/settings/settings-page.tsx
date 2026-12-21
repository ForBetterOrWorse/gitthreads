import { ArrowLeftIcon, BellIcon, CheckIcon, DatabaseIcon, GearIcon, InfoIcon, KeyIcon, ShieldLockIcon, SidebarExpandIcon } from '@primer/octicons-react';
import { Heading, IconButton, NavList, Stack } from '@primer/react';
import { useEffect, useRef, type ReactNode } from 'react';
import { backShortcut } from '../../hooks/use-back-shortcut';
import { useSessionStore } from '../../store/session-store';
import { useViewStore, type AlertPage, type AutoDonePage, type SettingsSection } from '../../store/view-store';
import { FadePanel, FadeStack } from '../fade-panel/fade-panel';
import { AboutHeading, AboutSettings } from './about-settings';
import { AlertIntro, AlertSettings } from './alert-settings';
import { AutoDoneIntro, AutoDoneSettings } from './auto-done-settings';
import { DataSettings } from './data-settings';
import { GeneralSettings } from './general-settings';
import { PermissionsIntro, PermissionsSettings } from './permissions-settings';
import { ReplaceTokenForm } from './replace-token-form';
import { SidebarIntro, SidebarSettings } from './sidebar-settings';
import { ConnectionBanner } from './connection-banner';
import styles from './settings-page.module.css';

type Section = { id: SettingsSection; label: string; rulePage?: { kind: 'alerts' | 'sidebar'; page: AlertPage }; autoDonePage?: AutoDonePage };

const GENERAL: Section = { id: 'general', label: 'General' };
const PERMISSIONS: Section = { id: 'permissions', label: 'Permissions' };
const DATA: Section = { id: 'data', label: 'Data' };
const REPLACE_TOKEN: Section = { id: 'replace-token', label: 'Replace token' };
const ABOUT: Section = { id: 'about', label: 'About' };

/** One page per part of the inbox sidebar, so each page stays short. */
const ALERT_SECTIONS: Section[] = [
  { id: 'alerts-bookmarked', label: 'Bookmarked', rulePage: { kind: 'alerts', page: 'bookmarked' } },
  { id: 'alerts-priority', label: 'Priority', rulePage: { kind: 'alerts', page: 'priority' } },
  { id: 'alerts-viewer', label: 'Your repositories', rulePage: { kind: 'alerts', page: 'viewer' } },
  { id: 'alerts-organizations', label: 'Organizations', rulePage: { kind: 'alerts', page: 'organizations' } },
  { id: 'alerts-people', label: 'People', rulePage: { kind: 'alerts', page: 'people' } },
];

const AUTO_DONE_SECTIONS: Section[] = [
  { id: 'auto-done-you', label: 'By you', autoDonePage: 'you' },
  { id: 'auto-done-people', label: 'By other people', autoDonePage: 'people' },
  { id: 'auto-done-bots', label: 'By bots', autoDonePage: 'bots' },
];

const SIDEBAR_SECTIONS: Section[] = [
  { id: 'sidebar-bookmarked', label: 'Bookmarked', rulePage: { kind: 'sidebar', page: 'bookmarked' } },
  { id: 'sidebar-priority', label: 'Priority', rulePage: { kind: 'sidebar', page: 'priority' } },
  { id: 'sidebar-viewer', label: 'Your repositories', rulePage: { kind: 'sidebar', page: 'viewer' } },
  { id: 'sidebar-organizations', label: 'Organizations', rulePage: { kind: 'sidebar', page: 'organizations' } },
  { id: 'sidebar-people', label: 'People', rulePage: { kind: 'sidebar', page: 'people' } },
];

/** Named the way the account menu names each screen. */
const BACK_LABELS = { inbox: 'Back to inbox', news: 'Back to GitHub news' } as const;

function SectionItem({ id, label, current, children }: { id: SettingsSection; label: string; current: SettingsSection; children?: ReactNode }) {
  return (
    <NavList.Item as="button" aria-current={current === id ? 'page' : undefined} onClick={() => useViewStore.getState().openSettings(id)}>
      {children}
      {label}
    </NavList.Item>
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
  const sections = [GENERAL, ...SIDEBAR_SECTIONS, ...ALERT_SECTIONS, ...AUTO_DONE_SECTIONS, PERMISSIONS, DATA, ...(showToken ? [REPLACE_TOKEN] : []), ABOUT];
  const headingRef = useRef<HTMLHeadingElement>(null);
  const contentRef = useRef<HTMLElement>(null);

  // The screen that held focus is hidden behind the page, so focus starts at the page heading.
  useEffect(() => {
    headingRef.current?.focus();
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
            <Heading as="h1" variant="medium" ref={headingRef} tabIndex={-1} className={styles.heading}>
              Settings
            </Heading>
          </Stack>
          <NavList className={styles.nav}>
            <NavList.Heading as="h2" visuallyHidden>
              Settings sections
            </NavList.Heading>
            <SectionItem id={GENERAL.id} label={GENERAL.label} current={section}>
              <NavList.LeadingVisual>
                <GearIcon />
              </NavList.LeadingVisual>
            </SectionItem>
            <NavList.Item>
              <NavList.LeadingVisual>
                <SidebarExpandIcon />
              </NavList.LeadingVisual>
              Sidebar
              <NavList.SubNav>
                {SIDEBAR_SECTIONS.map(({ id, label }) => (
                  <SectionItem key={id} id={id} label={label} current={section} />
                ))}
              </NavList.SubNav>
            </NavList.Item>
            {/* Primer opens the sub-list on its own while one of its pages is current. */}
            <NavList.Item>
              <NavList.LeadingVisual>
                <BellIcon />
              </NavList.LeadingVisual>
              Desktop alerts
              <NavList.SubNav>
                {ALERT_SECTIONS.map(({ id, label }) => (
                  <SectionItem key={id} id={id} label={label} current={section} />
                ))}
              </NavList.SubNav>
            </NavList.Item>
            <NavList.Item>
              <NavList.LeadingVisual>
                <CheckIcon />
              </NavList.LeadingVisual>
              Auto-done
              <NavList.SubNav>
                {AUTO_DONE_SECTIONS.map(({ id, label }) => (
                  <SectionItem key={id} id={id} label={label} current={section} />
                ))}
              </NavList.SubNav>
            </NavList.Item>
            <SectionItem id={PERMISSIONS.id} label={PERMISSIONS.label} current={section}>
              <NavList.LeadingVisual>
                <ShieldLockIcon />
              </NavList.LeadingVisual>
            </SectionItem>
            <SectionItem id={DATA.id} label={DATA.label} current={section}>
              <NavList.LeadingVisual>
                <DatabaseIcon />
              </NavList.LeadingVisual>
            </SectionItem>
            {showToken ? (
              <SectionItem id={REPLACE_TOKEN.id} label={REPLACE_TOKEN.label} current={section}>
                <NavList.LeadingVisual>
                  <KeyIcon />
                </NavList.LeadingVisual>
              </SectionItem>
            ) : null}
            <NavList.Divider />
            <SectionItem id={ABOUT.id} label={ABOUT.label} current={section}>
              <NavList.LeadingVisual>
                <InfoIcon />
              </NavList.LeadingVisual>
            </SectionItem>
          </NavList>
        </div>
        <main ref={contentRef} className={styles.content}>
          <FadeStack>
            {sections.map(({ id, label, rulePage, autoDonePage }) => (
              <FadePanel key={id} active={section === id} unmountWhenHidden>
                <Stack gap="spacious" className={styles.section}>
                  <Stack gap="normal">
                    <div className={styles.title}>
                      {id === 'about' ? (
                        <AboutHeading />
                      ) : (
                        <Heading as="h2" variant="medium">
                          {rulePage ? `${rulePage.kind === 'alerts' ? 'Desktop alerts' : 'Sidebar'}: ${label}` : autoDonePage ? `Auto-done: ${label}` : label}
                        </Heading>
                      )}
                    </div>
                    {rulePage?.kind === 'sidebar' ? <SidebarIntro /> : rulePage?.kind === 'alerts' ? <AlertIntro /> : autoDonePage ? <AutoDoneIntro /> : id === 'permissions' ? <PermissionsIntro /> : null}
                  </Stack>
                  {rulePage?.kind === 'alerts' ? (
                    <AlertSettings page={rulePage.page} />
                  ) : rulePage?.kind === 'sidebar' ? (
                    <SidebarSettings page={rulePage.page} />
                  ) : id === 'replace-token' ? (
                    <ReplaceTokenForm />
                  ) : autoDonePage ? (
                    <AutoDoneSettings page={autoDonePage} />
                  ) : id === 'permissions' ? (
                    <PermissionsSettings />
                  ) : id === 'data' ? (
                    <DataSettings />
                  ) : id === 'about' ? (
                    <AboutSettings />
                  ) : (
                    <GeneralSettings />
                  )}
                </Stack>
              </FadePanel>
            ))}
          </FadeStack>
        </main>
      </div>
    </div>
  );
}
