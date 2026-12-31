import { useLayoutEffect } from 'react';
import { useTipsStore } from '../../store/tips-store';
import { ShortcutKeyHint } from '../shortcut-key-hint';
import { Tip } from './tip';

/** For a search of every repository that finds nothing. List search leaves out most Done threads, and the command palette finds them. */
export function SearchTip() {
  // Before the browser paints, so the two tips never show together, even for a frame.
  useLayoutEffect(() => {
    const { setSearchTipShown } = useTipsStore.getState();
    setSearchTipShown(true);
    return () => setSearchTipShown(false);
  }, []);

  return (
    <Tip>
      It might be a done thread. You can search those with <ShortcutKeyHint action="commandPalette" />.
    </Tip>
  );
}
