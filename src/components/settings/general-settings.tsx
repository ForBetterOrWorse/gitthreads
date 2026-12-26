import { Stack, Text, ToggleSwitch } from '@primer/react';
import { usePreferencesStore, type ColorModePreference } from '../../store/preferences-store';
import { ChoiceMenu } from '../choice-menu';
import styles from './general-settings.module.css';

const COLOR_MODE_OPTIONS: { value: ColorModePreference; label: string }[] = [
  { value: 'auto', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'dark_dimmed', label: 'Dark dimmed' },
];

export function GeneralSettings() {
  const colorMode = usePreferencesStore((state) => state.colorMode);
  const singleKeyShortcuts = usePreferencesStore((state) => state.singleKeyShortcuts);

  return (
    <div>
      <div className={styles.row}>
        <Stack direction="horizontal" align="center" justify="space-between" gap="spacious">
          <Text size="medium" weight="semibold">
            Theme
          </Text>
          <ChoiceMenu label="Theme" value={colorMode} options={COLOR_MODE_OPTIONS} onChange={(value) => usePreferencesStore.getState().setColorMode(value)} />
        </Stack>
      </div>
      <div className={styles.row}>
        <Stack direction="horizontal" align="center" justify="space-between" gap="spacious">
          <Text id="keyboard-shortcuts-label" size="medium" weight="semibold">
            Keyboard shortcuts
          </Text>
          <ToggleSwitch aria-labelledby="keyboard-shortcuts-label" size="small" checked={singleKeyShortcuts} onChange={(checked) => usePreferencesStore.getState().setSingleKeyShortcuts(checked)} />
        </Stack>
      </div>
    </div>
  );
}
