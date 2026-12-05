import { useEffect, useReducer } from 'react';

/** Whether `time` (epoch milliseconds) is still ahead. Re-renders once it passes. `null` is never ahead. */
export function useIsBefore(time: number | null): boolean {
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    if (time === null || time <= Date.now()) {
      return;
    }
    const timer = setTimeout(rerender, time - Date.now());
    return () => clearTimeout(timer);
  }, [time]);
  return time !== null && Date.now() < time;
}
