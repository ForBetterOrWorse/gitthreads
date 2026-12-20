import { useEffect, useState } from 'react';
import { useGithubUnavailableReason } from '../../hooks/use-rate-limit-hold';
import type { SignInError } from '../../ipc/bindings/SignInError';
import { getReadProjectChanges, isSignInError } from '../../ipc/commands';
import { onReadProjectChangesChanged } from '../../ipc/events';
import { useSessionStore } from '../../store/session-store';
import { clearNoExpiryDismissal } from '../../store/storage-keys';
import { TokenPanel } from '../sign-in/token-panel';

export function ReplaceTokenForm() {
  const validateToken = useSessionStore((state) => state.validateToken);
  const signIn = useSessionStore((state) => state.signIn);
  const login = useSessionStore((state) => state.session?.account?.login);
  const mockMode = useSessionStore((state) => state.session?.mockMode ?? false);
  const currentLogin = login ?? 'the signed-in account';
  const [error, setError] = useState<SignInError | null>(null);
  const [busy, setBusy] = useState(false);
  const unavailableReason = useGithubUnavailableReason();
  const [keepProjectScope, setKeepProjectScope] = useState(false);

  useEffect(() => {
    let active = true;
    const refresh = () => {
      getReadProjectChanges()
        .then((settings) => {
          if (active) {
            setKeepProjectScope(settings.enabled);
          }
        })
        .catch(() => null);
    };
    refresh();
    const unlisten = onReadProjectChangesChanged(refresh).catch(() => null);
    return () => {
      active = false;
      void unlisten.then((stop) => stop?.());
    };
  }, []);

  async function handleSubmit(token: string) {
    setBusy(true);
    setError(null);
    try {
      const check = await validateToken(token);
      if (!check.sameAccount) {
        // Another account's token saves nothing. The user signs out first to switch.
        const refusal: SignInError = { kind: 'otherAccount', signedIn: currentLogin, attempted: check.account.login };
        setError(refusal);
        throw refusal;
      }
      await signIn(token);
    } catch (reason) {
      if (!isSignInError(reason)) {
        throw reason;
      }
      setError(reason);
      throw reason;
    } finally {
      setBusy(false);
    }
    clearNoExpiryDismissal();
  }

  return (
    <TokenPanel
      onSubmit={handleSubmit}
      error={error}
      busy={busy}
      submitLabel="Replace token"
      purpose="replaceToken"
      successText="Token replaced."
      mockTokens={mockMode && login ? [`ghp_${login}`, `ghp_2_${login}`] : undefined}
      unavailableReason={unavailableReason}
      keepProjectScope={keepProjectScope}
    />
  );
}
