import { Stack } from '@primer/react';
import { usePreferencesStore, ZOOM_LEVELS, type ColorModePreference } from '../../store/preferences-store';
import { ChoiceMenu } from '../choice-menu';
import { SettingBox } from './setting-box';
import { SettingRow } from './setting-row';

const COLOR_MODE_OPTIONS: { value: ColorModePreference; label: string }[] = [
  { value: 'auto', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'dark_dimmed', label: 'Dark dimmed' },
];

const ZOOM_OPTIONS = ZOOM_LEVELS.map((level) => ({ value: String(level), label: `${level}%` }));

export function GeneralSettings() {
  const colorMode = usePreferencesStore((state) => state.colorMode);
  const zoom = usePreferencesStore((state) => state.zoom);

  return (
    <Stack gap="normal">
      <SettingBox>
        <SettingRow label="Theme" strong control={<ChoiceMenu label="Theme" value={colorMode} options={COLOR_MODE_OPTIONS} onChange={(value) => usePreferencesStore.getState().setColorMode(value)} />} />
      </SettingBox>
      <SettingBox>
        <SettingRow label="Zoom" strong control={<ChoiceMenu label="Zoom" value={String(zoom)} options={ZOOM_OPTIONS} onChange={(value) => usePreferencesStore.getState().setZoom(Number(value))} />} />
      </SettingBox>
    </Stack>
  );
}
