import { ClockIcon } from '@primer/octicons-react';
import { InfoPopupButton } from '../info-popup-button';

const LABEL = 'Auto-merge enabled';

/** The clock at the end of a stack row. `others` is how many more pull requests of the stack merge together with the row's. */
export function AutoMergeButton({ others }: { others: number }) {
  const text =
    others === 0
      ? 'This pull request will automatically merge when it meets the merge requirements.'
      : `This pull request and ${others} ${others === 1 ? 'other' : 'others'} in the stack will automatically merge when they all meet the merge requirements.`;
  return <InfoPopupButton icon={ClockIcon} label={LABEL} popupLabel={LABEL} title={LABEL} paragraphs={[text]} placement="before" />;
}
