import { Stack, Text } from '@primer/react';
import { useCallback } from 'react';
import { ruleId } from '../../inbox/rule-id';
import type { AlertScope } from '../../ipc/bindings/AlertScope';
import { isSidebarRowOn, usePreferencesStore } from '../../store/preferences-store';
import type { SidebarPage } from '../../store/view-store';
import styles from './sidebar-settings.module.css';
import { InboxGroupSettings, type GroupWording, type SwitchWrite } from './inbox-group-settings';

const WORDING: GroupWording = {
  doneCaption: 'The Done list shows threads that are marked as done.',
  attentionCaption: "When this is off, the sidebar doesn't show the groups below.",
  ownerGroups: {
    viewer: { name: 'All your repositories', caption: "When this is off, the sidebar doesn't show the repositories below." },
    organizations: { name: 'All organizations', caption: "When this is off, the sidebar doesn't show the organizations below." },
    people: { name: 'All people', caption: "When this is off, the sidebar doesn't show the people below or their repositories." },
  },
};

export function SidebarIntro() {
  return (
    <Stack gap="condensed">
      <Text as="p" size="medium" className={styles.intro}>
        Choose what shows in the sidebar.
      </Text>
      <Text as="p" size="medium" className={styles.intro}>
        Notifications still arrive in Inbox, count as unread, and follow your Desktop alerts settings.
      </Text>
    </Stack>
  );
}

export function SidebarSettings({ page }: { page: SidebarPage }) {
  const sidebarRows = usePreferencesStore((state) => state.sidebarRows);
  const isOn = useCallback((scope: AlertScope, key: string) => isSidebarRowOn(sidebarRows, ruleId(scope, key)), [sidebarRows]);

  function change(writes: SwitchWrite[]) {
    usePreferencesStore.getState().setSidebarRows(writes.map((write) => ({ id: ruleId(write.node.scope, write.node.key), on: write.enabled })));
  }

  return <InboxGroupSettings page={page} isOn={isOn} onChange={change} wording={WORDING} />;
}
