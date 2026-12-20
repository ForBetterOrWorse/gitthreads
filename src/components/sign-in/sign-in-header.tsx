import { ArrowLeftIcon } from '@primer/octicons-react';
import { Heading, IconButton, Stack } from '@primer/react';
import { backShortcut } from '../../hooks/use-back-shortcut';
import styles from './sign-in-header.module.css';

type SignInHeaderProps = {
  /** Shows a back button beside the title. Omit it on the home screen. */
  onBack?: () => void;
};

export function SignInHeader({ onBack }: SignInHeaderProps) {
  return (
    <Stack direction="horizontal" align="center" gap="condensed">
      {onBack ? <IconButton variant="invisible" icon={ArrowLeftIcon} aria-label="Back" description="Back" className={styles.back} keybindingHint={backShortcut()} onClick={onBack} /> : null}
      <Heading as="h1" variant="medium">
        GitThreads
      </Heading>
    </Stack>
  );
}
