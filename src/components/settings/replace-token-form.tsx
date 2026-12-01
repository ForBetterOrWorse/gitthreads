import { useState } from 'react';
import type { SignInError } from '../../ipc/bindings/SignInError';
import { isSignInError } from '../../ipc/commands';
import { useSessionStore } from '../../store/session-store';
import { NO_EXPIRY_DISMISSED_KEY } from '../../store/storage-keys';
import { announce } from '../live-region/announce';
import { TokenPanel } from '../sign-in/token-panel';

function clearNoExpiryDismissal(): void {
  try {
    localStorage.removeItem(NO_EXPIRY_DISMISSED_KEY);
  } catch {
    // Storage is unavailable, so there is nothing to clear.
  }
}

export function ReplaceTokenForm() {
  const validateToken = useSessionStore((state) => state.validateToken);
  const signIn = useSessionStore((state) => state.signIn);
  const currentLogin = useSessionStore((state) => state.session?.account?.login ?? 'the signed-in account');
  const [error, setError] = useState<SignInError | null>(null);
  const [busy, setBusy] = useState(false);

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
      setError(isSignInError(reason) ? reason : { kind: 'network', message: String(reason) });
      throw reason;
    } finally {
      setBusy(false);
    }
    clearNoExpiryDismissal();
    announce('Token replaced');
  }

  return <TokenPanel onSubmit={handleSubmit} error={error} busy={busy} submitLabel="Replace token" />;
}
