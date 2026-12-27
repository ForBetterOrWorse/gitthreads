import { Dialog, Stack } from '@primer/react';
import type { RefObject } from 'react';
import changelog from '../../../CHANGELOG.md?raw';
import { RELEASES_URL } from '../../release-page';
import { ExternalLinkButton } from '../external-button';
import { formatReleaseDate, parseReleaseNotes } from '../settings/release-notes';
import { ReleaseNotesGroups } from '../settings/release-notes-groups';

type WhatsNewDialogProps = {
  version: string;
  onClose: () => void;
  /** Gets focus when the dialog closes. */
  returnFocusRef: RefObject<HTMLElement | null>;
};

export function WhatsNewDialog({ version, onClose, returnFocusRef }: WhatsNewDialogProps) {
  const notes = parseReleaseNotes(changelog, version);

  return (
    <Dialog
      title={`What's new in GitThreads ${version}`}
      subtitle={notes ? `Released ${formatReleaseDate(notes.date)}` : undefined}
      width="large"
      returnFocusRef={returnFocusRef}
      onClose={onClose}
      footerButtons={[{ buttonType: 'default', content: 'Close', autoFocus: true, onClick: onClose }]}
    >
      <Stack gap="normal">
        {notes ? <ReleaseNotesGroups groups={notes.groups} headingLevel="h2" /> : null}
        <span>
          <ExternalLinkButton link={{ url: RELEASES_URL }}>See all release notes on GitHub</ExternalLinkButton>
        </span>
      </Stack>
    </Dialog>
  );
}
