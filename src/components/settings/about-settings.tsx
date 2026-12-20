import { Button, Heading, Stack, Text } from '@primer/react';
import { useRef, useState } from 'react';
import { LICENSE_URL, NEW_ISSUE_URL, RELEASES_URL } from '../../release-page';
import { useAppUpdateStore } from '../../store/app-update-store';
import changelog from '../../../CHANGELOG.md?raw';
import { DiagnosticLogDialog } from '../dialogs/diagnostic-log-dialog';
import { ExternalLinkButton } from '../external-button';
import styles from './about-settings.module.css';
import { parseReleaseNotes } from './release-notes';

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
  const [logOpen, setLogOpen] = useState(false);
  const logButtonRef = useRef<HTMLButtonElement>(null);

  // The version arrives from Rust a moment after launch, so the page holds back until it knows which notes to show.
  if (!currentVersion) {
    return null;
  }

  const notes = parseReleaseNotes(changelog, currentVersion);

  return (
    <Stack gap="spacious" className={styles.page}>
      <Stack gap="spacious">
        <Stack gap="condensed">
          <Text size="medium">An unofficial desktop inbox for GitHub notifications.</Text>
          <Text size="medium">
            Open source under the <ExternalLinkButton link={{ url: LICENSE_URL }}>Mozilla Public License 2.0</ExternalLinkButton>.
          </Text>
        </Stack>
        <Stack direction="horizontal" align="center" gap="spacious" wrap="wrap">
          <ExternalLinkButton link={{ url: NEW_ISSUE_URL }}>Report a bug</ExternalLinkButton>
          <Button ref={logButtonRef} size="small" onClick={() => setLogOpen(true)}>
            View diagnostic log
          </Button>
        </Stack>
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
          Looking for an earlier version? <ExternalLinkButton link={{ url: RELEASES_URL }}>See all release notes on GitHub</ExternalLinkButton>.
        </Text>
      </Stack>
      {logOpen ? <DiagnosticLogDialog returnFocusRef={logButtonRef} onClose={() => setLogOpen(false)} /> : null}
    </Stack>
  );
}
