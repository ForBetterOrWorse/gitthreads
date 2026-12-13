import { CheckIcon, CopyIcon } from '@primer/octicons-react';
import { Banner, Button, IconButton, Spinner, Stack, Tooltip } from '@primer/react';
import { InlineMessage } from '@primer/react/experimental';
import { useEffect, useRef, useState } from 'react';
import type { DeviceCode } from '../../ipc/bindings/DeviceCode';
import type { DeviceSignInFailure } from '../../ipc/bindings/DeviceSignInFailure';
import { cancelDeviceSignIn, isDeviceSignInFailure, openLink, startDeviceSignIn } from '../../ipc/commands';
import { onDeviceSignInFailed } from '../../ipc/events';
import { BannerSlot } from '../app-shell/banner-slot';
import { isSignInProblem, type SignInProblem } from '../feedback/github-errors';
import { ExternalButton } from '../external-button';
import { announce } from '../live-region/announce';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { Link } from '../link';
import { OtherAccountBanner, otherAccountText } from './other-account-banner';
import { storageText } from './storage-text';
import styles from './device-panel.module.css';

const COPIED_RESET_MS = 2000;
const PHISHING_WARNING = 'Only enter this code on github.com/login/device, and only if you started this sign-in in GitThreads.';

/** The endings the panel shows itself. Offline, a rate limit, and a server error go to the screen's banner. */
type PanelFailure = Exclude<DeviceSignInFailure, SignInProblem>;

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

function failureText(failure: PanelFailure): string {
  switch (failure.kind) {
    case 'denied':
      return 'Sign-in failed. Try again.';
    case 'expired':
      return 'The code expired. Try again.';
    case 'disabled':
      return 'Sign in with GitHub is currently unavailable. Check back later.';
    case 'storage':
      return storageText(failure.cause);
    case 'otherAccount':
      return otherAccountText(failure.signedIn, failure.attempted);
    case 'scopeMismatch':
      return "Can't sign in because GitHub gave GitThreads different permissions than it asked for. On GitHub, go to Settings > Applications > Authorized OAuth Apps, revoke GitThreads, then sign in again.";
    case 'other':
      return 'Something went wrong while signing in with GitHub. Try again later.';
  }
}

function spokenCode(userCode: string): string {
  return userCode.split('').join(' ');
}

export function DevicePanel({ onUseToken, onWaitingChange, onProblem, unavailableReason = null }: DevicePanelProps) {
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [copied, setCopied] = useState(false);
  const startRef = useRef<HTMLButtonElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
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
    if (!copied) {
      return undefined;
    }
    const timer = setTimeout(() => setCopied(false), COPIED_RESET_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    onWaitingChange?.(waiting);
  }, [waiting, onWaitingChange]);

  useEffect(() => {
    if (waiting) {
      openRef.current?.focus();
    }
  }, [waiting]);

  useEffect(() => {
    const unlisten = onDeviceSignInFailed(({ reason }) => {
      if (!flowActive.current) {
        return;
      }
      flowActive.current = false;
      endWith(reason);
    }).catch(() => null);
    return () => {
      void unlisten.then((stop) => stop?.());
    };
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
      announce(`Your sign-in code is ${spokenCode(code.userCode)}. Enter it on GitHub to continue.`);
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

  function handleCopy(userCode: string) {
    navigator.clipboard
      .writeText(userCode)
      .then(() => {
        announce('Code copied');
        setCopied(true);
      })
      .catch(() => announce("Couldn't copy the code."));
  }

  function handleOpen(verificationUri: string) {
    void openLink(verificationUri);
  }

  const tokenLink = (
    <Link underline as="button" type="button" onClick={onUseToken}>
      Use a personal access token
    </Link>
  );

  if (phase.kind === 'waiting') {
    const { code } = phase;
    return (
      <Stack gap="normal" align="center" className={styles.panel}>
        <p className={styles.hint}>Open the GitHub link below and enter this code.</p>
        <div className={styles.codeBox}>
          <p className={styles.code} data-testid="device-code">
            {code.userCode}
          </p>
          <IconButton variant="invisible" className={copied ? styles.copied : undefined} icon={copied ? CheckIcon : CopyIcon} aria-label={copied ? 'Copied' : 'Copy code'} onClick={() => handleCopy(code.userCode)} />
        </div>
        <ExternalButton ref={openRef} variant="primary" onClick={() => handleOpen(code.verificationUri)}>
          Open GitHub
        </ExternalButton>
        <Banner className={styles.banner} title="Check the address before you enter the code" variant="warning" hideTitle>
          <Banner.Description>{PHISHING_WARNING}</Banner.Description>
        </Banner>
        <Stack direction="horizontal" gap="condensed" align="center">
          <Spinner size="small" />
          <span className={styles.hint}>Waiting for you to approve on GitHub</span>
          <Button variant="invisible" onClick={handleCancel}>
            Cancel
          </Button>
        </Stack>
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
