import { useEffect, useState } from 'react';
import { onReadProjectChangesChanged } from '../ipc/events';
import { stopListening } from '../ipc/stop-listening';

/** How often the Read project changes setting has changed while mounted. A fetch whose answer depends on the setting adds it to its revision. */
export function useProjectSettingChanges(): number {
  const [changes, setChanges] = useState(0);
  useEffect(() => {
    const unlisten = onReadProjectChangesChanged(() => setChanges((count) => count + 1));
    return () => stopListening(unlisten);
  }, []);
  return changes;
}
