import { Banner, Stack } from '@primer/react';
import type { ReactNode } from 'react';
import type { SignInProblem } from '../feedback/github-errors';
import { AppSkeleton } from './app-skeleton';
import { SignInHeader } from './sign-in-header';
import { SignInProblemBanner } from './sign-in-problem-banner';
import styles from './welcome-screen.module.css';

type WelcomeScreenProps = {
  /** True when a stored sign-in stopped working. */
  tokenInvalid: boolean;
  /** A failure about GitHub or the connection, shown as a banner at the top. */
  problem?: SignInProblem | null;
  /** Draws the faint app outline behind the screen. */
  showAppSkeleton: boolean;
  /** Shows a back button beside the title. */
  onBack?: () => void;
  /** The sign-in method. */
  children: ReactNode;
};

export function WelcomeScreen({ tokenInvalid, problem = null, showAppSkeleton, onBack, children }: WelcomeScreenProps) {
  return (
    <Stack as="main" gap="none" className={styles.screen}>
      <AppSkeleton visible={showAppSkeleton} />
      <Stack padding="normal" gap="normal">
        <SignInHeader onBack={onBack} />
        {tokenInvalid ? (
          <Banner title="Sign-in expired" hideTitle variant="warning">
            <Banner.Description>Your sign-in stopped working. Sign in again to continue.</Banner.Description>
          </Banner>
        ) : null}
        <SignInProblemBanner problem={problem} />
      </Stack>
      <Stack direction="horizontal" align="center" justify="center" paddingInline="normal" gap="none" className={styles.content}>
        <Stack gap="spacious" align="center" className={styles.column}>
          {children}
        </Stack>
      </Stack>
    </Stack>
  );
}
