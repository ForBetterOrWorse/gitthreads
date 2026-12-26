import { useCallback } from 'react';
import { ruleId } from '../../inbox/rule-id';
import type { AlertScope } from '../../ipc/bindings/AlertScope';
import { isSidebarRowOn, usePreferencesStore } from '../../store/preferences-store';
import type { SidebarPage } from '../../store/view-store';
import { InboxGroupSettings, type GroupWording, type SwitchWrite } from './inbox-group-settings';
import { SectionIntro } from './section-intro';

const WORDING: GroupWording = {
  bookmarked: 'Show the Bookmarked list in the sidebar. Your bookmarks are kept when the list is hidden.',
  done: 'Show the Done list, which holds threads marked as done. Your done threads are kept when the list is hidden.',
  needAttention: 'Show activity that asks something of you, such as mentions and review requests. Turning off Need attention also hides its lists.',
  yourPrs: 'Show pull requests you opened.',
  yourIssues: 'Show issues you opened.',
  ownerGroups: {
    viewer: { name: 'All your repositories', description: 'Show repositories you own. Turning off this setting hides all of them.' },
    organizations: { name: 'All organizations', description: 'Show organizations and their repositories. Turning off this setting hides all of them.' },
    people: { name: 'All people', description: 'Show repositories other people own. Turning off this setting hides all of them.' },
  },
};

const NOTIFICATIONS_KEPT = 'These settings only control visibility. Notifications still arrive in Inbox and can still send desktop alerts.';

/** A page with one setting has no intro, because the setting's description says it all. */
const INTROS: Partial<Record<SidebarPage, string[]>> = {
  priority: ['Choose which priority lists show in the sidebar.', NOTIFICATIONS_KEPT],
  viewer: ['Choose which of your repositories show in the sidebar.', NOTIFICATIONS_KEPT],
  organizations: ['Choose which organizations and repositories show in the sidebar.', NOTIFICATIONS_KEPT],
  people: ['Choose which people and repositories show in the sidebar.', NOTIFICATIONS_KEPT],
};

export function SidebarIntro({ page }: { page: SidebarPage }) {
  const paragraphs = INTROS[page];
  return paragraphs ? <SectionIntro paragraphs={paragraphs} /> : null;
}

export function SidebarSettings({ page }: { page: SidebarPage }) {
  const sidebarRows = usePreferencesStore((state) => state.sidebarRows);
  const isOn = useCallback((scope: AlertScope, key: string) => isSidebarRowOn(sidebarRows, ruleId(scope, key)), [sidebarRows]);

  function change(writes: SwitchWrite[]) {
    usePreferencesStore.getState().setSidebarRows(writes.map((write) => ({ id: ruleId(write.node.scope, write.node.key), on: write.enabled })));
  }

  return <InboxGroupSettings page={page} isOn={isOn} onChange={change} wording={WORDING} />;
}
