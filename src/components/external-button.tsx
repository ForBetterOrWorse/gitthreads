import { LinkExternalIcon } from '@primer/octicons-react';
import { Button } from '@primer/react';
import type { ComponentProps, ReactNode } from 'react';
import { Link } from './link';
import { pageLinkHandlers, type PageLink } from './page-link';
import { ShortcutIconButton } from './shortcut-icon-button';

/** Marks a control that opens a page in the browser, after its label, so the reader knows the app hands off before they press it. */
export const OPENS_BROWSER_ICON = LinkExternalIcon;

type ExternalButtonProps = Omit<ComponentProps<typeof Button>, 'leadingVisual' | 'trailingVisual' | 'onClick' | 'onContextMenu'> & { link: PageLink };

/**
 * A button that opens a page in the browser, such as Open on GitHub. Gray unless opening the page is what the view is for, as on the sign-in screen.
 * Every control that opens a page shows the link menu on right-click.
 */
export function ExternalButton({ link, ...props }: ExternalButtonProps) {
  return <Button {...props} {...pageLinkHandlers(link)} trailingVisual={OPENS_BROWSER_ICON} />;
}

type OpenOnGithubButtonProps = Omit<ComponentProps<typeof ShortcutIconButton>, 'icon' | 'aria-label' | 'shortcut' | 'onClick' | 'onContextMenu'> & { link: PageLink };

/** The Open on GitHub icon button of a row or a pane header. */
export function OpenOnGithubButton({ link, ...props }: OpenOnGithubButtonProps) {
  return <ShortcutIconButton {...props} {...pageLinkHandlers(link)} icon={OPENS_BROWSER_ICON} aria-label="Open on GitHub" shortcut="o" />;
}

/** Text that reads as a link inside a sentence and opens a page in the browser. */
export function ExternalLinkButton({ link, children }: { link: PageLink; children: ReactNode }) {
  return (
    <Link underline as="button" type="button" {...pageLinkHandlers(link)}>
      {children}
    </Link>
  );
}
