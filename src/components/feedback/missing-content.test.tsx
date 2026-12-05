import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { MissingContent } from './missing-content';

function showMissing(unavailableReason?: string) {
  const onClick = vi.fn();
  render(<MissingContent title="Could not load" description="GitHub had a problem." action={{ label: 'Try again', onClick, unavailableReason }} />);
  return onClick;
}

describe('MissingContent action', () => {
  it('should call onClick when the action is available', async () => {
    const onClick = showMissing();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('should keep a waiting action focusable, described by its reason, and ignore clicks', async () => {
    const onClick = showMissing('You can try again at 3:15 PM.');
    const button = screen.getByRole('button', { name: 'Try again' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();
    expect(button).toHaveAccessibleDescription('You can try again at 3:15 PM.');
    await userEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });
});
