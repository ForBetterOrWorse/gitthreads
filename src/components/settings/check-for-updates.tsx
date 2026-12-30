import { UploadIcon, SyncIcon } from '@primer/octicons-react';
import { Button, Text } from '@primer/react';
import { InlineMessage } from '@primer/react/experimental';
import { useState } from 'react';
import type { AppUpdateError } from '../../ipc/bindings/AppUpdateError';
import { downloadAppUpdate } from '../../ipc/commands';
import { useAppUpdateStore } from '../../store/app-update-store';
import { CHECK_FAILED, OFFLINE_CHECK, PASSWORD_DESCRIPTION, UP_TO_DATE } from '../app-update/update-messages';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import styles from './check-for-updates.module.css';

type CheckResult = { variant: 'success' | 'warning' | 'critical'; text: string };

function resultOf(kind: AppUpdateError['kind']): CheckResult {
  switch (kind) {
    case 'noNewerVersion':
      return { variant: 'success', text: UP_TO_DATE };
    case 'offline':
      return { variant: 'warning', text: OFFLINE_CHECK };
    default:
      return { variant: 'critical', text: CHECK_FAILED };
  }
}

/** Looks for a new version when pressed. Once a version is ready, from this check or a background one, the same button installs it. The parent lays out the button and its message in a row that wraps. */
export function CheckForUpdates() {
  const ready = useAppUpdateStore((state) => state.appUpdate?.ready ?? null);
  const installing = useAppUpdateStore((state) => state.installing);
  const restartToUpdate = useAppUpdateStore((state) => state.restartToUpdate);
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<CheckResult | null>(null);

  const readyText = ready ? `GitThreads ${ready.version} is ready.${ready.installsOnQuit ? '' : ` ${PASSWORD_DESCRIPTION}`}` : null;
  // A short message sits beside the button. One that adds what to do or expect gets its own line.
  const long = ready ? !ready.installsOnQuit : result !== null && result.variant !== 'success';
  useAnnounceOnShow(readyText ?? result?.text ?? null, { skipInitial: true });

  async function handleCheck() {
    setResult(null);
    setChecking(true);
    try {
      const appUpdate = await downloadAppUpdate();
      useAppUpdateStore.setState({ appUpdate });
    } catch (error) {
      setResult(resultOf((error as AppUpdateError).kind));
    }
    setChecking(false);
  }

  return (
    <>
      <Button
        size="small"
        variant={ready ? 'primary' : 'default'}
        leadingVisual={ready ? UploadIcon : SyncIcon}
        loading={ready ? installing : checking}
        loadingAnnouncement={ready ? 'Installing the new version' : 'Checking for updates'}
        onClick={() => void (ready ? restartToUpdate() : handleCheck())}
      >
        {ready ? 'Restart to update' : 'Check for updates'}
      </Button>
      {readyText || result ? <div className={long ? styles.ownLine : undefined}>{readyText ? <Text size="medium">{readyText}</Text> : result ? <InlineMessage variant={result.variant}>{result.text}</InlineMessage> : null}</div> : null}
    </>
  );
}
