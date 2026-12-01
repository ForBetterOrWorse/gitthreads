import { CheckIcon, CopyIcon } from '@primer/octicons-react';
import { Banner, IconButton, Stack } from '@primer/react';
import { useEffect, useId, useRef, useState } from 'react';
import { announce } from '../live-region/announce';
import styles from './open-link-fallback.module.css';

const COPIED_RESET_MS = 2000;

export const OPEN_LINK_FAILED_TITLE = "Couldn't open GitHub";
export const OPEN_LINK_FAILED_TEXT = 'Copy this link and paste it into your browser.';
/** The title when the link was opened from inside the app. */
export const OPEN_LINK_FAILED_IN_APP_TITLE = "Couldn't open the link.";

type OpenLinkFallbackProps = {
  /** The link the app tried to open. */
  address: string;
  /**
   * Pass it when the banner shows away from the control that failed (the top of the conversation pane). It adds a dismiss
   * button, uses the in-app title, and leaves focus and the announcement to the caller.
   */
  onDismiss?: () => void;
};

/** Takes the place of a control that opens GitHub after the operating system refused to open it. */
export function OpenLinkFallback({ address, onDismiss }: OpenLinkFallbackProps) {
  const away = onDismiss !== undefined;
  const [copied, setCopied] = useState(false);
  const bannerRef = useRef<HTMLElement>(null);
  const textId = useId();

  // The banner replaces the control that was just pressed, so focus moves to it and a screen reader reads it.
  useEffect(() => {
    if (!away) {
      bannerRef.current?.focus();
    }
  }, [away]);

  useEffect(() => {
    if (!copied) {
      return undefined;
    }
    const timer = setTimeout(() => setCopied(false), COPIED_RESET_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  function handleCopy() {
    navigator.clipboard
      .writeText(address)
      .then(() => {
        announce('Link copied');
        setCopied(true);
      })
      .catch(() => announce("Couldn't copy the link."));
  }

  return (
    <Banner ref={bannerRef} title={away ? OPEN_LINK_FAILED_IN_APP_TITLE : OPEN_LINK_FAILED_TITLE} variant="warning" flush={away} onDismiss={onDismiss} aria-describedby={textId}>
      <Banner.Description>
        <Stack gap="condensed">
          <p id={textId} className={styles.text}>
            {OPEN_LINK_FAILED_TEXT}
          </p>
          <div className={styles.address}>
            <code className={styles.link} data-testid="fallback-link">
              {address}
            </code>
            <IconButton variant="invisible" className={copied ? styles.copied : undefined} icon={copied ? CheckIcon : CopyIcon} aria-label={copied ? 'Copied' : 'Copy link'} onClick={handleCopy} />
          </div>
        </Stack>
      </Banner.Description>
    </Banner>
  );
}
