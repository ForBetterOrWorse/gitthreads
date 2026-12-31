import { KeybindingHint } from '@primer/react/experimental';
import { useShortcutKey } from '../hooks/use-shortcut-key';
import type { ShortcutAction } from '../keyboard/shortcut-actions';

/** An action's key inside a sentence. Nothing while single-key shortcuts are off or the action has no key. */
export function ShortcutKeyHint({ action }: { action: ShortcutAction }) {
  const key = useShortcutKey(action);
  return key === null ? null : <KeybindingHint keys={key} />;
}
