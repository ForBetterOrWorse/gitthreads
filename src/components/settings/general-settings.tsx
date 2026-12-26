import { Stack } from '@primer/react';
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

  return (
    <Stack gap="normal">
      <SettingBox>
        <SettingRow label="Theme" strong control={<ChoiceMenu label="Theme" value={colorMode} options={COLOR_MODE_OPTIONS} onChange={(value) => usePreferencesStore.getState().setColorMode(value)} />} />
      </SettingBox>
      <SettingBox>
        <SettingSwitchRow label="Keyboard shortcuts" strong checked={singleKeyShortcuts} onChange={(checked) => usePreferencesStore.getState().setSingleKeyShortcuts(checked)} />
      </SettingBox>
    </Stack>
  );
}
