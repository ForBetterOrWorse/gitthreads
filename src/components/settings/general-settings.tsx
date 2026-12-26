import { Stack } from '@primer/react';
import { useId } from 'react';
import { usePreferencesStore, type ColorModePreference } from '../../store/preferences-store';
import { ChoiceMenu } from '../choice-menu';
import { SettingBox } from './setting-box';
import { SettingRow } from './setting-row';
import { SettingSwitchRow } from './setting-switch-row';

const COLOR_MODE_OPTIONS: { value: ColorModePreference; label: string }[] = [
  { value: 'auto', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'dark_dimmed', label: 'Dark dimmed' },
];

export function GeneralSettings() {
  const colorMode = usePreferencesStore((state) => state.colorMode);
  const singleKeyShortcuts = usePreferencesStore((state) => state.singleKeyShortcuts);
  const themeDescriptionId = useId();

  return (
    <Stack gap="normal">
      <SettingBox>
        <SettingRow
          label="Theme"
          description="Choose the app's colors. System matches your computer's appearance."
          descriptionId={themeDescriptionId}
          strong
          control={<ChoiceMenu label="Theme" aria-describedby={themeDescriptionId} value={colorMode} options={COLOR_MODE_OPTIONS} onChange={(value) => usePreferencesStore.getState().setColorMode(value)} />}
        />
      </SettingBox>
      <SettingBox>
        <SettingSwitchRow
          label="Keyboard shortcuts"
          description="Use keys to move around the app and act on threads. When shortcuts are off, Esc and the arrow keys still work."
          strong
          checked={singleKeyShortcuts}
          onChange={(checked) => usePreferencesStore.getState().setSingleKeyShortcuts(checked)}
        />
      </SettingBox>
    </Stack>
  );
}
