import type { ExportError } from '../../ipc/bindings/ExportError';
import { exportData, isExportError } from '../../ipc/commands';
import { usePreferencesStore } from '../../store/preferences-store';

export type BackupResult = { variant: 'success' | 'critical'; text: string };

const EXPORT_ERROR_TEXT: Record<ExportError['kind'], string> = {
  diskFull: "Couldn't save the backup because the disk is full. Free up some space, then export again.",
  noAccess: "Couldn't save the backup because GitThreads can't save files to that folder. Pick a different folder and export again.",
  other: "Couldn't save the backup because something went wrong. Try exporting again.",
};

/** Saves a backup with the current preferences. Resolves `null` when the user dismisses the file dialog. */
export async function exportBackup(): Promise<BackupResult | null> {
  const { colorMode, singleKeyShortcuts, sidebarRows, shortcutKeys, zoom } = usePreferencesStore.getState();
  try {
    const outcome = await exportData({ colorMode, singleKeyShortcuts, sidebarRows, shortcutKeys, zoom });
    return outcome.kind === 'saved' ? { variant: 'success', text: 'Backup saved.' } : null;
  } catch (error) {
    return { variant: 'critical', text: EXPORT_ERROR_TEXT[isExportError(error) ? error.kind : 'other'] };
  }
}
