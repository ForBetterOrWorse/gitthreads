import { CheckCircleIcon } from '@primer/octicons-react';
import { IconButton } from '@primer/react';
import { selectOverallState, useGithubStatusStore } from '../../store/github-status-store';
import { useViewStore } from '../../store/view-store';
import { describeStatusState } from '../github-status/state-display';

/** Shows GitHub's overall state in the footer. Pressing it opens the status page. */
export function GithubStatusButton() {
  const state = useGithubStatusStore(selectOverallState);
  const openStatus = useViewStore((store) => store.openStatus);
  const { icon: StateIcon, summary } = describeStatusState(state);
  const icon = state === 'operational' ? CheckCircleIcon : StateIcon;

  return <IconButton icon={icon} aria-label="GitHub status" description={summary} variant="invisible" size="small" onClick={openStatus} />;
}
