import { useEffect, useState } from 'react';
import { startOfDay } from '../../inbox/date-sections';
import { useWindowFocusStore } from '../../store/window-focus-store';

function todayMs(): number {
  return startOfDay(new Date()).getTime();
}

/**
 * Local midnight of the current day, in milliseconds. It moves at the next midnight, and is read again when the
 * window gains or loses focus, because a timer that was due while the computer slept fires late.
 */
export function useStartOfToday(): number {
  const focused = useWindowFocusStore((state) => state.focused);
  const [today, setToday] = useState(todayMs);

  useEffect(() => {
    setToday(todayMs());
  }, [focused]);

  useEffect(() => {
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    // A second past midnight: if the wall clock is adjusted and the timer lands just before midnight, the day
    // would not change, the effect would not run again, and no timer would be left.
    const timer = setTimeout(() => setToday(todayMs()), tomorrow.getTime() - Date.now() + 1000);
    return () => clearTimeout(timer);
  }, [today]);

  return today;
}
