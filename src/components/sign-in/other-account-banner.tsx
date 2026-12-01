import { Banner, Stack } from '@primer/react';
import { InlineMessage } from '@primer/react/experimental';
import { useSessionStore } from '../../store/session-store';
import { BannerSlot } from '../app-shell/banner-slot';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { signOutErrorText } from './sign-out-error-text';

/** Shown on the expired sign-in screen, where another account's sign-in is refused. */
export function otherAccountText(signedIn: string, attempted: string): string {
  return `That sign-in is for ${attempted}. Sign in again as ${signedIn}, or sign out first to switch accounts.`;
}

type OtherAccountBannerProps = {
  signedIn: string;
  attempted: string;
};

export function OtherAccountBanner({ signedIn, attempted }: OtherAccountBannerProps) {
  const signOut = useSessionStore((state) => state.signOut);

  const signOutError = useSessionStore((state) => state.signOutError);
  const failureText = signOutError ? signOutErrorText(signOutError) : null;
  useAnnounceOnShow(failureText, { key: signOutError });

  return (
    <Stack gap="condensed">
      <Banner title="Different account" hideTitle variant="critical" primaryAction={<Banner.PrimaryAction onClick={() => void signOut()}>Sign out</Banner.PrimaryAction>}>
        <Banner.Description>{otherAccountText(signedIn, attempted)}</Banner.Description>
      </Banner>
      <BannerSlot>{failureText ? <InlineMessage variant="critical">{failureText}</InlineMessage> : null}</BannerSlot>
    </Stack>
  );
}
