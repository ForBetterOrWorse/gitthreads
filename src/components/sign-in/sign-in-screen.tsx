import { Stack } from '@primer/react';
import { useCallback, useState } from 'react';
import { useIsBefore } from '../../hooks/use-is-before';
import { useBackShortcut } from '../../hooks/use-back-shortcut';
import { useKeepProjectScope } from '../../hooks/use-keep-project-scope';
import type { SignInError } from '../../ipc/bindings/SignInError';
import { isSignInError } from '../../ipc/commands';
import { useSessionStore } from '../../store/session-store';
import { describeSignInProblem, describeUnavailable, isSignInProblem, type SignInProblem } from '../feedback/github-errors';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { Title } from '../title';
import { DevicePanel } from './device-panel';
import styles from './sign-in-screen.module.css';
import { SignInHeader } from './sign-in-header';
import { SignInProblemBanner } from './sign-in-problem-banner';
import { TokenPanel } from './token-panel';
import { WelcomeScreen } from './welcome-screen';

export function SignInScreen() {
  const tokenInvalid = useSessionStore((state) => state.session?.status === 'tokenInvalid');
  const signIn = useSessionStore((state) => state.signIn);
  const keepProjectScope = useKeepProjectScope();
  const [error, setError] = useState<SignInError | null>(null);
  // A failure about GitHub or the connection, not the token. It shows at the top of either method's screen.
  const [problem, setProblem] = useState<SignInProblem | null>(null);
  const [busy, setBusy] = useState(false);
  const [method, setMethod] = useState<'device' | 'token'>('device');
  const [waiting, setWaiting] = useState(false);
  // A new key remounts the panel, which cancels a flow in progress and returns to the start.
  const [panelKey, setPanelKey] = useState(0);
  const handleWaitingChange = useCallback((value: boolean) => setWaiting(value), []);
  const leaveTokenStep = () => {
    setMethod('device');
    setError(null);
  };
  const onBack = method === 'token' ? leaveTokenStep : waiting ? () => setPanelKey((key) => key + 1) : undefined;
  useBackShortcut(onBack);

  const rateLimitHolds = useIsBefore(problem?.kind === 'rateLimited' ? Date.parse(problem.resumeAt) : null);
  // After a rate limit's reset time the banner is stale and the buttons work again.
  const shownProblem = problem?.kind === 'rateLimited' && !rateLimitHolds ? null : problem;
  const unavailableReason = problem?.kind === 'rateLimited' && rateLimitHolds ? describeUnavailable(null, problem.resumeAt) : null;
  useAnnounceOnShow(shownProblem ? describeSignInProblem(shownProblem).text : null, { key: shownProblem });

  async function handleSubmit(token: string) {
    setBusy(true);
    setProblem(null);
    try {
      await signIn(token);
    } catch (reason) {
      if (!isSignInError(reason)) {
        throw reason;
      }
      if (isSignInProblem(reason)) {
        setProblem(reason);
        // An earlier refusal was about another token, and nothing is known about this one.
        setError(null);
      } else {
        setError(reason);
      }
      throw reason;
    } finally {
      setBusy(false);
    }
  }

  if (method === 'device') {
    return (
      <WelcomeScreen tokenInvalid={tokenInvalid} problem={shownProblem} showAppSkeleton={!waiting} onBack={onBack}>
        <DevicePanel key={panelKey} onUseToken={() => setMethod('token')} onWaitingChange={handleWaitingChange} onProblem={setProblem} unavailableReason={unavailableReason} />
      </WelcomeScreen>
    );
  }

  return (
    <Stack as="main" gap="none" className={styles.screen}>
      <Stack padding="normal" gap="normal">
        <SignInHeader onBack={onBack} />
        <SignInProblemBanner problem={shownProblem} />
      </Stack>
      <Stack direction="horizontal" justify="center" paddingInline="normal" paddingBlock="spacious" gap="none">
        <Stack gap="spacious" className={styles.column}>
          <Title level="page" as="h2">
            Set up a personal access token
          </Title>
          <TokenPanel onSubmit={handleSubmit} error={error} busy={busy} offerSignOut unavailableReason={unavailableReason} keepProjectScope={keepProjectScope} />
        </Stack>
      </Stack>
    </Stack>
  );
}
