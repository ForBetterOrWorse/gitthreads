import { CheckIcon, CopyIcon } from '@primer/octicons-react';
import { Button, Heading, Stack, Text } from '@primer/react';
import { arch, platform, version as osVersion } from '@tauri-apps/plugin-os';
import { useEffect, useState } from 'react';
import { openLink } from '../../ipc/commands';
import { LICENSE_URL, NEW_ISSUE_URL, RELEASES_URL } from '../../release-page';
import { useAppUpdateStore } from '../../store/app-update-store';
import changelog from '../../../CHANGELOG.md?raw';
import { announce } from '../live-region/announce';
import { Link } from '../link';
import { OpenLinkFallback } from '../sign-in/open-link-fallback';
import styles from './about-settings.module.css';
import { parseReleaseNotes } from './release-notes';

const COPIED_RESET_MS = 2000;

function formatDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
}

export function AboutHeading() {
  const currentVersion = useAppUpdateStore((state) => state.appUpdate?.currentVersion);
  return (
    <Stack gap="none">
      <Heading as="h2" variant="medium">
        About GitThreads
      </Heading>
      {currentVersion ? (
        <Text size="medium" className={styles.muted}>
          Version {currentVersion}
        </Text>
      ) : null}
    </Stack>
  );
}

export function AboutSettings() {
  const currentVersion = useAppUpdateStore((state) => state.appUpdate?.currentVersion);
  const [copied, setCopied] = useState(false);
  const [failedAddress, setFailedAddress] = useState<string | null>(null);

  useEffect(() => {
    if (!copied) {
      return undefined;
    }
    const timer = setTimeout(() => setCopied(false), COPIED_RESET_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  // The version arrives from Rust a moment after launch, so the page holds back until it knows which notes to show.
  if (!currentVersion) {
    return null;
  }

  const notes = parseReleaseNotes(changelog, currentVersion);

  function handleOpen(address: string) {
    setFailedAddress(null);
    openLink(address).catch(() => setFailedAddress(address));
  }

  function handleCopy() {
    const diagnostics = [`GitThreads ${currentVersion}`, `OS: ${platform()} ${osVersion()}`, `Architecture: ${arch()}`].join('\n');
    navigator.clipboard
      .writeText(diagnostics)
      .then(() => {
        announce('Diagnostics copied');
        setCopied(true);
      })
      .catch(() => announce("Couldn't copy the diagnostics."));
  }

  return (
    <Stack gap="spacious" className={styles.page}>
      <Stack gap="spacious">
        <Stack gap="condensed">
          <Text size="medium">An unofficial desktop inbox for GitHub notifications.</Text>
          <Text size="medium">
            Open source under the{' '}
            <Link underline as="button" type="button" onClick={() => handleOpen(LICENSE_URL)}>
              Mozilla Public License 2.0
            </Link>
            .
          </Text>
        </Stack>
        <Stack direction="horizontal" align="center" gap="spacious" wrap="wrap">
          <Link underline as="button" type="button" onClick={() => handleOpen(NEW_ISSUE_URL)}>
            Report a bug
          </Link>
          <Button size="small" leadingVisual={copied ? CheckIcon : CopyIcon} onClick={handleCopy}>
            {copied ? 'Copied' : 'Copy diagnostics'}
          </Button>
        </Stack>
        {failedAddress ? <OpenLinkFallback address={failedAddress} /> : null}
      </Stack>
      <hr className={styles.divider} />
      <Stack gap="spacious">
        <Stack gap="none">
          <Heading as="h3" variant="small">
            What's new in {currentVersion}
          </Heading>
          {notes ? (
            <Text size="small" className={styles.muted}>
              Released {formatDate(notes.date)}
            </Text>
          ) : null}
        </Stack>
        {notes
          ? notes.groups.map((group) => (
              <Stack key={group.title} gap="condensed">
                <Heading as="h4" variant="small" className={styles.groupTitle}>
                  {group.title}
                </Heading>
                <ul className={styles.items}>
                  {group.items.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </Stack>
            ))
          : null}
        <hr className={styles.divider} />
        <Text className={styles.muted}>
          Looking for an earlier version?{' '}
          <Link underline as="button" type="button" onClick={() => handleOpen(RELEASES_URL)}>
            See all release notes on GitHub
          </Link>
          .
        </Text>
      </Stack>
    </Stack>
  );
}
