import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { MissingContent } from './missing-content';

function showMissing() {
  const onClick = vi.fn();
  render(<MissingContent title="Could not load" description="GitHub had a problem." action={{ label: 'Try again', onClick }} />);
  return onClick;
}

describe('MissingContent action', () => {
  it('should call onClick when the action is available', async () => {
    const onClick = showMissing();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onClick).toHaveBeenCalledOnce();
  });
});
