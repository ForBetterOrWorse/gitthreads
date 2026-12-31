import { LinkExternalIcon } from '@primer/octicons-react';
import { Button } from '@primer/react';
import type { ComponentProps, ReactNode } from 'react';
import styles from './external-button.module.css';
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
  return <ShortcutIconButton {...props} {...pageLinkHandlers(link)} icon={OPENS_BROWSER_ICON} aria-label="Open on GitHub" shortcut="openOnGithub" />;
}

/** Text that reads as a link inside a sentence and opens a page in the browser. */
export function ExternalLinkButton({ link, children }: { link: PageLink; children: ReactNode }) {
  return (
    <Link variant="inline" as="button" type="button" {...pageLinkHandlers(link)}>
      {children}
    </Link>
  );
}

/** The title of an issue, project, or other page that stands on its own, not in a sentence. */
export function ExternalTitleButton({ link, title, number }: { link: PageLink; title: string; number?: number }) {
  const lastWord = title.lastIndexOf(' ') + 1;
  return (
    <Link variant="standalone" as="button" type="button" className={styles.title} {...pageLinkHandlers(link)}>
      {title.slice(0, lastWord)}
      {/* The last word wraps together with what follows it, so the number and icon never start a line alone. */}
      <span className={styles.titleEnd}>
        {title.slice(lastWord)}
        {number !== undefined && <span className={styles.number}> #{number}</span>}
        <OPENS_BROWSER_ICON size={12} className={styles.icon} />
      </span>
    </Link>
  );
}
