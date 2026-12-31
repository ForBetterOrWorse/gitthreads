import { ActionBar, IconButton, type IconButtonProps } from '@primer/react';
import { useShortcutKey } from '../hooks/use-shortcut-key';
import type { ShortcutAction } from '../keyboard/shortcut-actions';

type ShortcutIconButtonProps = Omit<IconButtonProps, 'aria-label' | 'aria-labelledby' | 'keybindingHint'> & {
  icon: NonNullable<IconButtonProps['icon']>;
  'aria-label': string;
  shortcut: ShortcutAction;
  inActionBar?: boolean;
};

export function ShortcutIconButton({ shortcut, inActionBar = false, ...props }: ShortcutIconButtonProps) {
  const keybindingHint = useShortcutKey(shortcut) ?? undefined;

  if (inActionBar) {
    return <ActionBar.IconButton {...props} keybindingHint={keybindingHint} />;
  }

  return <IconButton {...props} keybindingHint={keybindingHint} />;
}
