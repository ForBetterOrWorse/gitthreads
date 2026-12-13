import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useViewStore } from '../../store/view-store';
import { setAnnouncer } from '../live-region/announce';
import { ActionFailureBanner } from './action-failure-banner';

const SAVE_FAILED = "Couldn't bookmark threads. Free up disk space on your computer, then try again.";
const REFUSED = "Can't mark as done because this thread has new updates.";

describe('ActionFailureBanner', () => {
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
    render(<ActionFailureBanner onDismiss={vi.fn()} />);

    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });

  it('should show and announce a failure message', async () => {
    render(<ActionFailureBanner onDismiss={vi.fn()} />);

    act(() => useViewStore.getState().setFailure({ message: SAVE_FAILED }));

    expect(await screen.findByText(SAVE_FAILED, { selector: ':not([aria-live])' })).toBeInTheDocument();
    expect(messages).toContain(SAVE_FAILED);
  });

  it('should announce a second failure with the same text again', async () => {
    render(<ActionFailureBanner onDismiss={vi.fn()} />);

    act(() => useViewStore.getState().setFailure({ message: SAVE_FAILED }));
    act(() => useViewStore.getState().setFailure({ message: SAVE_FAILED }));

    await vi.waitFor(() => expect(messages.filter((message) => message === SAVE_FAILED)).toHaveLength(2));
  });

  it.each([
    [{ message: SAVE_FAILED }, 'Action failed'],
    [{ message: REFUSED, blocked: true as const }, 'Action not available'],
  ])('should name the banner for what happened to %j', async (failure, name) => {
    render(<ActionFailureBanner onDismiss={vi.fn()} />);

    act(() => useViewStore.getState().setFailure(failure));

    expect(await screen.findByRole('region', { name })).toBeInTheDocument();
  });

  it('should run the action and close the banner, leaving focus to the action', async () => {
    const user = userEvent.setup();
    const onAction = vi.fn();
    const onDismiss = vi.fn();
    useViewStore.getState().setFailure({ message: REFUSED, blocked: true, action: { label: 'Load updates', onAction } });
    render(<ActionFailureBanner onDismiss={onDismiss} />);

    await user.click(screen.getAllByRole('button', { name: 'Load updates' })[0]);

    expect(onAction).toHaveBeenCalledOnce();
    expect(useViewStore.getState().failure).toBeNull();
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it('should clear the failure and hand off focus when dismissed', async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    useViewStore.getState().setFailure({ message: SAVE_FAILED });
    render(<ActionFailureBanner onDismiss={onDismiss} />);

    await user.click(screen.getByRole('button', { name: 'Dismiss banner' }));

    expect(useViewStore.getState().failure).toBeNull();
    expect(onDismiss).toHaveBeenCalledOnce();
  });
});
