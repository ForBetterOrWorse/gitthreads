import { DownloadIcon, UploadIcon } from '@primer/octicons-react';
import { Button, Stack, Text } from '@primer/react';
import { InlineMessage } from '@primer/react/experimental';
import { useRef, useState } from 'react';
import { importData, isBackupError } from '../../ipc/commands';
import { usePreferencesStore } from '../../store/preferences-store';
import { useSessionStore } from '../../store/session-store';
import { BannerSlot } from '../app-shell/banner-slot';
import { EraseDataDialog } from '../dialogs/erase-data-dialog';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { Title } from '../title';
import styles from './data-settings.module.css';
import { exportBackup, type BackupResult } from './export-backup';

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

export function DataSettings() {
  const login = useSessionStore((state) => state.session?.account?.login);
  const [result, setResult] = useState<BackupResult | null>(null);
  const [eraseOpen, setEraseOpen] = useState(false);
  const eraseButtonRef = useRef<HTMLButtonElement>(null);
  // Each result is a new object, so a repeated message is announced again.
  useAnnounceOnShow(result?.text ?? null, { key: result });

  async function handleExport() {
    const exported = await exportBackup();
    if (exported) {
      setResult(exported);
    }
  }

  async function handleImport() {
    try {
      const outcome = await importData();
      if (outcome.kind === 'imported') {
        const { summary } = outcome;
        const { setColorMode, setSingleKeyShortcuts, replaceSidebarRows } = usePreferencesStore.getState();
        setColorMode(summary.preferences.colorMode);
        setSingleKeyShortcuts(summary.preferences.singleKeyShortcuts);
        if (summary.preferences.sidebarRows) {
          replaceSidebarRows(summary.preferences.sidebarRows);
        }
        setResult({ variant: 'success', text: 'Backup imported.' });
      }
    } catch (error) {
      setResult({ variant: 'critical', text: importErrorText(error) });
    }
  }

  return (
    <Stack gap="spacious">
      <Stack gap="normal">
        <Text size="medium">A backup holds your inbox and settings. It includes thread titles from private repositories, so keep the file somewhere private.</Text>
        <Stack direction="horizontal" gap="condensed">
          <Button leadingVisual={DownloadIcon} onClick={() => void handleExport()}>
            Export data
          </Button>
          <Button leadingVisual={UploadIcon} onClick={() => void handleImport()}>
            Import data
          </Button>
        </Stack>
        <BannerSlot>{result ? <InlineMessage variant={result.variant}>{result.text}</InlineMessage> : null}</BannerSlot>
      </Stack>
      <Stack gap="condensed">
        <Title level="section" as="h3">
          Danger zone
        </Title>
        <div className={styles.dangerZone}>
          <Stack direction="horizontal" align="center" justify="space-between" gap="spacious">
            <Stack gap="tight">
              <Text size="medium" weight="semibold">
                Erase account data
              </Text>
              <Text size="medium">
                Erase <Text weight="semibold">{login}</Text>&apos;s GitThreads data from this computer, including its inbox and settings. GitThreads signs you out in the process.
              </Text>
            </Stack>
            <Button ref={eraseButtonRef} variant="danger" onClick={() => setEraseOpen(true)}>
              Erase account data
            </Button>
          </Stack>
        </div>
      </Stack>
      {eraseOpen ? <EraseDataDialog returnFocusRef={eraseButtonRef} onClose={() => setEraseOpen(false)} /> : null}
    </Stack>
  );
}
