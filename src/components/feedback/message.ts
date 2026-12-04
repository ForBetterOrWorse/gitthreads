import type { Icon } from '@primer/octicons-react';
import type { MouseEvent, ReactNode } from 'react';

export type MessageAction = {
  label: string;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  /** Opens a page outside the app: draws the external-link icon. */
  external?: boolean;
};

export type Message = {
  title: string;
  description: ReactNode;
  /** Banner variant. `MissingContent` ignores it and always draws the muted icon (Primer). */
  variant: 'critical' | 'warning' | 'info';
  icon: Icon; // AlertIcon for errors
  primaryAction?: MessageAction;
  secondaryAction?: MessageAction;
};
