import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AutoDoneRule } from '../../ipc/bindings/AutoDoneRule';
import type { AutoDoneSetting } from '../../ipc/bindings/AutoDoneSetting';
import { SETTING_SAVE_FAILED } from '../feedback/github-errors';
import { installTauriMocks } from '../../test/tauri-mocks';
import { AutoDoneSettings } from './auto-done-settings';

const RULES: AutoDoneRule[] = ['your-pr-merged', 'your-pr-closed', 'your-issue-closed', 'other-pr-merged', 'other-pr-closed', 'other-issue-closed'];

describe('AutoDoneSettings', () => {
  let stored: AutoDoneSetting[];
  let saved: { rule: string; enabled: boolean }[];

  beforeEach(() => {
    saved = [];
    stored = RULES.map((rule) => ({ rule, enabled: false }));
    installTauriMocks({
      get_auto_done_rules: () => stored,
      set_auto_done_rule: (args) => {
        saved.push(args);
      },
    });
  });

  it.each([
    { rule: 'your-pr-merged', name: 'Opened by you Pull requests merged' },
    { rule: 'your-pr-closed', name: 'Opened by you Pull requests closed' },
    { rule: 'your-issue-closed', name: 'Opened by you Issues closed' },
    { rule: 'other-pr-merged', name: 'Opened by other people Pull requests merged' },
    { rule: 'other-pr-closed', name: 'Opened by other people Pull requests closed' },
    { rule: 'other-issue-closed', name: 'Opened by other people Issues closed' },
  ])('should save $rule as on and show its switch checked', async ({ rule, name }) => {
    const user = userEvent.setup();
    render(<AutoDoneSettings />);

    const toggle = await screen.findByRole('button', { name });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await user.click(toggle);

    await waitFor(() => expect(toggle).toHaveAttribute('aria-pressed', 'true'));
    expect(saved).toEqual([{ rule, enabled: true }]);
  });

  it('should save a switch that is on as off', async () => {
    stored = RULES.map((rule) => ({ rule, enabled: rule === 'other-pr-closed' }));
    const user = userEvent.setup();
    render(<AutoDoneSettings />);

    const toggle = await screen.findByRole('button', { name: 'Opened by other people Pull requests closed' });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await user.click(toggle);

    await waitFor(() => expect(toggle).toHaveAttribute('aria-pressed', 'false'));
    expect(saved).toEqual([{ rule: 'other-pr-closed', enabled: false }]);
  });

  it('should show a message under a switch that fails to save, keep the switch as it was, and clear the message after a later save works', async () => {
    let failing = true;
    installTauriMocks({
      get_auto_done_rules: () => stored,
      set_auto_done_rule: (args) => {
        if (failing) {
          throw new Error('disk full');
        }
        saved.push(args);
      },
    });
    const user = userEvent.setup();
    render(<AutoDoneSettings />);

    const toggle = await screen.findByRole('button', { name: 'Opened by you Pull requests closed' });
    await user.click(toggle);

    const message = await screen.findByText(SETTING_SAVE_FAILED);
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(toggle).toHaveAccessibleDescription(expect.stringContaining(SETTING_SAVE_FAILED));
    expect(screen.getAllByText(SETTING_SAVE_FAILED)).toHaveLength(1);

    failing = false;
    await user.click(toggle);

    await waitFor(() => expect(toggle).toHaveAttribute('aria-pressed', 'true'));
    expect(message).not.toBeInTheDocument();
    expect(saved).toEqual([{ rule: 'your-pr-closed', enabled: true }]);
  });
});
