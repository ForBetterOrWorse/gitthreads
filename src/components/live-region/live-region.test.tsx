import { act, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { announce } from './announce';
import { LiveRegion } from './live-region';

describe('LiveRegion', () => {
  it('should announce a message in a polite region', async () => {
    render(<LiveRegion />);

    act(() => announce('Saved'));

    expect(await screen.findByText('Saved')).toHaveAttribute('aria-live', 'polite');
  });

  it('should announce the same message twice by clearing the region first', async () => {
    render(<LiveRegion />);
    act(() => announce('Saved'));
    await screen.findByText('Saved');

    act(() => announce('Saved'));
    expect(screen.queryByText('Saved')).not.toBeInTheDocument();

    expect(await screen.findByText('Saved')).toBeInTheDocument();
  });
});
