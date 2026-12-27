import type { Icon } from '@primer/octicons-react';
import type { MouseEvent, ReactNode } from 'react';
import { OPENS_BROWSER_ICON } from '../external-button';
import { pageLinkHandlers, type PageLink } from '../page-link';

/** Runs `onClick`, or opens `link` in the browser with the external-link icon after the label and shows the link menu on right-click. */
export type MessageAction = { label: string } & ({ onClick: (event: MouseEvent<HTMLButtonElement>) => void } | { link: PageLink });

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

/** The button props of a message's action. */
export function actionButtonProps(action: MessageAction) {
  return 'link' in action ? { ...pageLinkHandlers(action.link), trailingVisual: OPENS_BROWSER_ICON } : { onClick: action.onClick };
}
