import { Select, Stack, Text, ToggleSwitch } from '@primer/react';
import { useId } from 'react';
import { usePreferencesStore, type ColorModePreference } from '../../store/preferences-store';
import { useSidebarCollapseStore } from '../../store/sidebar-collapse-store';

const COLOR_MODE_OPTIONS: { value: ColorModePreference; label: string }[] = [
  { value: 'auto', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'dark_dimmed', label: 'Dark dimmed' },
];

export function GeneralSettings() {
  const themeId = useId();
  const colorMode = usePreferencesStore((state) => state.colorMode);
  const singleKeyShortcuts = usePreferencesStore((state) => state.singleKeyShortcuts);
  const sidebarCollapsed = useSidebarCollapseStore((state) => state.collapsed);

  return (
    <Stack gap="spacious">
      <Stack direction="horizontal" align="center" justify="space-between" gap="spacious">
        <Text as="label" htmlFor={themeId} size="medium" weight="semibold">
          Theme
        </Text>
        <Select id={themeId} value={colorMode} onChange={(event) => usePreferencesStore.getState().setColorMode(event.target.value as ColorModePreference)}>
          {COLOR_MODE_OPTIONS.map((option) => (
            <Select.Option key={option.value} value={option.value}>
              {option.label}
            </Select.Option>
          ))}
        </Select>
      </Stack>
      <Stack direction="horizontal" align="center" justify="space-between" gap="spacious">
        <Text id="keyboard-shortcuts-label" size="medium" weight="semibold">
          Keyboard shortcuts
        </Text>
        <ToggleSwitch aria-labelledby="keyboard-shortcuts-label" size="small" checked={singleKeyShortcuts} onChange={(checked) => usePreferencesStore.getState().setSingleKeyShortcuts(checked)} />
      </Stack>
      <Stack direction="horizontal" align="center" justify="space-between" gap="spacious">
        <Text id="collapse-sidebar-label" size="medium" weight="semibold">
          Collapse sidebar
        </Text>
        <ToggleSwitch aria-labelledby="collapse-sidebar-label" size="small" checked={sidebarCollapsed} onChange={() => useSidebarCollapseStore.getState().toggle()} />
      </Stack>
    </Stack>
  );
}
