import { usePreferencesStore, type ColorModePreference } from '../../store/preferences-store';
import { ChoiceMenu } from '../choice-menu';
import { SettingBox } from './setting-box';
import { SettingRow } from './setting-row';

const COLOR_MODE_OPTIONS: { value: ColorModePreference; label: string }[] = [
  { value: 'auto', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'dark_dimmed', label: 'Dark dimmed' },
];

export function GeneralSettings() {
  const colorMode = usePreferencesStore((state) => state.colorMode);

  return (
    <SettingBox>
      <SettingRow label="Theme" strong control={<ChoiceMenu label="Theme" value={colorMode} options={COLOR_MODE_OPTIONS} onChange={(value) => usePreferencesStore.getState().setColorMode(value)} />} />
    </SettingBox>
  );
}
