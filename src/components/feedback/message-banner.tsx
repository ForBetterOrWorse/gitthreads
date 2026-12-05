import { Banner, VisuallyHidden } from '@primer/react';
import { useId, type Ref } from 'react';
import { BannerSlot } from '../app-shell/banner-slot';
import { OPENS_BROWSER_ICON } from '../external-button';
import type { Message } from './message';

type MessageBannerProps = {
  /** `null` while nothing should show. */
  message: Message | null;
  /** `pane` is flush at the top edge of one pane and about that pane's content. `section` is a bordered box in place of one section's content, about that section only. */
  placement: 'pane' | 'section';
  /** The banner takes focus programmatically, so a caller can move focus to it. */
  ref?: Ref<HTMLElement>;
};

/** A message as a banner whose box shows its scope: one pane, or one section within it. */
export function MessageBanner({ message, placement, ref }: MessageBannerProps) {
  const reasonId = useId();
  const reason = message?.action?.unavailableReason;
  return (
    <BannerSlot>
      {message === null ? null : (
        <Banner
          ref={ref}
          tabIndex={-1}
          flush={placement === 'pane'}
          title={message.title}
          variant={message.variant}
          primaryAction={
            message.action && (
              <Banner.PrimaryAction
                aria-disabled={reason !== undefined}
                aria-describedby={reason === undefined ? undefined : reasonId}
                onClick={reason === undefined ? message.action.onClick : undefined}
                trailingVisual={message.action.external ? OPENS_BROWSER_ICON : undefined}
              >
                {message.action.label}
              </Banner.PrimaryAction>
            )
          }
        >
          <Banner.Description>{message.description}</Banner.Description>
          {reason !== undefined && <VisuallyHidden id={reasonId}>{reason}</VisuallyHidden>}
        </Banner>
      )}
    </BannerSlot>
  );
}
