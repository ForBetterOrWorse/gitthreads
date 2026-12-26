import { useCallback, useEffect, useMemo, useState } from 'react';
import { ruleId } from '../../inbox/rule-id';
import type { AlertRule } from '../../ipc/bindings/AlertRule';
import type { AlertScope } from '../../ipc/bindings/AlertScope';
import type { AttentionCategory } from '../../ipc/bindings/AttentionCategory';
import { getAlertRules, setAlertRules } from '../../ipc/commands';
import type { AlertPage } from '../../store/view-store';
import { InboxGroupSettings, type GroupWording, type SwitchWrite } from './inbox-group-settings';
import { SectionIntro } from './section-intro';

const OWN_ALERT_SETTINGS = 'Need attention, Your PRs, and Your issues have their own alert settings.';

const WORDING: GroupWording = {
  bookmarked: 'Send an alert when a bookmarked thread has new activity.',
  reminders: "Send an alert when a reminder is due. Other alert settings don't affect reminders.",
  needAttention: 'Send an alert for activity that asks something of you, such as mentions and review requests.',
  yourPrs: 'Send an alert when a pull request you opened has new activity, a failed workflow run, or is merged or closed.',
  yourIssues: 'Send an alert when an issue you opened has new activity or is closed.',
  // The groups add up, so an owner's switch doesn't stop the alerts the other groups send for the same repositories.
  ownerGroups: {
    viewer: { name: 'All your repositories', description: `Send an alert for new activity in repositories you own. ${OWN_ALERT_SETTINGS}` },
    organizations: { name: 'All organizations', description: `Send an alert for new activity in your organizations' repositories. ${OWN_ALERT_SETTINGS}` },
    people: { name: 'All people', description: `Send an alert for new activity in other people's repositories. ${OWN_ALERT_SETTINGS}` },
  },
};

/** A page with one setting has no intro, because the setting's description says it all. */
export function AlertIntro({ page }: { page: AlertPage }) {
  return page === 'bookmarked' || page === 'reminders' ? null : <SectionIntro paragraphs={['Choose which notifications send a desktop alert.']} />;
}

export function AlertSettings({ page }: { page: AlertPage }) {
  const [rules, setRules] = useState<AlertRule[] | null>(null);
  const [failedIds, setFailedIds] = useState<ReadonlySet<string>>(new Set());
  const enabled = useMemo(() => new Map((rules ?? []).map((rule) => [ruleId(rule.scope, rule.key), rule.enabled])), [rules]);
  // Rust lists every group and category rule. A missing owner or repo rule means On.
  const isOn = useCallback((scope: AlertScope, key: string) => enabled.get(ruleId(scope, key)) ?? true, [enabled]);
  // Only a category Rust lists a rule for can alert, so only those get a row.
  const categories = useMemo(() => (rules ?? []).filter((rule) => rule.scope === 'category').map((rule) => rule.key as AttentionCategory), [rules]);

  useEffect(() => {
    let active = true;
    void getAlertRules().then((loaded) => {
      if (active) {
        setRules(loaded);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  async function change(writes: SwitchWrite[]) {
    // The first write is the switch the user pressed. Its row shows the message.
    const pressed = ruleId(writes[0].node.scope, writes[0].node.key);
    try {
      await setAlertRules(writes.map((write) => ({ scope: write.node.scope, key: write.node.key, enabled: write.enabled })));
    } catch {
      setFailedIds((current) => new Set(current).add(pressed));
      return;
    }
    setFailedIds((current) => {
      const next = new Set(current);
      next.delete(pressed);
      return next;
    });
    const written = new Set(writes.map((write) => ruleId(write.node.scope, write.node.key)));
    setRules((current) => [...(current ?? []).filter((rule) => !written.has(ruleId(rule.scope, rule.key))), ...writes.map((write) => ({ scope: write.node.scope, key: write.node.key, enabled: write.enabled }))]);
  }

  if (!rules) {
    return null;
  }

  return <InboxGroupSettings page={page} isOn={isOn} hasFailed={(scope, key) => failedIds.has(ruleId(scope, key))} onChange={change} wording={WORDING} categories={categories} />;
}
