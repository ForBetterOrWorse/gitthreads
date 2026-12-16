import { IconButton } from '@primer/react';
import { KeybindingHint } from '@primer/react/experimental';
import { XIcon } from '@primer/octicons-react';
import { useKeySequenceStore } from '../../store/key-sequence-store';
import { useDelayedShow } from '../app-shell/use-delayed-show';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import styles from './key-sequence-hint.module.css';

// A quick `g n` finishes before this, so the pill never flashes for a fast typist.
const SHOW_DELAY_MS = 150;

/** Shows that `g` was pressed while the app waits for the second key. */
export function KeySequenceHint() {
  const waiting = useKeySequenceStore((state) => state.waitingForScreenKey);
  const shown = useDelayedShow(waiting, SHOW_DELAY_MS);
  useAnnounceOnShow(shown ? 'G was pressed. Waiting for the next key. Press Escape to cancel.' : null);

  if (!shown) {
    return null;
  }
  return (
    <div className={styles.pill}>
      <span>
        <KeybindingHint keys="g" /> was pressed. Waiting for the next key…
      </span>
      {/* For the mouse only: any key press ends the wait, so the keyboard can't reach this, and Escape is the keyboard's way to cancel.
          It never takes focus, so focus stays where the user was. */}
      <IconButton icon={XIcon} aria-label="Cancel" variant="invisible" size="small" tabIndex={-1} onMouseDown={(event) => event.preventDefault()} onClick={() => useKeySequenceStore.getState().cancel()} />
    </div>
  );
}
