import type { ReactNode } from 'react';
import { PanelPrompt } from './panel-prompt';

export const CLOSED_TITLE = 'Closed with unmerged commits';

/** Ends the conversation of a pull request that was closed without merging and has no branch to delete, in the place of its PR checks. `footer` holds its stack. */
export function ClosedPrompt({ footer }: { footer?: ReactNode }) {
  return <PanelPrompt title={CLOSED_TITLE} description="This pull request is closed." footer={footer} />;
}
