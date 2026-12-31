import { DownloadIcon, UploadIcon } from '@primer/octicons-react';
import { Button, Stack, Text } from '@primer/react';
import { InlineMessage } from '@primer/react/experimental';
import { useId, useRef, useState } from 'react';
import { importData, isBackupError } from '../../ipc/commands';
import { usePreferencesStore } from '../../store/preferences-store';
import { useSessionStore } from '../../store/session-store';
import { BannerSlot } from '../app-shell/banner-slot';
import { EraseDataDialog } from '../dialogs/erase-data-dialog';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { Title } from '../title';
import { exportBackup, type BackupResult } from './export-backup';
import { SettingBox } from './setting-box';
import { SettingRow } from './setting-row';
import { SettingSection } from './setting-section';

const OTHER_IMPORT_ERROR = "Couldn't import because something went wrong. Your current data is unchanged. Try importing again.";

function importErrorText(error: unknown): string {
  if (!isBackupError(error)) {
    return OTHER_IMPORT_ERROR;
  }
  switch (error.kind) {
    case 'notABackup':
      return "Couldn't import because that file isn't a GitThreads backup. Pick a file you exported from GitThreads.";
    case 'tooNew':
      return "Couldn't import because a newer version of GitThreads made this backup. Update GitThreads, then import it again.";
    case 'damaged':
      return "Couldn't import because the backup file is damaged. Your current data is unchanged.";
    case 'otherAccount':
      return `Couldn't import because this backup isn't for ${error.signedIn}. Pick a backup you exported from ${error.signedIn}.`;
    case 'other':
      return OTHER_IMPORT_ERROR;
  }
}

/** The result shows under the row whose button was pressed. */
type RowResult = BackupResult & { row: 'export' | 'import' };

export function DataSettings() {
  const login = useSessionStore((state) => state.session?.account?.login);
  const [result, setResult] = useState<RowResult | null>(null);
  const [eraseOpen, setEraseOpen] = useState(false);
  const eraseButtonRef = useRef<HTMLButtonElement>(null);
  const exportDescriptionId = useId();
  const importDescriptionId = useId();
  const eraseDescriptionId = useId();
  // Each result is a new object, so a repeated message is announced again.
  useAnnounceOnShow(result?.text ?? null, { key: result });

  async function handleExport() {
    const exported = await exportBackup();
    if (exported) {
      setResult({ row: 'export', ...exported });
    }
  }

  async function handleImport() {
    try {
      const outcome = await importData();
      if (outcome.kind === 'imported') {
        const { summary } = outcome;
        const { setColorMode, setSingleKeyShortcuts, replaceSidebarRows, replaceShortcutKeys, setZoom } = usePreferencesStore.getState();
        setColorMode(summary.preferences.colorMode);
        setSingleKeyShortcuts(summary.preferences.singleKeyShortcuts);
        if (summary.preferences.sidebarRows) {
          replaceSidebarRows(summary.preferences.sidebarRows);
        }
        if (summary.preferences.shortcutKeys) {
          replaceShortcutKeys(summary.preferences.shortcutKeys);
        }
        if (summary.preferences.zoom !== null) {
          setZoom(summary.preferences.zoom);
        }
        setResult({ row: 'import', variant: 'success', text: 'Backup imported.' });
      }
    } catch (error) {
      setResult({ row: 'import', variant: 'critical', text: importErrorText(error) });
    }
  }

  function resultFor(row: RowResult['row']) {
    return result?.row === row ? (
      <BannerSlot>
        <InlineMessage variant={result.variant}>{result.text}</InlineMessage>
      </BannerSlot>
    ) : null;
  }

  return (
    <Stack gap="spacious">
      <SettingBox>
        <SettingRow
          label="Export data"
          description="Save a backup of your inbox and settings. The backup includes thread titles from private repositories, so keep the file somewhere private."
          descriptionId={exportDescriptionId}
          strong
          control={
            <Button leadingVisual={DownloadIcon} aria-describedby={exportDescriptionId} onClick={() => void handleExport()}>
              Export
            </Button>
          }
          message={resultFor('export')}
        />
        <SettingRow
          label="Import data"
          description="Merge a backup into your current data. No threads are deleted, but the backup's alert, sidebar, theme, zoom, and shortcut settings replace yours."
          descriptionId={importDescriptionId}
          strong
          control={
            <Button leadingVisual={UploadIcon} aria-describedby={importDescriptionId} onClick={() => void handleImport()}>
              Import
            </Button>
          }
          message={resultFor('import')}
        />
      </SettingBox>
      <SettingSection>
        <Title level="section" as="h3">
          Danger zone
        </Title>
        <SettingBox danger>
          <SettingRow
            label="Erase account data"
            description={
              <>
                Erase <Text weight="semibold">{login}</Text>&apos;s GitThreads data from this computer, including its inbox and settings. GitThreads signs you out in the process.
              </>
            }
            descriptionId={eraseDescriptionId}
            strong
            control={
              <Button ref={eraseButtonRef} variant="danger" aria-describedby={eraseDescriptionId} onClick={() => setEraseOpen(true)}>
                Erase account data
              </Button>
            }
          />
        </SettingBox>
      </SettingSection>
      {eraseOpen ? <EraseDataDialog returnFocusRef={eraseButtonRef} onClose={() => setEraseOpen(false)} /> : null}
    </Stack>
  );
}
