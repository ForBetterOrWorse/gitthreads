import { Button, FormControl, Stack, Text, TextInput, VisuallyHidden } from '@primer/react';
import { InlineMessage, KeybindingHint } from '@primer/react/experimental';
import { platform } from '@tauri-apps/plugin-os';
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { SHORTCUT_ACTIONS, type ShortcutAction } from '../../keyboard/shortcut-actions';
import { isModifierPress, pressedKeys } from '../../keyboard/pressed-keys';
import { actionForKey, canFollowG, keyForAction, keyProblem, shortcutKey, type KeyProblem, type ShortcutKeys } from '../../keyboard/shortcut-keys';
import { spokenKey } from '../../keyboard/spoken-key';
import { usePreferencesStore } from '../../store/preferences-store';
import { announce } from '../live-region/announce';
import styles from './shortcut-editor.module.css';

/** Keys that empty the field, as in any text field. */
const CLEARING_KEYS: ReadonlySet<string> = new Set(['Backspace', 'Delete']);

/** Keys that keep their usual job in the editor. */
const PASSED_KEYS: ReadonlySet<string> = new Set(['Tab', 'Enter', 'Escape', 'CapsLock']);

const SECOND_KEY_TEXT = 'Press the second key.';

/** A sentence that names a key, which shows as a key hint and is read aloud in words. */
type Message = { tone: 'critical' | 'warning' | 'muted'; before?: string; keys?: string; after: string };

/** What the field shows. `key` is the shortcut that Save would store, and null while there is none. */
type Recorded = { shown: string | null; key: string | null; message: Message | null };

const NOTHING: Recorded = { shown: null, key: null, message: null };
const WAITING: Recorded = { shown: 'g', key: null, message: { tone: 'muted', after: SECOND_KEY_TEXT } };

const PROBLEM_TEXT: Record<KeyProblem, string> = {
  reserved: 'is reserved for your computer and text editing. Try another shortcut.',
  startsSequence: "can't be used, because G starts shortcuts with two keys. Try another shortcut.",
  notAllowed: "can't be used in a shortcut. Try a letter, number, or symbol.",
};

function MessageText({ before, keys, after }: Message) {
  return (
    // One element, because `InlineMessage` lays its children out as a grid.
    <span>
      {before} {keys === undefined ? null : <KeybindingHint keys={keys} />} {after}
    </span>
  );
}

function spokenMessage({ before, keys, after }: Message): string {
  return [before, keys === undefined ? undefined : spokenKey(keys), after].filter((part) => part !== undefined).join(' ');
}

/** Why a press that names no shortcut was refused. */
function unnamedProblem(event: globalThis.KeyboardEvent, shown: string | null): Message {
  if (event.altKey) {
    return { tone: 'critical', keys: 'Alt', after: 'works only with letters and numbers. Try another shortcut.' };
  }
  if (event.metaKey && platform() !== 'macos') {
    return { tone: 'critical', keys: 'Meta', after: "can't be used in a shortcut. Try another one." };
  }
  return shown === null ? { tone: 'critical', after: `That key ${PROBLEM_TEXT.notAllowed}` } : { tone: 'critical', keys: shown, after: PROBLEM_TEXT.notAllowed };
}

/** The warning for a key another action has. Null when saving the key takes it from no action. */
function takeover(action: ShortcutAction, key: string, saved: ShortcutKeys): Message | null {
  const other = actionForKey(key, saved);
  if (other === undefined || other === action) {
    return null;
  }
  const { label } = SHORTCUT_ACTIONS[other];
  const uses = `${label} uses this shortcut. If you save, ${label}`;
  const given = keyForAction(action, saved);
  return given === null ? { tone: 'warning', after: `${uses} has no shortcut.` } : { tone: 'warning', before: `${uses} gets`, keys: given, after: 'instead.' };
}

/** A shortcut that can be saved, with its warning. */
function usableKey(action: ShortcutAction, key: string, saved: ShortcutKeys): Recorded {
  return { shown: key, key, message: takeover(action, key, saved) };
}

function announceRecorded({ shown, message }: Recorded) {
  // A refusal names the key itself.
  const spoken = [shown === null || message?.tone === 'critical' ? undefined : `${spokenKey(shown)}.`, message === null ? undefined : spokenMessage(message)];
  announce(spoken.filter((part) => part !== undefined).join(' '));
}

/** What the field holds when the editor opens: nothing, or the action's default key. */
export type EditorStart = 'empty' | 'default';

type ShortcutEditorProps = {
  action: ShortcutAction;
  start: EditorStart;
  onSave: (key: string) => void;
  onCancel: () => void;
};

