import { Button, Stack, Tooltip } from '@primer/react';
import { InlineMessage } from '@primer/react/experimental';
import { useEffect, useRef, useState } from 'react';
import type { DeviceCode } from '../../ipc/bindings/DeviceCode';
import type { DeviceSignInFailure } from '../../ipc/bindings/DeviceSignInFailure';
import { cancelDeviceSignIn, isDeviceSignInFailure, startDeviceSignIn } from '../../ipc/commands';
import { onDeviceSignInFailed } from '../../ipc/events';
import { stopListening } from '../../ipc/stop-listening';
import { BannerSlot } from '../app-shell/banner-slot';
import { isSignInProblem, type SignInProblem } from '../feedback/github-errors';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { Link } from '../link';
import { DeviceCodeView } from './device-code-view';
import { failureText, type PanelFailure } from './device-failure-text';
import { OtherAccountBanner } from './other-account-banner';
import styles from './device-panel.module.css';

type Phase = { kind: 'idle' } | { kind: 'starting' } | { kind: 'waiting'; code: DeviceCode } | { kind: 'failed'; failure: PanelFailure };

type DevicePanelProps = {
  /** Shows the token panel instead. The panel unmounts, which cancels a flow in progress. */
  onUseToken: () => void;
  /** Called with true while a code is showing and with false otherwise. */
  onWaitingChange?: (waiting: boolean) => void;
  /** Called with the failure when GitHub can't be reached, rate limits the app, or has trouble, and with null when a new attempt starts. */
  onProblem: (problem: SignInProblem | null) => void;
  /** Why starting is unavailable (a rate limit). While set, the button is unavailable and shows the reason in a tooltip. */
  unavailableReason?: string | null;
};

export function DevicePanel({ onUseToken, onWaitingChange, onProblem, unavailableReason = null }: DevicePanelProps) {
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const startRef = useRef<HTMLButtonElement>(null);
  const previousKind = useRef(phase.kind);
  const mounted = useRef(false);
  const flowActive = useRef(false);
  const waiting = phase.kind === 'waiting';
  const failure = phase.kind === 'failed' ? phase.failure : null;

  // The failure shows above the button, where focus is not, so it is announced from the same text.
  useAnnounceOnShow(failure ? failureText(failure) : null, { key: failure });

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (flowActive.current) {
        flowActive.current = false;
        cancelDeviceSignIn().catch(() => undefined);
      }
    };
  }, []);

  // The button takes focus only when it returns after a code or an error replaced it. On first load, focus stays
  // at the top so a screen reader reads the app name and any expired-sign-in notice before the button.
  useEffect(() => {
    const changed = previousKind.current !== phase.kind;
    previousKind.current = phase.kind;
    if (changed && phase.kind !== 'waiting' && phase.kind !== 'starting') {
      startRef.current?.focus();
    }
  }, [phase.kind]);

  useEffect(() => {
    onWaitingChange?.(waiting);
  }, [waiting, onWaitingChange]);

  useEffect(() => {
    const unlisten = onDeviceSignInFailed(({ reason }) => {
      if (!flowActive.current) {
        return;
      }
      flowActive.current = false;
      endWith(reason);
    });
    return () => stopListening(unlisten);
  }, []);

  function endWith(reason: DeviceSignInFailure) {
    if (isSignInProblem(reason)) {
      onProblem(reason);
      setPhase({ kind: 'idle' });
    } else {
      setPhase({ kind: 'failed', failure: reason });
    }
  }

  async function handleStart() {
    if (unavailableReason !== null) {
      return;
    }
    onProblem(null);
    flowActive.current = true;
    setPhase({ kind: 'starting' });
    try {
      const code = await startDeviceSignIn();
      if (!mounted.current) {
        flowActive.current = false;
        cancelDeviceSignIn().catch(() => undefined);
        return;
      }
      setPhase({ kind: 'waiting', code });
    } catch (reason) {
      flowActive.current = false;
      if (!mounted.current) {
        return;
      }
      endWith(isDeviceSignInFailure(reason) ? reason : { kind: 'other' });
    }
  }

  function handleCancel() {
    flowActive.current = false;
    cancelDeviceSignIn().catch(() => undefined);
    setPhase({ kind: 'idle' });
  }

  const tokenLink = (
    <Link variant="inline" as="button" type="button" onClick={onUseToken}>
      Use a personal access token
    </Link>
  );

  if (phase.kind === 'waiting') {
    return (
      <Stack gap="normal" align="center" className={styles.panel}>
        <DeviceCodeView code={phase.code} onCancel={handleCancel} />
      </Stack>
    );
  }

  const canRetry = failure?.kind !== 'disabled';
  const startButton = (
    <Button ref={startRef} variant="primary" size="large" loading={phase.kind === 'starting'} aria-disabled={unavailableReason !== null} onClick={handleStart}>
      Sign in with GitHub
    </Button>
  );

  return (
    <Stack gap="normal" align="center" className={styles.panel}>
      <BannerSlot>{failure?.kind === 'otherAccount' ? <OtherAccountBanner signedIn={failure.signedIn} attempted={failure.attempted} /> : failure ? <InlineMessage variant="critical">{failureText(failure)}</InlineMessage> : null}</BannerSlot>
      {canRetry ? unavailableReason === null ? startButton : <Tooltip text={unavailableReason}>{startButton}</Tooltip> : null}
      <span className={styles.hint}>or</span>
      {tokenLink}
    </Stack>
  );
}
