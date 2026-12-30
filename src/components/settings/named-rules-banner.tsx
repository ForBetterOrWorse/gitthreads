import { Banner, Stack } from '@primer/react';
import type { AutoDoneFilter } from '../../ipc/bindings/AutoDoneFilter';
import type { AutoDoneFilterChoices } from '../../ipc/bindings/AutoDoneFilterChoices';
import { describeAutoDoneRule } from './auto-done-sentence';
import styles from './named-rules-banner.module.css';
import { RuleSentence } from './rule-sentence';

/** A message about other saved rules, which are listed under it. */
export type NamedRulesMessage = { text: string; rules: AutoDoneFilter[] };

type NamedRulesBannerProps = {
  variant: 'critical' | 'warning';
  /** The banner's name for a screen reader. */
  title: string;
  messages: NamedRulesMessage[];
  choices: AutoDoneFilterChoices;
};

/** What the rule form has to say about other rules, each named by its sentence. */
export function NamedRulesBanner({ variant, title, messages, choices }: NamedRulesBannerProps) {
  return (
    <Banner title={title} hideTitle variant={variant}>
      <Stack gap="normal">
        {messages.map(({ text, rules }) => (
          <Stack key={text} gap="tight">
            <p className={styles.line}>{text}</p>
            <ul aria-label={text} className={styles.rules}>
              {rules.map((rule) => (
                <li key={rule.id}>
                  <RuleSentence parts={describeAutoDoneRule(rule.conditions, choices)} />
                </li>
              ))}
            </ul>
          </Stack>
        ))}
      </Stack>
    </Banner>
  );
}
