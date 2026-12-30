import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ThreadDetails } from '../../ipc/bindings/ThreadDetails';
import { useViewStore } from '../../store/view-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { makeThread } from './conversation-fixtures';
import { DetailsDrawer } from './details-drawer';

const NO_DETAILS: ThreadDetails = { reviewers: [], assignees: [], projects: null, milestone: null, linkedItems: [], branches: null };
const ROADMAP = { title: 'Roadmap', status: 'In Progress', url: 'https://github.com/orgs/acme/projects/1' };

function renderDrawer(hasHiddenProjectChanges = false) {
  render(<DetailsDrawer thread={makeThread()} openKey="t1" hasHiddenProjectChanges={hasHiddenProjectChanges} statedAbove={[]} />);
}

describe('DetailsDrawer', () => {
  beforeEach(() => {
    useViewStore.setState({ detailsOpen: true });
  });

  it.each([
    { name: 'list the projects while the setting is on', projects: [ROADMAP], hidden: false, shown: ['Roadmap', 'In Progress'], settingsLink: false },
    { name: 'point to the setting while it is off and project changes are hidden', projects: null, hidden: true, shown: ['Read project changes is off'], settingsLink: true },
    { name: 'leave projects out while the setting is off and nothing is hidden', projects: null, hidden: false, shown: ['No details'], settingsLink: false },
  ])('should $name', async ({ projects, hidden, shown, settingsLink }) => {
    installTauriMocks({ fetch_thread_details: () => ({ ...NO_DETAILS, projects }) });
    renderDrawer(hidden);

    for (const text of shown) {
      expect(await screen.findByText(text, { exact: false })).toBeInTheDocument();
    }
    expect(screen.queryByRole('button', { name: 'Open Permissions settings' }) !== null).toBe(settingsLink);
    expect(screen.queryByRole('heading', { name: 'Projects' }) !== null).toBe(projects !== null || hidden);
  });

  it('should ask for the details only once the drawer opens', async () => {
    const fetchDetails = vi.fn(() => NO_DETAILS);
    installTauriMocks({ fetch_thread_details: fetchDetails });
    useViewStore.setState({ detailsOpen: false });
    renderDrawer();
    await act(async () => undefined);

    expect(fetchDetails).not.toHaveBeenCalled();

    await act(async () => useViewStore.getState().openDetails(null));

    expect(fetchDetails).toHaveBeenCalledTimes(1);
  });
});
