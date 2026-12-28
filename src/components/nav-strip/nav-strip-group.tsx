import { Stack } from '@primer/react';
import type { ReactNode } from 'react';

/** The buttons of one sidebar group, for a `NavToolbar` whose larger gap sets the groups apart. `label` is the group's name in the expanded sidebar, when it has one. */
export function NavStripGroup({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <Stack align="center" gap="condensed" role={label === undefined ? undefined : 'group'} aria-label={label}>
      {children}
    </Stack>
  );
}
