import { InlineMessage } from '@primer/react/experimental';
import { useId } from 'react';
import type { AutoDoneFilter } from '../../ipc/bindings/AutoDoneFilter';
import type { AutoDoneFilterChoices } from '../../ipc/bindings/AutoDoneFilterChoices';
import { describeAutoDoneRule } from './auto-done-sentence';
import styles from './named-rules-message.module.css';
import { RuleSentence } from './rule-sentence';

type NamedRulesMessageProps = {
  variant: 'critical' | 'warning';
  text: string;
  /** The saved rules the text is about. */
  rules: AutoDoneFilter[];
  choices: AutoDoneFilterChoices;
};

/** A message in the rule form about other rules, each named by its sentence. */
export function NamedRulesMessage({ variant, text, rules, choices }: NamedRulesMessageProps) {
  const textId = useId();

  return (
    <InlineMessage variant={variant}>
      <div className={styles.content}>
        <p id={textId} className={styles.line}>
          {text}
        </p>
        <ul aria-labelledby={textId} className={styles.rules}>
          {rules.map((rule) => (
            <li key={rule.id}>
              <RuleSentence parts={describeAutoDoneRule(rule.conditions, choices)} />
            </li>
          ))}
        </ul>
      </div>
    </InlineMessage>
  );
}
