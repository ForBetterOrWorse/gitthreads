import { LinkExternalIcon } from '@primer/octicons-react';
import { Banner } from '@primer/react';
import type { Ref } from 'react';
import { BannerSlot } from '../app-shell/banner-slot';
import type { Message } from './message';

type MessageBannerProps = {
  /** `null` while nothing should show. */
  message: Message | null;
  /** The banner takes focus programmatically, so a caller can move focus to it. */
  ref?: Ref<HTMLElement>;
};

/** A message as a pane banner: flush, at the top edge of one pane, about that pane's content. */
export function MessageBanner({ message, ref }: MessageBannerProps) {
  return (
    <BannerSlot>
      {message === null ? null : (
        <Banner
          ref={ref}
          tabIndex={-1}
          flush
          title={message.title}
          variant={message.variant}
          primaryAction={
            message.primaryAction && (
              <Banner.PrimaryAction onClick={message.primaryAction.onClick} trailingVisual={message.primaryAction.external ? LinkExternalIcon : undefined}>
                {message.primaryAction.label}
              </Banner.PrimaryAction>
            )
          }
          secondaryAction={
            message.secondaryAction && (
              <Banner.SecondaryAction onClick={message.secondaryAction.onClick} trailingVisual={message.secondaryAction.external ? LinkExternalIcon : undefined}>
                {message.secondaryAction.label}
              </Banner.SecondaryAction>
            )
          }
        >
          <Banner.Description>{message.description}</Banner.Description>
        </Banner>
      )}
    </BannerSlot>
  );
}
