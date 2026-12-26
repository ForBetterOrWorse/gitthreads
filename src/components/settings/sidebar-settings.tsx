import { useCallback } from 'react';
import { ruleId } from '../../inbox/rule-id';
import type { AlertScope } from '../../ipc/bindings/AlertScope';
import { isSidebarRowOn, usePreferencesStore } from '../../store/preferences-store';
import type { SidebarPage } from '../../store/view-store';
import { InboxGroupSettings, type GroupWording, type SwitchWrite } from './inbox-group-settings';
import { SectionIntro } from './section-intro';

const WORDING: GroupWording = {
  doneCaption: 'The Done list shows threads that are marked as done.',
  attentionCaption: "When this is off, the sidebar doesn't show the groups below.",
  ownerGroups: {
    viewer: { name: 'All your repositories', caption: "When this is off, the sidebar doesn't show the repositories below." },
    organizations: { name: 'All organizations', caption: "When this is off, the sidebar doesn't show the organizations below." },
    people: { name: 'All people', caption: "When this is off, the sidebar doesn't show the people below or their repositories." },
  },
};

const NOTIFICATIONS_KEPT = 'These settings only control visibility. Notifications still arrive in Inbox and can still send desktop alerts.';

const INTROS: Record<SidebarPage, string[]> = {
  bookmarked: ['Choose whether Bookmarked shows in the sidebar.', 'This setting only controls visibility. Your bookmarks are kept even when the setting is off.'],
  done: ['Choose whether Done shows in the sidebar.', 'This setting only controls visibility. Your done threads are kept even when the setting is off.'],
  priority: ['Choose which priority lists show in the sidebar.', NOTIFICATIONS_KEPT],
  viewer: ['Choose which of your repositories show in the sidebar.', NOTIFICATIONS_KEPT],
  organizations: ['Choose which organizations and repositories show in the sidebar.', NOTIFICATIONS_KEPT],
  people: ['Choose which people and repositories show in the sidebar.', NOTIFICATIONS_KEPT],
};

export function SidebarIntro({ page }: { page: SidebarPage }) {
  return <SectionIntro paragraphs={INTROS[page]} />;
}

export function SidebarSettings({ page }: { page: SidebarPage }) {
  const sidebarRows = usePreferencesStore((state) => state.sidebarRows);
  const isOn = useCallback((scope: AlertScope, key: string) => isSidebarRowOn(sidebarRows, ruleId(scope, key)), [sidebarRows]);

  function change(writes: SwitchWrite[]) {
    usePreferencesStore.getState().setSidebarRows(writes.map((write) => ({ id: ruleId(write.node.scope, write.node.key), on: write.enabled })));
  }

  return <InboxGroupSettings page={page} isOn={isOn} onChange={change} wording={WORDING} />;
}
