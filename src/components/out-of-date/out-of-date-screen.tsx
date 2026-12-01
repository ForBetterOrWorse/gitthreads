import { Button, Heading, Stack } from '@primer/react';
import { useState } from 'react';
import { openLink } from '../../ipc/commands';
import { LATEST_RELEASE_URL } from '../../release-page';
import { BannerSlot } from '../app-shell/banner-slot';
import { OpenLinkFallback } from '../sign-in/open-link-fallback';
import styles from './out-of-date-screen.module.css';

/** The whole window when a newer GitThreads saved the data file. */
export function OutOfDateScreen() {
  const [openFailed, setOpenFailed] = useState(false);

  function handleOpen() {
    openLink(LATEST_RELEASE_URL).catch(() => setOpenFailed(true));
  }

  return (
    <Stack as="main" direction="horizontal" align="center" justify="center" padding="normal" gap="none" className={styles.screen}>
      <Stack gap="spacious" align="center" className={styles.column}>
        <Heading as="h1" variant="medium" className={styles.heading}>
          This version of GitThreads is out of date.
        </Heading>
        <Button variant="primary" onClick={handleOpen}>
          Get the latest version
        </Button>
        <BannerSlot className={styles.banner}>{openFailed ? <OpenLinkFallback address={LATEST_RELEASE_URL} /> : null}</BannerSlot>
      </Stack>
    </Stack>
  );
}
