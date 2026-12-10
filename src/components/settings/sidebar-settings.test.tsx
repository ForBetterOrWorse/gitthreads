import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { useInboxStore } from '../../store/inbox-store';
import { usePreferencesStore } from '../../store/preferences-store';
import { SidebarSettings } from './sidebar-settings';

describe('SidebarSettings', () => {
  beforeEach(() => {
    localStorage.clear();
    usePreferencesStore.setState({ sidebarRows: {} });
    useInboxStore.setState({ pending: new Map(), threads: [] });
  });

  it('should show the team review request row Off and the other rows On when nothing is stored', () => {
    render(<SidebarSettings page="priority" />);

    expect(screen.getByRole('button', { name: "Requested your team's review" })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Requested your review' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('should store a row that is turned off', async () => {
    const user = userEvent.setup();
    render(<SidebarSettings page="priority" />);

    await user.click(screen.getByRole('button', { name: 'Your PRs' }));

    expect(usePreferencesStore.getState().sidebarRows['group:your-prs']).toBe(false);
    expect(screen.getByRole('button', { name: 'Your PRs' })).toHaveAttribute('aria-pressed', 'false');
  });
});
