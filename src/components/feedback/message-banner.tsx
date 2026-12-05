import { Banner } from '@primer/react';
import type { Ref } from 'react';
import { BannerSlot } from '../app-shell/banner-slot';
import { OPENS_BROWSER_ICON } from '../external-button';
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
            message.action && (
              <Banner.PrimaryAction onClick={message.action.onClick} trailingVisual={message.action.external ? OPENS_BROWSER_ICON : undefined}>
                {message.action.label}
              </Banner.PrimaryAction>
            )
          }
        >
          <Banner.Description>{message.description}</Banner.Description>
        </Banner>
      )}
    </BannerSlot>
  );
}
