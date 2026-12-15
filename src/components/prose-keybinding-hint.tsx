import { KeybindingHint } from '@primer/react/experimental';
import { Fragment } from 'react';
import styles from './prose-keybinding-hint.module.css';

/**
 * A key combination or sequence named in running text or a table. Chords get separate key caps with a plain "+" between them; Primer renders sequences.
 * The "+" is hidden from screen readers, which read the key names and sequence.
 * Menus, tooltips, and fields use Primer's `KeybindingHint` directly, where its faint look keeps the hint secondary to the label.
 */
export function ProseKeybindingHint({ keys }: { keys: string }) {
  return (
    <span className={styles.hint}>
      {keys.split('+').map((key, index) => (
        <Fragment key={key}>
          {index > 0 ? <span aria-hidden="true"> + </span> : null}
          <KeybindingHint keys={key} format="full" />
        </Fragment>
      ))}
    </span>
  );
}
