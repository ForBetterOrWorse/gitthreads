import { Dialog, Spinner, Stack } from '@primer/react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { sendQueuedActions } from '../../ipc/commands';
import { useSessionStore } from '../../store/session-store';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';

const SEND_TIMEOUT_MS = 10_000;
const SENDING_TEXT = 'Sending your recent changes to GitHub before signing out.';
const UNSENT_TEXT = "Couldn't send some changes to GitHub. If you sign out now, GitHub won't get them.";

type SignOutDialogProps = {
  /** Called when the user cancels, and after a sign-out attempt that left the app signed in. */
  onClose: () => void;
};

export function SignOutDialog({ onClose }: SignOutDialogProps) {
  const signOut = useSessionStore((state) => state.signOut);
  const [attempt, setAttempt] = useState(0);
  const [unsent, setUnsent] = useState(false);
  const signingOutRef = useRef(false);
  useAnnounceOnShow(unsent ? UNSENT_TEXT : SENDING_TEXT, { key: `${attempt}:${unsent}` });

  async function handleSignOut() {
    if (signingOutRef.current) {
      return;
    }
    signingOutRef.current = true;
    await signOut();
    signingOutRef.current = false;
    onClose();
  }

  const onSendSettled = useEffectEvent((remaining: number) => {
    if (remaining === 0) {
      void handleSignOut();
    } else {
      setUnsent(true);
    }
  });

  useEffect(() => {
    // The dialog unmounts on cancel, which marks this send as stale so a late result cannot sign out.
    let stale = false;
    void sendQueuedActions(SEND_TIMEOUT_MS).then(({ remaining }) => {
      if (!stale) {
        onSendSettled(remaining);
      }
    });
    return () => {
      stale = true;
    };
  }, [attempt]);

  function handleTryAgain() {
    setUnsent(false);
    setAttempt((value) => value + 1);
  }

  return (
    <Dialog
      title="Sign out"
      width="large"
      onClose={onClose}
      footerButtons={
        unsent
          ? [
              { buttonType: 'danger', content: 'Sign out anyway', onClick: () => void handleSignOut() },
              { buttonType: 'primary', content: 'Try again', autoFocus: true, onClick: handleTryAgain },
            ]
          : [{ buttonType: 'default', content: 'Cancel', autoFocus: true, onClick: onClose }]
      }
    >
      {unsent ? (
        UNSENT_TEXT
      ) : (
        <Stack direction="horizontal" align="center" gap="condensed">
          <Spinner size="small" srText={null} />
          <span>{SENDING_TEXT}</span>
        </Stack>
      )}
    </Dialog>
  );
}
