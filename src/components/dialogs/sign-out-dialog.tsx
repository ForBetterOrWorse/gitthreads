import { Banner, Dialog, Spinner, Stack, Text, type DialogButtonProps } from '@primer/react';
import { useEffect, useEffectEvent, useId, useRef, useState, type RefObject } from 'react';
import { useOfflineCause } from '../../hooks/use-offline-cause';
import { useShownRateLimit } from '../../hooks/use-rate-limit-hold';
import type { UnsentCause } from '../../ipc/bindings/UnsentCause';
import { sendQueuedActions } from '../../ipc/commands';
import { useSessionStore } from '../../store/session-store';
import { useSyncStore } from '../../store/sync-store';
import { describeUnsentChanges } from '../feedback/github-errors';
import styles from './sign-out-dialog.module.css';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';

const SEND_TIMEOUT_MS = 10_000;
const SENDING_TEXT = 'Sending your recent changes to GitHub before signing out.';

type SignOutDialogProps = {
  /** The control to focus when the dialog closes. */
  returnFocusRef: RefObject<HTMLElement | null>;
  /** Called when the user cancels, and after a sign-out attempt that left the app signed in. */
  onClose: () => void;
};

export function SignOutDialog({ onClose, returnFocusRef }: SignOutDialogProps) {
  const signOut = useSessionStore((state) => state.signOut);
  const [attempt, setAttempt] = useState(0);
  const [unsent, setUnsent] = useState<UnsentCause | null>(null);
  const offline = useSyncStore((state) => state.syncStatus?.state === 'offline');
  const rateLimitResumeAt = useShownRateLimit();
  const offlineCause = useOfflineCause();
  const bannerId = useId();
  const signingOutRef = useRef(false);
  const unsentMessage = unsent === null ? null : describeUnsentChanges(unsent, rateLimitResumeAt, offlineCause);
  const tryAgainBlocked = (unsent === 'offline' && offline) || (unsent === 'rateLimited' && rateLimitResumeAt !== null);
  useAnnounceOnShow(unsentMessage === null ? SENDING_TEXT : unsentMessage.lines.join(' '), { key: `${attempt}:${unsent !== null}` });

  async function handleSignOut() {
    if (signingOutRef.current) {
      return;
    }
    signingOutRef.current = true;
    await signOut();
    signingOutRef.current = false;
    onClose();
  }

  const onSendSettled = useEffectEvent((cause: UnsentCause | null) => {
    if (cause === null) {
      void handleSignOut();
    } else {
      setUnsent(cause);
    }
  });

  useEffect(() => {
    // The dialog unmounts on cancel, which marks this send as stale so a late result cannot sign out.
    let stale = false;
    void sendQueuedActions(SEND_TIMEOUT_MS).then(({ cause }) => {
      if (!stale) {
        onSendSettled(cause);
      }
    });
    return () => {
      stale = true;
    };
  }, [attempt]);

  function handleTryAgain() {
    if (tryAgainBlocked) {
      return;
    }
    setUnsent(null);
    setAttempt((value) => value + 1);
  }

  const footerButtons: DialogButtonProps[] =
    unsent === null
      ? [{ buttonType: 'default', content: 'Cancel', autoFocus: true, onClick: onClose }]
      : [
          { buttonType: 'danger', content: 'Sign out anyway', onClick: () => void handleSignOut() },
          { buttonType: 'default', content: 'Try again', autoFocus: true, 'aria-disabled': tryAgainBlocked, 'aria-describedby': tryAgainBlocked ? bannerId : undefined, onClick: handleTryAgain },
        ];

  return (
    <Dialog title="Sign out" width="large" returnFocusRef={returnFocusRef} onClose={onClose} footerButtons={footerButtons}>
      {unsentMessage !== null ? (
        <Banner id={bannerId} variant="warning" title={unsentMessage.title} hideTitle>
          <Banner.Description>
            <Stack gap="condensed">
              {unsentMessage.lines.map((line) => (
                <Text key={line} as="p" size="medium" className={styles.line}>
                  {line}
                </Text>
              ))}
            </Stack>
          </Banner.Description>
        </Banner>
      ) : (
        <Stack direction="horizontal" align="center" gap="condensed">
          <Spinner size="small" srText={null} />
          <Text size="medium">{SENDING_TEXT}</Text>
        </Stack>
      )}
    </Dialog>
  );
}
