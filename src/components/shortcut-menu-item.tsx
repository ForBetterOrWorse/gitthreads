import { ActionList } from '@primer/react';
import { KeybindingHint } from '@primer/react/experimental';
import type { ComponentProps } from 'react';
import { useShortcutKey } from '../hooks/use-shortcut-key';
import type { ShortcutAction } from '../keyboard/shortcut-actions';

type ShortcutMenuItemProps = ComponentProps<typeof ActionList.Item> & {
  shortcut: ShortcutAction;
  hintClassName?: string;
};

export function ShortcutMenuItem({ shortcut, hintClassName, children, ...props }: ShortcutMenuItemProps) {
  const key = useShortcutKey(shortcut);

  return (
    <ActionList.Item {...props}>
      {children}
      {key !== null ? (
        <ActionList.TrailingVisual className={hintClassName}>
          <KeybindingHint keys={key} />
        </ActionList.TrailingVisual>
      ) : null}
    </ActionList.Item>
  );
}
