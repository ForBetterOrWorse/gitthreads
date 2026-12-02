import { Button, Heading, Stack } from '@primer/react';
import { InlineMessage } from '@primer/react/experimental';
import { platform } from '@tauri-apps/plugin-os';
import { useState } from 'react';
import type { AppUpdateError } from '../../ipc/bindings/AppUpdateError';
import type { ReadyUpdate } from '../../ipc/bindings/ReadyUpdate';
import { downloadAppUpdate, openLink, restartToUpdate } from '../../ipc/commands';
import { LATEST_RELEASE_URL } from '../../release-page';
import { useAppUpdateStore } from '../../store/app-update-store';
import { BannerSlot } from '../app-shell/banner-slot';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { Link } from '../link';
import { FAILED_DESCRIPTION_MACOS, FAILED_DESCRIPTION_OTHER, FAILED_TITLE, PASSWORD_DESCRIPTION } from '../settings/update-banner';
import { OpenLinkFallback } from '../sign-in/open-link-fallback';
import { WelcomeScreen } from '../sign-in/welcome-screen';
import styles from './out-of-date-screen.module.css';

type Problem = { kind: 'offline' | 'noNewerVersion' | 'downloadFailed' | 'installFailed' };

function problemText({ kind }: Problem): string {
  switch (kind) {
    case 'offline':
      return "You're offline. Connect to the internet to download the new version.";
    case 'noNewerVersion':
      return 'No newer version is available yet. Go to the release page to check.';
    case 'downloadFailed':
      return "Couldn't download the new version. Try again, or go to the release page.";
    case 'installFailed':
      return `${FAILED_TITLE} ${platform() === 'macos' ? FAILED_DESCRIPTION_MACOS : FAILED_DESCRIPTION_OTHER}`;
  }
}

/** The whole window when a newer GitThreads saved the data file. */
export function OutOfDateScreen() {
  const storeReady = useAppUpdateStore((state) => state.appUpdate?.ready ?? null);
  // The click's own answer, in case it arrives before the `app-update-changed` event reaches the store.
  const [downloaded, setDownloaded] = useState<ReadyUpdate | null>(null);
  const ready = storeReady ?? downloaded;
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [openFailed, setOpenFailed] = useState(false);

  // The message shows above the button, where focus is not, so it is announced from the same text.
  useAnnounceOnShow(problem ? problemText(problem) : null, { key: problem });

  async function handleUpdate() {
    setProblem(null);
    setPending(true);
    try {
      if (ready) {
        await restartToUpdate();
      } else {
        setDownloaded((await downloadAppUpdate()).ready);
        setPending(false);
      }
    } catch (error) {
      setPending(false);
      // `notReady` means an earlier call is still installing, so the screen stays as it is.
      const kind = (error as AppUpdateError).kind;
      if (kind === 'offline' || kind === 'noNewerVersion' || kind === 'downloadFailed' || kind === 'installFailed') {
        setProblem({ kind });
      }
    }
  }

  function handleOpen() {
    openLink(LATEST_RELEASE_URL).catch(() => setOpenFailed(true));
  }

  return (
    <WelcomeScreen tokenInvalid={false} showAppSkeleton>
      <Heading as="h1" variant="medium" className={styles.heading}>
        This version of GitThreads is out of date.
      </Heading>
      <Stack gap="normal" align="center" className={styles.panel}>
        <BannerSlot className={styles.banner}>{problem ? <InlineMessage variant={problem.kind === 'offline' || problem.kind === 'noNewerVersion' ? 'warning' : 'critical'}>{problemText(problem)}</InlineMessage> : null}</BannerSlot>
        {ready ? (
          <Stack gap="none" align="center">
            <p className={styles.hint}>GitThreads {ready.version} is ready.</p>
            {ready.installsOnQuit ? null : <p className={styles.hint}>{PASSWORD_DESCRIPTION}</p>}
          </Stack>
        ) : null}
        <Button variant="primary" size="large" loading={pending} loadingAnnouncement={ready ? 'Installing the new version' : 'Downloading the new version'} onClick={() => void handleUpdate()}>
          {ready ? 'Restart to update' : 'Update GitThreads'}
        </Button>
        {/* A ready version needs only the restart, so the release page returns only when installing it fails. */}
        {!ready || problem?.kind === 'installFailed' ? (
          <>
            <span className={styles.hint}>or</span>
            <Link underline as="button" type="button" onClick={handleOpen}>
              Go to the release page
            </Link>
          </>
        ) : null}
        <BannerSlot className={styles.banner}>{openFailed ? <OpenLinkFallback address={LATEST_RELEASE_URL} /> : null}</BannerSlot>
      </Stack>
    </WelcomeScreen>
  );
}
