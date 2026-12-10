import { Stack, Text } from '@primer/react';
import { useCallback } from 'react';
import { ruleId } from '../../inbox/rule-id';
import type { AlertScope } from '../../ipc/bindings/AlertScope';
import { isSidebarRowOn, usePreferencesStore } from '../../store/preferences-store';
import type { AlertPage } from '../../store/view-store';
import { RuleSettings, type RuleWording, type RuleWrite } from './rule-settings';

const WORDING: RuleWording = {
  attentionCaption: "When this is off, the sidebar doesn't show the groups below.",
  ownerGroups: {
    viewer: { name: 'All your repositories', caption: "When this is off, the sidebar doesn't show the repositories below." },
    organizations: { name: 'All organizations', caption: "When this is off, the sidebar doesn't show the organizations below." },
    people: { name: 'All people', caption: "When this is off, the sidebar doesn't show the people below or their repositories." },
  },
  categoryCaptions: { 'team-review-requested': 'Review requests for one of your teams.' },
};

export function SidebarSettings({ page }: { page: AlertPage }) {
  const sidebarRows = usePreferencesStore((state) => state.sidebarRows);
  const isOn = useCallback((scope: AlertScope, key: string) => isSidebarRowOn(sidebarRows, ruleId(scope, key)), [sidebarRows]);

  function change(writes: RuleWrite[]) {
    usePreferencesStore.getState().setSidebarRows(writes.map((write) => ({ id: ruleId(write.node.scope, write.node.key), on: write.enabled })));
  }

  return (
    <Stack gap="spacious">
      <Text as="p">Choose what shows in the sidebar. Notifications still arrive in Inbox, count as unread, and follow your Desktop alerts settings.</Text>
      <RuleSettings page={page} isOn={isOn} onChange={change} wording={WORDING} />
    </Stack>
  );
}
