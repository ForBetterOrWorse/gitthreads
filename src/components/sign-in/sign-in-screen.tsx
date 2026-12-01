import { Heading, Stack } from '@primer/react';
import { useCallback, useState } from 'react';
import type { SignInError } from '../../ipc/bindings/SignInError';
import { isSignInError } from '../../ipc/commands';
import { useSessionStore } from '../../store/session-store';
import { DevicePanel } from './device-panel';
import styles from './sign-in-screen.module.css';
import { SignInHeader } from './sign-in-header';
import { TokenPanel } from './token-panel';
import { WelcomeScreen } from './welcome-screen';

export function SignInScreen() {
  const tokenInvalid = useSessionStore((state) => state.session?.status === 'tokenInvalid');
  const signIn = useSessionStore((state) => state.signIn);
  const [error, setError] = useState<SignInError | null>(null);
  const [busy, setBusy] = useState(false);
  const [method, setMethod] = useState<'device' | 'token'>('device');
  const [waiting, setWaiting] = useState(false);
  // A new key remounts the panel, which cancels a flow in progress and returns to the start.
  const [panelKey, setPanelKey] = useState(0);
  const handleWaitingChange = useCallback((value: boolean) => setWaiting(value), []);

  async function handleSubmit(token: string) {
    setBusy(true);
    try {
      await signIn(token);
    } catch (reason) {
      setError(isSignInError(reason) ? reason : { kind: 'network', message: String(reason) });
      throw reason;
    } finally {
      setBusy(false);
    }
  }

  if (method === 'device') {
    return (
      <WelcomeScreen tokenInvalid={tokenInvalid} showAppSkeleton={!waiting} onBack={waiting ? () => setPanelKey((key) => key + 1) : undefined}>
        <DevicePanel key={panelKey} onUseToken={() => setMethod('token')} onWaitingChange={handleWaitingChange} />
      </WelcomeScreen>
    );
  }

  return (
    <Stack as="main" gap="none" className={styles.screen}>
      <Stack padding="normal" gap="normal">
        <SignInHeader onBack={() => setMethod('device')} />
      </Stack>
      <Stack direction="horizontal" justify="center" paddingInline="normal" paddingBlock="spacious" gap="none">
        <Stack gap="spacious" className={styles.column}>
          <Heading as="h2">Set up a personal access token</Heading>
          <TokenPanel onSubmit={handleSubmit} error={error} busy={busy} offerSignOut />
        </Stack>
      </Stack>
    </Stack>
  );
}
