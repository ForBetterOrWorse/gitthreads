import { AlertIcon } from '@primer/octicons-react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { MessageBanner } from './message-banner';

function showBanner(unavailableReason?: string) {
  const onClick = vi.fn();
  render(
    <MessageBanner
      placement="pane"
      message={{
        title: 'GitHub is unavailable',
        description: 'GitHub had a problem.',
        variant: 'warning',
        icon: AlertIcon,
        action: { label: 'Try again', onClick, unavailableReason },
      }}
    />
  );
  return onClick;
}

describe('MessageBanner action', () => {
  it('should call onClick when the action is available', async () => {
    const onClick = showBanner();
    await userEvent.click(screen.getAllByRole('button', { name: 'Try again' })[0]);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('should keep a waiting action focusable, described by its reason, and ignore clicks', async () => {
    const onClick = showBanner('You can try again at 3:15 PM.');
    const buttons = screen.getAllByRole('button', { name: 'Try again' });
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) {
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).not.toBeDisabled();
      expect(button).toHaveAccessibleDescription('You can try again at 3:15 PM.');
      await userEvent.click(button);
    }
    expect(onClick).not.toHaveBeenCalled();
  });
});
