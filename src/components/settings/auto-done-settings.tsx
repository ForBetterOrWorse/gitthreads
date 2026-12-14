import { CheckCircleIcon, TrashIcon } from '@primer/octicons-react';
import { Banner, Button, Heading, IconButton, Label, Stack, Text, ToggleSwitch } from '@primer/react';
import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { AutoDonePage } from '../../store/view-store';
import type { AutoDoneBot } from '../../ipc/bindings/AutoDoneBot';
import type { AutoDoneRule } from '../../ipc/bindings/AutoDoneRule';
import type { AutoDoneSetting } from '../../ipc/bindings/AutoDoneSetting';
import { addAutoDoneBot, getAutoDoneBots, getAutoDoneRules, removeAutoDoneBot, setAutoDoneBotRule, setAutoDoneRule } from '../../ipc/commands';
import { BOT_ADDED_TAG, describeBotAdded, describeBotRemoved } from '../feedback/github-errors';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { AddBotField } from './add-bot-field';
import styles from './auto-done-settings.module.css';
import { SettingSaveError } from './setting-save-error';

type RuleRow = { rule: AutoDoneRule; label: string; caption?: string };
type RuleKind = 'pr-opened' | 'pr-merged' | 'pr-closed' | 'issue-opened' | 'issue-closed';

const OPENED_CAPTION = 'Threads that request your review, assign you, or mention you stay in your inbox.';

const KIND_LABELS: [RuleKind, string][] = [
  ['pr-opened', 'Pull requests opened'],
  ['pr-merged', 'Pull requests merged'],
  ['pr-closed', 'Pull requests closed'],
  ['issue-opened', 'Issues opened'],
  ['issue-closed', 'Issues closed'],
];

function rowsFor(prefix: 'other' | 'bot'): RuleRow[] {
  return KIND_LABELS.map(([kind, label]) => ({
    rule: `${prefix}-${kind}` as AutoDoneRule,
    label,
    caption: kind.endsWith('opened') ? OPENED_CAPTION : undefined,
  }));
}

const GROUPS: Record<AutoDonePage, { heading: string; caption?: string; rows: RuleRow[] }> = {
  you: {
    heading: 'Opened by you',
    rows: [
      { rule: 'your-pr-merged', label: 'Pull requests merged', caption: 'Merged pull requests are marked as done after their branch is deleted.' },
      { rule: 'your-pr-closed', label: 'Pull requests closed' },
      { rule: 'your-issue-closed', label: 'Issues closed' },
    ],
  },
  people: { heading: 'Opened by other people', rows: rowsFor('other') },
  bots: { heading: 'Default', caption: 'Applies to every bot that has no custom rule.', rows: rowsFor('bot') },
};

export function AutoDoneIntro() {
  return (
    <Stack gap="condensed">
      <Text as="p" size="medium" className={styles.intro}>
        When a pull request or issue is opened, closed, or merged, GitThreads marks it as done on GitHub. Threads that request your review, assign you, or mention you stay in your inbox.
      </Text>
      <Text as="p" size="medium" className={styles.intro}>
        These settings apply only to new activity after you turn them on.
      </Text>
    </Stack>
  );
}

type AutoDoneRowProps = RuleRow & { headingId: string; checked: boolean; failed: boolean; onChange: (rule: AutoDoneRule, enabled: boolean) => void };

function AutoDoneRow({ rule, label, caption, headingId, checked, failed, onChange }: AutoDoneRowProps) {
  const labelId = useId();
  const captionId = useId();
  const errorId = useId();

  return (
    <li className={styles.row}>
      <Stack gap="none">
        <Stack direction="horizontal" align="center" justify="space-between" gap="spacious">
          <Text id={labelId} size="medium">
            {label}
          </Text>
          <ToggleSwitch
            aria-labelledby={`${headingId} ${labelId}`}
            aria-describedby={failed ? (caption ? `${captionId} ${errorId}` : errorId) : caption ? captionId : undefined}
            size="small"
            checked={checked}
            onChange={(next) => onChange(rule, next)}
          />
        </Stack>
        {caption ? (
          <Text id={captionId} size="small" className={styles.caption}>
            {caption}
          </Text>
        ) : null}
        <SettingSaveError id={errorId} failed={failed} />
      </Stack>
    </li>
  );
}

