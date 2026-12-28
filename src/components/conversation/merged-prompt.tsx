import { GitMergeIcon } from '@primer/octicons-react';
import type { ReactNode } from 'react';
import { PanelPrompt } from './panel-prompt';

export const MERGED_TITLE = 'Pull request successfully merged and closed';

/** Closes the conversation of a merged pull request that has no branch to delete, in the place of its PR checks. `footer` holds its stack. */
export function MergedPrompt({ footer }: { footer?: ReactNode }) {
  return <PanelPrompt tile={{ icon: <GitMergeIcon size={24} />, tone: 'done' }} borderTone="done" title={MERGED_TITLE} description="You're all set — the branch has been merged." footer={footer} />;
}
