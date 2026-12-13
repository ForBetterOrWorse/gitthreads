import { Heading, Stack, Text, ToggleSwitch } from '@primer/react';
import { useEffect, useId, useState } from 'react';
import type { AutoDoneRule } from '../../ipc/bindings/AutoDoneRule';
import type { AutoDoneSetting } from '../../ipc/bindings/AutoDoneSetting';
import { getAutoDoneRules, setAutoDoneRule } from '../../ipc/commands';
import styles from './auto-done-settings.module.css';

type RuleRow = { rule: AutoDoneRule; label: string; caption?: string };

const GROUPS: { heading: string; rows: RuleRow[] }[] = [
  {
    heading: 'Yours',
    rows: [
      { rule: 'your-pr-merged', label: 'Pull requests merged', caption: 'Merged pull requests are marked as done after their branch is deleted.' },
      { rule: 'your-pr-closed', label: 'Pull requests closed' },
      { rule: 'your-issue-closed', label: 'Issues closed' },
    ],
  },
  {
    heading: 'Others',
    rows: [
      { rule: 'other-pr-merged', label: 'Pull requests merged' },
      { rule: 'other-pr-closed', label: 'Pull requests closed' },
      { rule: 'other-issue-closed', label: 'Issues closed' },
    ],
  },
];

export function AutoDoneIntro() {
  return (
    <Stack gap="condensed">
      <Text as="p" size="medium" className={styles.intro}>
        When a pull request or issue is closed or merged, GitThreads marks it as done on GitHub. Threads that mention you stay in your inbox.
      </Text>
      <Text as="p" size="medium" className={styles.intro}>
        These settings apply only to new activity after you turn them on.
      </Text>
    </Stack>
  );
}

type AutoDoneRowProps = RuleRow & { headingId: string; checked: boolean; onChange: (rule: AutoDoneRule, enabled: boolean) => void };

function AutoDoneRow({ rule, label, caption, headingId, checked, onChange }: AutoDoneRowProps) {
  const labelId = useId();
  const captionId = useId();

  return (
    <li className={styles.row}>
      <Stack gap="none">
        <Stack direction="horizontal" align="center" justify="space-between" gap="spacious">
          <Text id={labelId} size="medium">
            {label}
          </Text>
          <ToggleSwitch aria-labelledby={`${headingId} ${labelId}`} aria-describedby={caption ? captionId : undefined} size="small" checked={checked} onChange={(next) => onChange(rule, next)} />
        </Stack>
        {caption ? (
          <Text id={captionId} size="small" className={styles.caption}>
            {caption}
          </Text>
        ) : null}
      </Stack>
    </li>
  );
}

function AutoDoneGroup({ heading, rows, isOn, onChange }: { heading: string; rows: RuleRow[]; isOn: (rule: AutoDoneRule) => boolean; onChange: (rule: AutoDoneRule, enabled: boolean) => void }) {
  const headingId = useId();

  return (
    <Stack gap="condensed">
      <Heading as="h3" variant="small" id={headingId}>
        {heading}
      </Heading>
      <ul className={styles.list}>
        {rows.map((row) => (
          <AutoDoneRow key={row.rule} {...row} headingId={headingId} checked={isOn(row.rule)} onChange={onChange} />
        ))}
      </ul>
    </Stack>
  );
}

export function AutoDoneSettings() {
  const [settings, setSettings] = useState<AutoDoneSetting[] | null>(null);

  useEffect(() => {
    let active = true;
    void getAutoDoneRules().then((loaded) => {
      if (active) {
        setSettings(loaded);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  async function change(rule: AutoDoneRule, enabled: boolean) {
    await setAutoDoneRule(rule, enabled);
    setSettings((current) => {
      if (current === null) {
        throw new Error('The switches render only after the settings load.');
      }
      return current.map((setting) => (setting.rule === rule ? { rule, enabled } : setting));
    });
  }

  if (!settings) {
    return null;
  }

  const isOn = (rule: AutoDoneRule) => settings.some((setting) => setting.rule === rule && setting.enabled);

  return (
    <Stack gap="spacious">
      {GROUPS.map((group) => (
        <AutoDoneGroup key={group.heading} {...group} isOn={isOn} onChange={(rule, enabled) => void change(rule, enabled)} />
      ))}
    </Stack>
  );
}
