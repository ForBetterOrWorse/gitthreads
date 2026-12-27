import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { installTauriMocks } from '../../test/tauri-mocks';
import { AgentAccessSettings } from './agent-access-settings';

const toggle = () => screen.findByRole('button', { name: 'Let AI agents read security advisories' });

describe('AgentAccessSettings', () => {
  it('should save the choice and show it', async () => {
    const user = userEvent.setup();
    const saved: boolean[] = [];
    installTauriMocks({
      get_agent_advisory_access: () => false,
      set_agent_advisory_access: ({ allowed }) => {
        saved.push(allowed);
      },
    });
    render(<AgentAccessSettings />);

    await user.click(await toggle());

    expect(saved).toEqual([true]);
    expect(await toggle()).toHaveAttribute('aria-pressed', 'true');
  });

  it('should stay on when turning off is not saved', async () => {
    const user = userEvent.setup();
    installTauriMocks({
      get_agent_advisory_access: () => true,
      set_agent_advisory_access: () => {
        throw new Error('disk full');
      },
    });
    render(<AgentAccessSettings />);

    await user.click(await toggle());

    expect(await toggle()).toHaveAccessibleDescription(/Couldn't save/);
    expect(await toggle()).toHaveAttribute('aria-pressed', 'true');
  });
});
