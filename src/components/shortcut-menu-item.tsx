import { ActionList } from '@primer/react';
import { KeybindingHint } from '@primer/react/experimental';
import type { ComponentProps } from 'react';
import { usePreferencesStore } from '../store/preferences-store';

type ShortcutMenuItemProps = ComponentProps<typeof ActionList.Item> & {
  shortcut: string;
  hintClassName?: string;
};

export function ShortcutMenuItem({ shortcut, hintClassName, children, ...props }: ShortcutMenuItemProps) {
  const singleKeyShortcuts = usePreferencesStore((state) => state.singleKeyShortcuts);

  return (
    <ActionList.Item {...props}>
      {children}
      {singleKeyShortcuts ? (
        <ActionList.TrailingVisual className={hintClassName}>
          <KeybindingHint keys={shortcut} />
        </ActionList.TrailingVisual>
      ) : null}
    </ActionList.Item>
  );
}
