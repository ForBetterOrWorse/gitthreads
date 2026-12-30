import { Banner, Stack } from '@primer/react';
import type { AutoDoneFilter } from '../../ipc/bindings/AutoDoneFilter';
import type { AutoDoneFilterChoices } from '../../ipc/bindings/AutoDoneFilterChoices';
import type { ExistingRulesText } from '../feedback/github-errors';
import { describeAutoDoneRule } from './auto-done-sentence';
import styles from './existing-rules-banner.module.css';
import { RuleSentence } from './rule-sentence';

type ExistingRulesBannerProps = {
  variant: 'critical' | 'warning';
  text: ExistingRulesText;
  rules: AutoDoneFilter[];
  choices: AutoDoneFilterChoices;
};

/** What the rule form has to say about existing rules: the title, each rule's sentence, then what to do next. */
export function ExistingRulesBanner({ variant, text, rules, choices }: ExistingRulesBannerProps) {
  return (
    <Banner title={text.title} variant={variant}>
      <Stack gap="condensed">
        <ul aria-label={text.title} className={styles.rules}>
          {rules.map((rule) => (
            <li key={rule.id}>
              <RuleSentence parts={describeAutoDoneRule(rule.conditions, choices)} />
            </li>
          ))}
        </ul>
        <p className={styles.next}>{text.next}</p>
      </Stack>
    </Banner>
  );
}
