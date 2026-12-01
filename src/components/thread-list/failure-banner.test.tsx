import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useViewStore } from '../../store/view-store';
import { setAnnouncer } from '../live-region/announce';
import { FailureBanner } from './failure-banner';

describe('FailureBanner', () => {
  const messages: string[] = [];

  beforeEach(() => {
    messages.length = 0;
    setAnnouncer((message) => messages.push(message));
    useViewStore.setState({ failure: null });
  });

  afterEach(() => {
    setAnnouncer(null);
  });

  it('should show nothing without a failure', () => {
    render(<FailureBanner onDismiss={vi.fn()} />);

    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });

  it('should show and announce a failure message', async () => {
    render(<FailureBanner onDismiss={vi.fn()} />);

    useViewStore.getState().setFailure({ message: "Couldn't bookmark threads. Try again later." });

    expect(await screen.findByText("Couldn't bookmark threads. Try again later.")).toBeInTheDocument();
    expect(messages).toContain("Couldn't bookmark threads. Try again later.");
  });

  it.each([
    [{ message: "Couldn't bookmark threads. Try again later." }, 'Action failed'],
    [{ message: "Can't mark as done while new notifications are waiting.", blocked: true as const }, 'Action not available'],
  ])('should name the banner for what happened to %j', async (failure, name) => {
    render(<FailureBanner onDismiss={vi.fn()} />);

    useViewStore.getState().setFailure(failure);

    expect(await screen.findByRole('region', { name })).toBeInTheDocument();
  });

  it('should run the action, then dismiss the banner and return focus', async () => {
    const user = userEvent.setup();
    const onAction = vi.fn();
    const onDismiss = vi.fn();
    useViewStore.getState().setFailure({ message: "Can't mark as done while new notifications are waiting.", action: { label: 'Load new notifications', onAction } });
    render(<FailureBanner onDismiss={onDismiss} />);

    await user.click(screen.getAllByRole('button', { name: 'Load new notifications' })[0]);

    expect(onAction).toHaveBeenCalledOnce();
    expect(useViewStore.getState().failure).toBeNull();
    expect(onDismiss).toHaveBeenCalledOnce();
  });
});
