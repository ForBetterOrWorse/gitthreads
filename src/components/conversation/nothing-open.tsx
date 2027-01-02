import { GiftIcon } from '@primer/octicons-react';
import { Button } from '@primer/react';
import { Blankslate } from '@primer/react/experimental';
import { useId, useRef, useState } from 'react';
import { useTipsStore } from '../../store/tips-store';
import { useWhatsNewStore } from '../../store/whats-new-store';
import { WhatsNewDialog } from '../dialogs/whats-new-dialog';
import { MissingContent } from '../feedback/missing-content';
import { DailyTip } from '../tips/daily-tip';
import styles from './nothing-open.module.css';

/** Shakes once each time the pointer reaches it. A shake that has started finishes, because stopping halfway would make the icon jump. */
function Gift() {
  const [shaking, setShaking] = useState(false);
  return (
    <span className={styles.gift} onPointerEnter={() => setShaking(true)} onAnimationEnd={() => setShaking(false)}>
      <GiftIcon size={24} className={shaking ? styles.shaking : undefined} />
    </span>
  );
}

type NothingOpenProps = {
  /** Asks the user to select something. */
  prompt: string;
};

/** The conversation pane with nothing open, with the daily tip at the bottom unless the list is empty too. After an update, it announces the new version until the user closes the release notes or opens a thread. */
export function NothingOpen({ prompt }: NothingOpenProps) {
  const announcement = useWhatsNewStore((state) => state.announcement);
  const dismiss = useWhatsNewStore((state) => state.dismiss);
  const [notesOpen, setNotesOpen] = useState(false);
  const listEmpty = useTipsStore((state) => state.listEmpty);
  const headingId = useId();
  // Closing the notes replaces the announcement and its button with the prompt, so focus goes to whichever of the two is on screen.
  const rootRef = useRef<HTMLDivElement>(null);

  function handleClose() {
    setNotesOpen(false);
    dismiss();
  }

  if (announcement === null) {
    return (
      <div className={styles.idle}>
        <MissingContent ref={rootRef} title={prompt} />
        {listEmpty ? null : (
          <div className={styles.dailyTip}>
            <DailyTip />
          </div>
        )}
      </div>
    );
  }

  return (
    <>
      <div ref={rootRef} tabIndex={-1} role="group" aria-labelledby={headingId} className={styles.root}>
        <Blankslate size="small">
          <Blankslate.Visual>
            <Gift />
          </Blankslate.Visual>
          <Blankslate.Heading id={headingId} as="h2" className={styles.heading}>
            GitThreads {announcement.version} is here
          </Blankslate.Heading>
          <Button className={styles.action} onClick={() => setNotesOpen(true)}>
            See what&apos;s new
          </Button>
          <Blankslate.Description>{announcement.skipLine}</Blankslate.Description>
        </Blankslate>
      </div>
      {notesOpen ? <WhatsNewDialog version={announcement.version} returnFocusRef={rootRef} onClose={handleClose} /> : null}
    </>
  );
}