type AutoDoneGroupProps = {
  heading: string;
  level?: 'h3' | 'h4';
  caption?: string;
  /** Sits beside the heading, such as the Added tag. */
  tag?: ReactNode;
  action?: ReactNode;
  rows: RuleRow[];
  isOn: (rule: AutoDoneRule) => boolean;
  hasFailed: (rule: AutoDoneRule) => boolean;
  onChange: (rule: AutoDoneRule, enabled: boolean) => void;
};

function AutoDoneGroup({ heading, level = 'h3', caption, tag, action, rows, isOn, hasFailed, onChange }: AutoDoneGroupProps) {
  const headingId = useId();

  return (
    <Stack gap="condensed">
      <Stack gap="none">
        <Stack direction="horizontal" align="center" justify="space-between" gap="condensed">
          <Stack direction="horizontal" align="center" gap="condensed">
            <Heading as={level} variant="small" id={headingId} className={level === 'h4' ? styles.subheading : undefined}>
              {heading}
            </Heading>
            {tag}
          </Stack>
          {action}
        </Stack>
        {caption ? (
          <Text as="p" size="small" className={styles.caption}>
            {caption}
          </Text>
        ) : null}
      </Stack>
      <ul className={styles.list}>
        {rows.map((row) => (
          <AutoDoneRow key={row.rule} {...row} headingId={headingId} checked={isOn(row.rule)} failed={hasFailed(row.rule)} onChange={onChange} />
        ))}
      </ul>
    </Stack>
  );
}

function BotSection({
  bot,
  added,
  removeFailed,
  hasFailed,
  onChange,
  onRemove,
}: {
  bot: AutoDoneBot;
  added: boolean;
  removeFailed: boolean;
  hasFailed: (rule: AutoDoneRule) => boolean;
  onChange: (rule: AutoDoneRule, enabled: boolean) => void;
  onRemove: () => void;
}) {
  const errorId = useId();

  return (
    <Stack gap="condensed">
      <AutoDoneGroup
        heading={bot.login}
        level="h4"
        tag={
          added ? (
            <Label variant="success" className={styles.addedTag}>
              <CheckCircleIcon size={12} />
              {BOT_ADDED_TAG}
            </Label>
          ) : undefined
        }
        action={<IconButton size="small" icon={TrashIcon} aria-label={`Remove ${bot.login}`} aria-describedby={removeFailed ? errorId : undefined} onClick={onRemove} />}
        rows={rowsFor('bot')}
        isOn={(rule) => bot.rules.some((setting) => setting.rule === rule && setting.enabled)}
        hasFailed={hasFailed}
        onChange={onChange}
      />
      <SettingSaveError id={errorId} failed={removeFailed} />
    </Stack>
  );
}

function loaded<T>(current: T[] | null): T[] {
  if (current === null) {
    throw new Error('The controls render only after the settings load.');
  }
  return current;
}

function withoutKey(current: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(current);
  next.delete(key);
  return next;
}

