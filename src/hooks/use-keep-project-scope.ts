import { useEffect, useState } from 'react';
import { getReadProjectChanges } from '../ipc/commands';
import { onReadProjectChangesChanged } from '../ipc/events';
import { stopListening } from '../ipc/stop-listening';
import { useSessionStore } from '../store/session-store';

/** Whether the account has Read project changes on, so a new token needs `read:project`. False without an account. */
export function useKeepProjectScope(): boolean {
  const accountId = useSessionStore((state) => (state.session?.status === 'signedOut' ? null : (state.session?.account?.id ?? null)));
  // The account the setting was last read as on for, so that a value read for one account never answers for another or for none.
  const [enabledFor, setEnabledFor] = useState<number | null>(null);

  useEffect(() => {
    if (accountId === null) {
      return;
    }
    let active = true;
    const refresh = () => {
      getReadProjectChanges()
        .then((settings) => {
          if (active) {
            setEnabledFor(settings.enabled ? accountId : null);
          }
        })
        .catch(() => null);
    };
    refresh();
    const unlisten = onReadProjectChangesChanged(refresh);
    return () => {
      active = false;
      stopListening(unlisten);
    };
  }, [accountId]);

  return accountId !== null && enabledFor === accountId;
}
