import { AlertIcon } from '@primer/octicons-react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { MessageBanner } from './message-banner';

function showBanner() {
  const onClick = vi.fn();
  render(
    <MessageBanner
      placement="pane"
      message={{
        title: 'GitHub is unavailable',
        description: 'GitHub had a problem.',
        variant: 'warning',
        icon: AlertIcon,
        action: { label: 'Try again', onClick },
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
});
