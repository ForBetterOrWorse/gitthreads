import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDelayedShow } from './use-delayed-show';

describe('useDelayedShow', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should stay false until active has lasted the delay', () => {
    const { result } = renderHook(() => useDelayedShow(true, 1000));

    act(() => vi.advanceTimersByTime(999));
    expect(result.current).toBe(false);

    act(() => vi.advanceTimersByTime(1));
    expect(result.current).toBe(true);
  });

  it('should never turn true when active ends before the delay', () => {
    const { result, rerender } = renderHook(({ active }) => useDelayedShow(active, 1000), { initialProps: { active: true } });

    act(() => vi.advanceTimersByTime(500));
    rerender({ active: false });
    act(() => vi.advanceTimersByTime(1000));

    expect(result.current).toBe(false);
  });

  it('should turn false at once when active ends, and wait the full delay the next time', () => {
    const { result, rerender } = renderHook(({ active }) => useDelayedShow(active, 1000), { initialProps: { active: true } });
    act(() => vi.advanceTimersByTime(1000));
    expect(result.current).toBe(true);

    rerender({ active: false });
    expect(result.current).toBe(false);

    rerender({ active: true });
    expect(result.current).toBe(false);
    act(() => vi.advanceTimersByTime(1000));
    expect(result.current).toBe(true);
  });
});