/** Records a new key for one action. It stays in the row, so it is a form and not a dialog. */
export function ShortcutEditor({ action, start, onSave, onCancel }: ShortcutEditorProps) {
  const saved = usePreferencesStore((state) => state.shortcutKeys);
  const [recorded, setRecorded] = useState<Recorded>(() => (start === 'default' ? usableKey(action, SHORTCUT_ACTIONS[action].defaultKey, saved) : NOTHING));
  const [held, setHeld] = useState<string | null>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const openedWith = useRef(recorded);
  const messageId = useId();
  const reasonId = useId();
  const { label, defaultKey } = SHORTCUT_ACTIONS[action];
  const { shown, key, message } = recorded;
  const waiting = recorded === WAITING;
  const inField = held === null ? shown : waiting && held === 'Shift' ? `g ${held}` : held;

  // A default key filled in on open comes with a warning, which focus alone may not read.
  useEffect(() => {
    fieldRef.current?.focus();
    if (openedWith.current !== NOTHING) {
      announceRecorded(openedWith.current);
    }
  }, []);

  function show(next: Recorded) {
    setRecorded(next);
    announceRecorded(next);
  }

  /** Shows modifiers only while they are held, because they are not a shortcut yet. A recorded shortcut stays until another one replaces it. */
  function showHeld(event: globalThis.KeyboardEvent) {
    setHeld(key === null ? pressedKeys(event) : null);
  }

  function clear() {
    if (shown !== null || message !== null) {
      setRecorded(NOTHING);
      announce('Field cleared.');
    }
  }

  function fillDefault() {
    show(usableKey(action, defaultKey, saved));
    // Enter then saves it.
    fieldRef.current?.focus();
  }

  // Only a recorded press is taken from the webview, so the system's keys, such as quit and copy, keep working.
  function record(event: KeyboardEvent<HTMLInputElement>) {
    if (PASSED_KEYS.has(event.key) || event.repeat) {
      return;
    }
    if (isModifierPress(event.nativeEvent)) {
      showHeld(event.nativeEvent);
      return;
    }
    setHeld(null);
    if (CLEARING_KEYS.has(event.key)) {
      event.preventDefault();
      clear();
      return;
    }
    const pressed = shortcutKey(event.nativeEvent);
    if (pressed === null) {
      const named = pressedKeys(event.nativeEvent);
      show({ shown: named, key: null, message: unnamedProblem(event.nativeEvent, named) });
      return;
    }
    const next = waiting && canFollowG(pressed) ? `g ${pressed}` : pressed;
    if (next === 'g') {
      event.preventDefault();
      show(WAITING);
      return;
    }
    const problem = keyProblem(next);
    if (problem !== null) {
      show({ shown: next, key: null, message: { tone: 'critical', keys: next, after: PROBLEM_TEXT[problem] } });
      return;
    }
    event.preventDefault();
    show(usableKey(action, next, saved));
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (key === null) {
      fieldRef.current?.focus();
    } else {
      onSave(key);
    }
  }

  return (
    // eslint-disable-next-line jsx-a11y-x/no-noninteractive-element-interactions -- Escape cancels from any control in the form.
    <form
      className={styles.editor}
      onSubmit={submit}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented) {
          event.preventDefault();
          onCancel();
        }
      }}
    >
      <Stack gap="condensed">
        <Stack direction="horizontal" align="center" gap="condensed" wrap="wrap">
          <FormControl className={styles.field}>
            <FormControl.Label visuallyHidden>New shortcut for {label}</FormControl.Label>
            <TextInput
              ref={fieldRef}
              block
              readOnly
              data-records-keys
              value=""
              placeholder={inField === null ? 'Press a shortcut' : undefined}
              leadingVisual={inField === null ? undefined : <KeybindingHint keys={inField} />}
              validationStatus={message?.tone === 'critical' ? 'error' : undefined}
              aria-describedby={message === null ? undefined : messageId}
              onKeyDown={record}
              onKeyUp={(event) => {
                if (isModifierPress(event.nativeEvent)) {
                  showHeld(event.nativeEvent);
                }
              }}
              // A modifier released in another window, as after Cmd+Tab, sends nothing here.
              onBlur={() => setHeld(null)}
            />
          </FormControl>
          {keyForAction(action, saved) === defaultKey ? null : (
            <Button type="button" onClick={fillDefault}>
              Reset to default
            </Button>
          )}
        </Stack>
        {message === null ? null : message.tone === 'muted' ? (
          <Text id={messageId} size="small" className={styles.muted}>
            <MessageText {...message} />
          </Text>
        ) : (
          <InlineMessage id={messageId} variant={message.tone} size="small">
            <MessageText {...message} />
          </InlineMessage>
        )}
        {key === null && message === null ? <VisuallyHidden id={reasonId}>Press a shortcut first.</VisuallyHidden> : null}
        <Stack direction="horizontal" gap="condensed" className={styles.buttons}>
          <Button type="submit" variant="primary" aria-disabled={key === null} aria-describedby={key !== null ? undefined : message === null ? reasonId : messageId}>
            Save
          </Button>
          <Button type="button" onClick={onCancel}>
            Cancel
          </Button>
        </Stack>
      </Stack>
    </form>
  );
}
