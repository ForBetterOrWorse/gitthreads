import { KeybindingHint } from '@primer/react/experimental';
import { Fragment } from 'react';
import styles from './prose-keybinding-hint.module.css';

/**
 * A key combination named in running text or a table, such as "You can press Shift + S". Each key gets its own key cap with a plain "+" between,
 * where Primer's full format would draw one cap around the whole chord. The "+" is hidden from screen readers, which read each key's name.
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
