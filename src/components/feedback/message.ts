import type { Icon } from '@primer/octicons-react';
import type { MouseEvent, ReactNode } from 'react';

export type MessageAction = {
  label: string;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  /** Opens a page in the browser: draws the external-link icon after the label. */
  external?: boolean;
  /** While set, the button stays focusable but is `aria-disabled`, and this text is its description: why it can't be pressed yet, and when. */
  unavailableReason?: string;
};

export type Message = {
  title: string;
  description: ReactNode;
  /** Banner variant. `MissingContent` ignores it and always draws the muted icon (Primer). */
  variant: 'critical' | 'warning' | 'info';
  icon: Icon; // AlertIcon for errors
  /** The one step that can help. A message offers one at most, so the reader never has to choose between ways out. */
  action?: MessageAction;
};
