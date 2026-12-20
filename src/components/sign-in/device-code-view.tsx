import { CheckIcon, CopyIcon } from '@primer/octicons-react';
import { Banner, Button, IconButton, Spinner, Stack } from '@primer/react';
import { useEffect, useRef, useState } from 'react';
import type { DeviceCode } from '../../ipc/bindings/DeviceCode';
import { openLink } from '../../ipc/commands';
import { ExternalButton } from '../external-button';
import { announce } from '../live-region/announce';
import styles from './device-code-view.module.css';

const COPIED_RESET_MS = 2000;
const PHISHING_WARNING = 'Only enter this code on github.com/login/device, and only if you started this sign-in in GitThreads.';

function spokenCode(userCode: string): string {
  return userCode.split('').join(' ');
}

type DeviceCodeViewProps = {
  code: DeviceCode;
  onCancel: () => void;
};

/** The code a person enters on GitHub to approve a device flow, with the way to open GitHub and the way out. The sign-in screen and the Permissions dialog both show it. */
export function DeviceCodeView({ code, onCancel }: DeviceCodeViewProps) {
  const [copied, setCopied] = useState(false);
  const openRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    openRef.current?.focus();
    announce(`Your sign-in code is ${spokenCode(code.userCode)}. Enter it on GitHub to continue.`);
  }, [code.userCode]);

  useEffect(() => {
    if (!copied) {
      return undefined;
    }
    const timer = setTimeout(() => setCopied(false), COPIED_RESET_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  function handleCopy() {
    navigator.clipboard
      .writeText(code.userCode)
      .then(() => {
        announce('Code copied');
        setCopied(true);
      })
      .catch(() => announce("Couldn't copy the code."));
  }

  return (
    <Stack gap="normal" align="center" className={styles.view}>
      <p className={styles.hint}>Open the GitHub link below and enter this code.</p>
      <div className={styles.codeBox}>
        <p className={styles.code} data-testid="device-code">
          {code.userCode}
        </p>
        <IconButton variant="invisible" className={copied ? styles.copied : undefined} icon={copied ? CheckIcon : CopyIcon} aria-label={copied ? 'Copied' : 'Copy code'} onClick={handleCopy} />
      </div>
      <ExternalButton ref={openRef} variant="primary" onClick={() => void openLink(code.verificationUri)}>
        Open GitHub
      </ExternalButton>
      <Banner className={styles.banner} title="Check the address before you enter the code" variant="warning" hideTitle>
        <Banner.Description>{PHISHING_WARNING}</Banner.Description>
      </Banner>
      <Stack direction="horizontal" gap="condensed" align="center">
        <Spinner size="small" />
        <span className={styles.hint}>Waiting for you to approve on GitHub</span>
        <Button variant="invisible" onClick={onCancel}>
          Cancel
        </Button>
      </Stack>
    </Stack>
  );
}
