import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { useWhatsNewStore } from '../../store/whats-new-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { NothingOpen } from './nothing-open';

vi.mock('../../../CHANGELOG.md?raw', () => ({ default: '# Changelog\n\n## 0.2.0 (2026-12-20)\n\n### Features\n\n* group threads by day\n' }));

it('should show the release notes, then return to the prompt with focus on it', async () => {
  installTauriMocks({});
  const user = userEvent.setup();
  useWhatsNewStore.setState({ announcement: { version: '0.2.0', skipLine: 'Or carry on.' } });
  render(<NothingOpen prompt="Select a thread to read it" />);

  await user.click(screen.getByRole('button', { name: "See what's new" }));
  expect(await screen.findByRole('dialog', { name: "What's new in GitThreads 0.2.0" })).toHaveTextContent('group threads by day');
  await user.keyboard('{Escape}');

  const prompt = await screen.findByRole('group', { name: 'Select a thread to read it' });
  await waitFor(() => expect(prompt).toHaveFocus());
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});
