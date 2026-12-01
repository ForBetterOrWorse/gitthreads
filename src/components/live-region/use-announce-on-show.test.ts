import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAnnouncer } from './announce';
import { useAnnounceOnShow } from './use-announce-on-show';

type Props = { message: string | null | undefined; key?: unknown; exit?: string; skipInitial?: boolean };

describe('useAnnounceOnShow', () => {
  const announcer = vi.fn();

  beforeEach(() => {
    announcer.mockClear();
    setAnnouncer(announcer);
  });

  afterEach(() => {
    setAnnouncer(null);
  });

  function setup(initial: Props) {
    return renderHook(({ message, ...options }: Props) => useAnnounceOnShow(message, options), { initialProps: initial });
  }

  it('should announce a message that is showing when the hook mounts', () => {
    setup({ message: 'Saved' });

    expect(announcer).toHaveBeenCalledExactlyOnceWith('Saved');
  });

  it('should leave the first message unannounced with skipInitial and announce the next change', () => {
    const { rerender } = setup({ message: "You're offline.", skipInitial: true });
    expect(announcer).not.toHaveBeenCalled();

    rerender({ message: null, skipInitial: true });
    rerender({ message: "You're offline.", skipInitial: true });

    expect(announcer).toHaveBeenCalledExactlyOnceWith("You're offline.");
  });

  it('should wait while the state is unknown and treat the first known state as the starting point', () => {
    const { rerender } = setup({ message: undefined, skipInitial: true });

    rerender({ message: 'Offline', skipInitial: true });

    expect(announcer).not.toHaveBeenCalled();
  });

  it('should announce a changed message and stay quiet when nothing changed', () => {
    const { rerender } = setup({ message: 'First' });

    rerender({ message: 'First' });
    rerender({ message: 'Second' });

    expect(announcer.mock.calls).toEqual([['First'], ['Second']]);
  });

  it('should announce the same message again when the key changes', () => {
    const { rerender } = setup({ message: 'Failed', key: {} });

    rerender({ message: 'Failed', key: {} });

    expect(announcer.mock.calls).toEqual([['Failed'], ['Failed']]);
  });

  it('should keep quiet when the text changes but the key does not', () => {
    const { rerender } = setup({ message: 'Resumes at 3:00 PM.', key: 'rateLimited' });

    rerender({ message: 'Resumes at 3:05 PM.', key: 'rateLimited' });

    expect(announcer.mock.calls).toEqual([['Resumes at 3:00 PM.']]);
  });

  it('should announce the exit text from the message that left', () => {
    const { rerender } = setup({ message: 'Offline', exit: 'Back online.' });

    rerender({ message: null });

    expect(announcer.mock.calls).toEqual([['Offline'], ['Back online.']]);
  });

  it('should announce nothing when a message without an exit text leaves', () => {
    const { rerender } = setup({ message: 'Rate limited' });

    rerender({ message: null });

    expect(announcer.mock.calls).toEqual([['Rate limited']]);
  });
});
