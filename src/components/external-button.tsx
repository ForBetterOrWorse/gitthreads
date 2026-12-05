import { LinkExternalIcon } from '@primer/octicons-react';
import { Button } from '@primer/react';
import type { ComponentProps } from 'react';

/** Marks a control that opens a page in the browser, after its label, so the reader knows the app hands off before they press it. */
export const OPENS_BROWSER_ICON = LinkExternalIcon;

type ExternalButtonProps = Omit<ComponentProps<typeof Button>, 'leadingVisual' | 'trailingVisual'>;

/** A button that opens a page in the browser, such as Open on GitHub. Gray unless opening the page is what the view is for, as on the sign-in screen. */
export function ExternalButton(props: ExternalButtonProps) {
  return <Button {...props} trailingVisual={OPENS_BROWSER_ICON} />;
}
