import type { SentencePart } from './auto-done-sentence';
import { ChosenValue } from './chosen-value';

/** A rule's sentence, with the values the user chose set apart from the words around them. */
export function RuleSentence({ parts }: { parts: SentencePart[] }) {
  return parts.map(({ text, chosen }, index) =>
    chosen ? (
      <ChosenValue key={index} field={chosen}>
        {text}
      </ChosenValue>
    ) : (
      text
    )
  );
}
