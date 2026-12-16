import { ActionBar, IconButton, type IconButtonProps } from '@primer/react';
import { usePreferencesStore } from '../store/preferences-store';

type ShortcutIconButtonProps = Omit<IconButtonProps, 'aria-label' | 'aria-labelledby' | 'keybindingHint'> & {
  icon: NonNullable<IconButtonProps['icon']>;
  'aria-label': string;
  shortcut: string;
  inActionBar?: boolean;
};

export function ShortcutIconButton({ shortcut, inActionBar = false, ...props }: ShortcutIconButtonProps) {
  const singleKeyShortcuts = usePreferencesStore((state) => state.singleKeyShortcuts);
  const keybindingHint = singleKeyShortcuts ? shortcut : undefined;

  if (inActionBar) {
    return <ActionBar.IconButton {...props} keybindingHint={keybindingHint} />;
  }

  return <IconButton {...props} keybindingHint={keybindingHint} />;
}
