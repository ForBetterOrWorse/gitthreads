import { CheckIcon, CopyIcon } from '@primer/octicons-react';
import { Dialog, Spinner, Stack, Text, type DialogButtonProps } from '@primer/react';
import { useEffect, useState, type RefObject } from 'react';
import { getDiagnosticLog } from '../../ipc/commands';
import { announce } from '../live-region/announce';
import styles from './diagnostic-log-dialog.module.css';

const COPIED_RESET_MS = 2000;

type DiagnosticLogDialogProps = {
  onClose: () => void;
  /** The control that opened the dialog, which gets focus back when it closes. */
  returnFocusRef: RefObject<HTMLElement | null>;
};

export function DiagnosticLogDialog({ onClose, returnFocusRef }: DiagnosticLogDialogProps) {
  const [text, setText] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    // The dialog can close before the text arrives, and a late result must not set state then.
    let stale = false;
    void getDiagnosticLog().then((log) => {
      if (!stale) {
        setText(log);
      }
    });
    return () => {
      stale = true;
    };
  }, []);

  useEffect(() => {
    if (!copied) {
      return undefined;
    }
    const timer = setTimeout(() => setCopied(false), COPIED_RESET_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  function handleCopy() {
    if (text === null) {
      return;
    }
    navigator.clipboard
      .writeText(text)
      .then(() => {
        announce('Diagnostic log copied');
        setCopied(true);
      })
      .catch(() => announce("Couldn't copy the diagnostic log."));
  }

  const footerButtons: DialogButtonProps[] = [
    { buttonType: 'default', content: 'Close', autoFocus: true, onClick: onClose },
    { buttonType: 'primary', content: copied ? 'Copied' : 'Copy', leadingVisual: copied ? CheckIcon : CopyIcon, 'aria-disabled': text === null, onClick: handleCopy },
  ];

  return (
    <Dialog title="Diagnostic log" width="large" returnFocusRef={returnFocusRef} onClose={onClose} footerButtons={footerButtons}>
      <Stack gap="normal">
        <Text as="p" size="medium" className={styles.description}>
          GitThreads records app events and errors to help fix bugs. The log holds no notifications, repositories, or account details.
        </Text>
        {text === null ? (
          <Spinner size="small" srText="Loading the diagnostic log" />
        ) : (
          // The text can be long, so the area scrolls and takes focus to let keyboard users scroll it.
          // eslint-disable-next-line jsx-a11y-x/no-noninteractive-tabindex -- a scrollable region must be focusable (WCAG 2.1.1).
          <pre className={styles.log} tabIndex={0} role="region" aria-label="Diagnostic log text">
            {text}
          </pre>
        )}
      </Stack>
    </Dialog>
  );
}
