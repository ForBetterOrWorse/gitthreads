import { PencilIcon, TrashIcon, UndoIcon } from '@primer/octicons-react';
import { IconButton, Stack, Text } from '@primer/react';
import { KeybindingHint } from '@primer/react/experimental';
import { useRef } from 'react';
import { flushSync } from 'react-dom';
import { SHORTCUT_ACTIONS, type ShortcutAction } from '../../keyboard/shortcut-actions';
import { actionForKey, keyForAction } from '../../keyboard/shortcut-keys';
import { spokenKey } from '../../keyboard/spoken-key';
import { usePreferencesStore } from '../../store/preferences-store';
import { announce } from '../live-region/announce';
import { SettingRow } from './setting-row';
import { ShortcutEditor, type EditorStart } from './shortcut-editor';
import styles from './shortcut-row.module.css';

type ShortcutRowProps = {
  action: ShortcutAction;
  /** What the open editor starts with. Null while the row's key is not being changed. */
  editing: EditorStart | null;
  onEdit: (start: EditorStart) => void;
  onClose: () => void;
};

/** An action and its key, which can be changed, removed, or brought back in the row. */
export function ShortcutRow({ action, editing, onEdit, onClose }: ShortcutRowProps) {
  const shortcutKeys = usePreferencesStore((state) => state.shortcutKeys);
  const pencilRef = useRef<HTMLButtonElement>(null);
  const { label, defaultKey } = SHORTCUT_ACTIONS[action];
  const key = keyForAction(action, shortcutKeys);

  // The pencil is back only after the editor has gone.
  function close() {
    flushSync(onClose);
    pencilRef.current?.focus();
  }

  /** Writes the key. An action that has it gets this action's key instead, in the same write. */
  function save(next: string | null) {
    if (next !== key) {
      const other = next === null ? undefined : actionForKey(next, shortcutKeys);
      const writes = [{ action, key: next }];
      if (other !== undefined && other !== action) {
        writes.push({ action: other, key });
      }
      usePreferencesStore.getState().setShortcutKeys(writes);
      announce(next === null ? `${label} has no shortcut.` : `${label} now uses ${spokenKey(next)}.`);
    }
    close();
  }

  // When another action has the default key, the editor opens instead, to say so before anything changes.
  function reset() {
    if (actionForKey(defaultKey, shortcutKeys) === undefined) {
      save(defaultKey);
    } else {
      onEdit('default');
    }
  }

  return (
    <SettingRow
      label={label}
      control={
        editing ? (
          // Keeps the name where it was while the row's buttons are gone.
          <span className={styles.line} />
        ) : (
          <Stack direction="horizontal" align="center" gap="condensed" className={styles.line}>
            {key === null ? <Text className={styles.none}>None</Text> : <KeybindingHint keys={key} />}
            <Stack direction="horizontal" align="center" gap="none">
              <IconButton ref={pencilRef} icon={PencilIcon} aria-label={`Change shortcut for ${label}`} description="Change shortcut" variant="invisible" size="small" onClick={() => onEdit('empty')} />
              {key === null ? (
                <IconButton icon={UndoIcon} aria-label={`Reset to default: ${label}`} description="Reset to default" variant="invisible" size="small" onClick={reset} />
              ) : (
                <IconButton icon={TrashIcon} aria-label={`Remove shortcut for ${label}`} description="Remove shortcut" variant="invisible" size="small" onClick={() => save(null)} />
              )}
            </Stack>
          </Stack>
        )
      }
      message={editing ? <ShortcutEditor action={action} start={editing} onSave={save} onCancel={close} /> : null}
    />
  );
}
