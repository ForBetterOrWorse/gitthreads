import { KebabHorizontalIcon, TrashIcon } from '@primer/octicons-react';
import { ActionList, ActionMenu, Dialog, IconButton, Stack, Text, ToggleSwitch } from '@primer/react';
import { InlineMessage } from '@primer/react/experimental';
import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { focusAfterLastInput } from '../../hooks/focus-pane';
import type { AutoDoneFilter } from '../../ipc/bindings/AutoDoneFilter';
import type { AutoDoneFilterChoices } from '../../ipc/bindings/AutoDoneFilterChoices';
import { deleteAutoDoneRule, getAutoDoneChoices, getAutoDoneRules, setAutoDoneRuleEnabled } from '../../ipc/commands';
import { AUTO_DONE_RULE_DELETE_FAILED } from '../feedback/github-errors';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { describeAutoDoneRule, sentenceText, type SentencePart } from './auto-done-sentence';
import styles from './auto-done-settings.module.css';
import { SettingSaveError } from './setting-save-error';
import { TitledBox } from './titled-box';

function moreButton(id: number): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-auto-done-rule="${id}"]`);
}

function withId(current: ReadonlySet<number>, id: number, present: boolean): Set<number> {
  const next = new Set(current);
  if (present) {
    next.add(id);
  } else {
    next.delete(id);
  }
  return next;
}

/** A rule's sentence, with the values the user chose set apart from the words around them. */
function RuleSentence({ parts }: { parts: SentencePart[] }) {
  return parts.map(({ text, chosen }, index) =>
    chosen ? (
      <code key={index} className={styles.value}>
        {text}
      </code>
    ) : (
      text
    )
  );
}

type RuleRowProps = {
  id: number;
  sentence: SentencePart[];
  enabled: boolean;
  saveFailed: boolean;
  deleteFailed: boolean;
  onChange: (enabled: boolean) => void;
  onDelete: () => void;
};

function RuleRow({ id, sentence, enabled, saveFailed, deleteFailed, onChange, onDelete }: RuleRowProps) {
  const sentenceId = useId();
  const saveErrorId = useId();
  const deleteErrorId = useId();
  const deleteError = deleteFailed ? AUTO_DONE_RULE_DELETE_FAILED : null;
  useAnnounceOnShow(deleteError);

  return (
    <li>
      <Stack gap="none">
        <Stack direction="horizontal" align="start" justify="space-between" gap={{ narrow: 'condensed', regular: 'spacious' }}>
          <Stack.Item grow className={styles.text}>
            <Text id={sentenceId} size="medium" className={styles.sentence}>
              <RuleSentence parts={sentence} />
            </Text>
          </Stack.Item>
          <Stack.Item shrink={false}>
            <Stack direction="horizontal" align="center" gap="condensed">
              <ToggleSwitch aria-labelledby={sentenceId} aria-describedby={saveFailed ? saveErrorId : undefined} size="small" checked={enabled} onChange={onChange} />
              <ActionMenu>
                <ActionMenu.Anchor>
                  <IconButton
                    icon={KebabHorizontalIcon}
                    aria-label={`More actions for ${sentenceText(sentence)}`}
                    description="More actions"
                    aria-describedby={deleteFailed ? deleteErrorId : undefined}
                    data-auto-done-rule={id}
                    variant="invisible"
                    size="small"
                  />
                </ActionMenu.Anchor>
                <ActionMenu.Overlay align="end" width="small">
                  <ActionList>
                    <ActionList.Item variant="danger" onSelect={onDelete}>
                      <ActionList.LeadingVisual>
                        <TrashIcon />
                      </ActionList.LeadingVisual>
                      Delete
                    </ActionList.Item>
                  </ActionList>
                </ActionMenu.Overlay>
              </ActionMenu>
            </Stack>
          </Stack.Item>
        </Stack>
        <SettingSaveError id={saveErrorId} failed={saveFailed} />
        {deleteError ? (
          <InlineMessage id={deleteErrorId} variant="critical">
            {deleteError}
          </InlineMessage>
        ) : null}
      </Stack>
    </li>
  );
}

type AutoDoneSettingsProps = {
  /** The page's heading, which takes focus when the last rule is deleted. */
  headingRef: RefObject<HTMLHeadingElement | null>;
};

export function AutoDoneSettings({ headingRef }: AutoDoneSettingsProps) {
  const [rules, setRules] = useState<AutoDoneFilter[]>([]);
  const [choices, setChoices] = useState<AutoDoneFilterChoices | null>(null);
  const [saveFailed, setSaveFailed] = useState<ReadonlySet<number>>(new Set());
  const [deleteFailed, setDeleteFailed] = useState<ReadonlySet<number>>(new Set());
  const [confirming, setConfirming] = useState<AutoDoneFilter | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const rulesTitleId = useId();

  useEffect(() => {
    let active = true;
    void Promise.all([getAutoDoneRules(), getAutoDoneChoices()]).then(([loadedRules, loadedChoices]) => {
      if (active) {
        setRules(loadedRules);
        setChoices(loadedChoices);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  async function change(id: number, enabled: boolean) {
    try {
      await setAutoDoneRuleEnabled(id, enabled);
    } catch {
      setSaveFailed((current) => withId(current, id, true));
      return;
    }
    setSaveFailed((current) => withId(current, id, false));
    setRules((current) => current.map((rule) => (rule.id === id ? { ...rule, enabled } : rule)));
  }

  function askToDelete(rule: AutoDoneFilter) {
    returnFocusRef.current = moreButton(rule.id);
    setConfirming(rule);
  }

  // The dialog closes first and returns focus to the rule's button, which is where a failure leaves it.
  async function remove(id: number) {
    setConfirming(null);
    setDeleteFailed((current) => withId(current, id, false));
    try {
      await deleteAutoDoneRule(id);
    } catch {
      setDeleteFailed((current) => withId(current, id, true));
      return;
    }
    const index = rules.findIndex((rule) => rule.id === id);
    const neighbor = rules[index + 1] ?? rules[index - 1];
    focusAfterLastInput(neighbor ? moreButton(neighbor.id) : headingRef.current);
    setRules((current) => current.filter((rule) => rule.id !== id));
  }

  return (
    <Stack gap="spacious">
      <Text as="p" size="medium" className={styles.intro}>
        Rules mark issues and pull requests as done on GitHub and hide them in GitThreads. A rule applies only to activity after you turn it on.
      </Text>
      {choices && rules.length > 0 ? (
        <TitledBox title="Rules" titleId={rulesTitleId}>
          <ul aria-labelledby={rulesTitleId} className={styles.rules}>
            {rules.map((rule) => (
              <RuleRow
                key={rule.id}
                id={rule.id}
                sentence={describeAutoDoneRule(rule.conditions, choices)}
                enabled={rule.enabled}
                saveFailed={saveFailed.has(rule.id)}
                deleteFailed={deleteFailed.has(rule.id)}
                onChange={(enabled) => void change(rule.id, enabled)}
                onDelete={() => askToDelete(rule)}
              />
            ))}
          </ul>
        </TitledBox>
      ) : null}
      {confirming && choices ? (
        <Dialog
          role="alertdialog"
          title="Delete this rule?"
          width="large"
          returnFocusRef={returnFocusRef}
          onClose={() => setConfirming(null)}
          footerButtons={[
            { buttonType: 'default', content: 'Cancel', autoFocus: true, onClick: () => setConfirming(null) },
            { buttonType: 'danger', content: 'Delete', onClick: () => void remove(confirming.id) },
          ]}
        >
          <Stack gap="normal">
            <Text as="p" size="medium" className={styles.line}>
              <RuleSentence parts={describeAutoDoneRule(confirming.conditions, choices)} />.
            </Text>
            <Text as="p" size="medium" className={styles.line}>
              Threads this rule already marked as done stay done.
            </Text>
          </Stack>
        </Dialog>
      ) : null}
    </Stack>
  );
}
