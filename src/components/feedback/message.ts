import type { Icon } from '@primer/octicons-react';
import type { MouseEvent, ReactNode } from 'react';

export type MessageAction = {
  label: string;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  /** Opens a page in the browser: draws the external-link icon after the label. */
  external?: boolean;
};

export type Message = {
  title: string;
  /** `null` when a banner above already says why. */
  description: ReactNode;
  /** Banner variant. `muted` is for a section whose reason a banner above already states: a quiet box, not a Primer `Banner`, which has no neutral variant. `MissingContent` ignores it and always draws the muted icon (Primer). */
  variant: 'critical' | 'warning' | 'info' | 'success' | 'muted';
  icon: Icon; // AlertIcon for errors
  /** A banner whose whole message fits one line: the description is that line, and the title only names the banner for screen readers. */
  hideTitle?: boolean;
  /** The one step that can help. A message offers one at most, so the reader never has to choose between ways out. */
  action?: MessageAction;
};