export function AutoDoneSettings({ page }: { page: AutoDonePage }) {
  const [settings, setSettings] = useState<AutoDoneSetting[] | null>(null);
  const [bots, setBots] = useState<AutoDoneBot[] | null>(null);
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const [adding, setAdding] = useState(false);
  const [addedLogin, setAddedLogin] = useState<string | null>(null);
  const [removedLogin, setRemovedLogin] = useState<string | null>(null);
  const addInput = useRef<HTMLInputElement | null>(null);
  const addButton = useRef<HTMLButtonElement | null>(null);
  const wasAdding = useRef(false);

  useEffect(() => {
    let active = true;
    void Promise.all([getAutoDoneRules(), getAutoDoneBots()]).then(([loadedRules, loadedBots]) => {
      if (active) {
        setSettings(loadedRules);
        setBots(loadedBots);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  function markResult(key: string, ok: boolean) {
    setFailed((current) => (ok ? withoutKey(current, key) : new Set(current).add(key)));
  }

  async function change(rule: AutoDoneRule, enabled: boolean) {
    try {
      await setAutoDoneRule(rule, enabled);
    } catch {
      markResult(rule, false);
      return;
    }
    markResult(rule, true);
    setSettings((current) => loaded(current).map((setting) => (setting.rule === rule ? { rule, enabled } : setting)));
  }

  async function changeBot(login: string, rule: AutoDoneRule, enabled: boolean) {
    const key = `${login}:${rule}`;
    try {
      await setAutoDoneBotRule(login, rule, enabled);
    } catch {
      markResult(key, false);
      return;
    }
    markResult(key, true);
    setBots((current) => loaded(current).map((bot) => (bot.login === login ? { ...bot, rules: bot.rules.map((setting) => (setting.rule === rule ? { rule, enabled } : setting)) } : bot)));
  }

  async function addBot(login: string): Promise<boolean> {
    try {
      await addAutoDoneBot(login);
      // The new bot goes last so it is easy to find; the next visit sorts by name.
      const reloaded = await getAutoDoneBots();
      setBots([...reloaded.filter((bot) => bot.login !== login), ...reloaded.filter((bot) => bot.login === login)]);
    } catch {
      markResult('add', false);
      return false;
    }
    markResult('add', true);
    setAddedLogin(login);
    setRemovedLogin(null);
    setAdding(false);
    return true;
  }

  async function removeBot(login: string) {
    const key = `remove:${login}`;
    try {
      await removeAutoDoneBot(login);
    } catch {
      markResult(key, false);
      return;
    }
    markResult(key, true);
    setBots((current) => loaded(current).filter((bot) => bot.login !== login));
    setRemovedLogin(login);
    setAddedLogin((current) => (current === login ? null : current));
    (addButton.current ?? addInput.current)?.focus();
  }

  function dismissRemoved() {
    setRemovedLogin(null);
    (addButton.current ?? addInput.current)?.focus();
  }

  function stopAdding() {
    setAdding(false);
  }

  // The button and the field swap places, so focus follows the control the user just used.
  useEffect(() => {
    if (adding) {
      addInput.current?.focus();
    } else if (wasAdding.current) {
      addButton.current?.focus();
    }
    wasAdding.current = adding;
  }, [adding]);

  useAnnounceOnShow(addedLogin === null ? null : describeBotAdded(addedLogin));
  useAnnounceOnShow(removedLogin === null ? null : describeBotRemoved(removedLogin));

  if (!settings || !bots) {
    return null;
  }

  const isOn = (rule: AutoDoneRule) => settings.some((setting) => setting.rule === rule && setting.enabled);

  return (
    <Stack gap="spacious">
      <AutoDoneGroup {...GROUPS[page]} isOn={isOn} hasFailed={(rule) => failed.has(rule)} onChange={(rule, enabled) => void change(rule, enabled)} />
      {page === 'bots' ? (
        <Stack gap="normal">
          <Stack gap="none">
            <Heading as="h3" variant="small">
              Custom rules
            </Heading>
            <Text as="p" size="small" className={styles.caption}>
              Each bot you add here uses its own switches instead of the default switches.
            </Text>
          </Stack>
          {bots.map((bot) => (
            <BotSection
              key={bot.login}
              bot={bot}
              added={bot.login === addedLogin}
              removeFailed={failed.has(`remove:${bot.login}`)}
              hasFailed={(rule) => failed.has(`${bot.login}:${rule}`)}
              onChange={(rule, enabled) => void changeBot(bot.login, rule, enabled)}
              onRemove={() => void removeBot(bot.login)}
            />
          ))}
          {removedLogin ? (
            <Banner title="Bot removed" hideTitle variant="success" onDismiss={dismissRemoved}>
              <Banner.Description>{describeBotRemoved(removedLogin)}</Banner.Description>
            </Banner>
          ) : null}
          {adding ? (
            <Stack gap="normal">
              <AddBotField listed={bots.map((bot) => bot.login)} onAdd={addBot} failed={failed.has('add')} inputRef={addInput} />
              <div>
                <Button size="small" onClick={stopAdding}>
                  Cancel
                </Button>
              </div>
            </Stack>
          ) : (
            <div>
              <Button ref={addButton} onClick={() => setAdding(true)}>
                Add custom rule
              </Button>
            </div>
          )}
        </Stack>
      ) : null}
    </Stack>
  );
}
