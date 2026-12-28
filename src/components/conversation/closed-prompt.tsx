import { PanelPrompt } from './panel-prompt';

export const CLOSED_TITLE = 'Closed with unmerged commits';

/** Ends the conversation of a pull request that was closed without merging and has no branch to delete, in the place of its PR checks. */
export function ClosedPrompt() {
  return <PanelPrompt title={CLOSED_TITLE} description="This pull request is closed." />;
}
