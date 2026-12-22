import { CheckCircleIcon } from '@primer/octicons-react';
import { IconButton } from '@primer/react';
import { selectOverallState, useGithubStatusStore } from '../../store/github-status-store';
import { useSidebarCollapseStore } from '../../store/sidebar-collapse-store';
import { useViewStore } from '../../store/view-store';
import { describeStatusState } from '../github-status/state-display';

/** Shows GitHub's overall state in the footer. Pressing it opens the status page. */
export function GithubStatusButton() {
  const state = useGithubStatusStore(selectOverallState);
  const openStatus = useViewStore((store) => store.openStatus);
  // Beside the button in the collapsed sidebar's column, where below would cover the next control.
  const tooltipDirection = useSidebarCollapseStore((store) => (store.collapsed ? 'e' : undefined));
  const { icon: StateIcon, summary } = describeStatusState(state);
  const icon = state === 'operational' ? CheckCircleIcon : StateIcon;

  return <IconButton icon={icon} aria-label="GitHub status" description={summary} tooltipDirection={tooltipDirection} variant="invisible" size="small" onClick={openStatus} />;
}
