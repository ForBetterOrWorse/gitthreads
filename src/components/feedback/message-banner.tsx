import { Banner, Button, Stack } from '@primer/react';
import { useId, type Ref } from 'react';
import { BannerSlot } from '../app-shell/banner-slot';
import { OPENS_BROWSER_ICON } from '../external-button';
import type { Message } from './message';
import styles from './message-banner.module.css';

type MessageBannerProps = {
  /** `null` while nothing should show. */
  message: Message | null;
  /** `pane` is flush at the top edge of one pane and about that pane's content. `section` is a bordered box in place of one section's content, about that section only. */
  placement: 'pane' | 'section';
  /** Lets a control point at the banner with `aria-describedby`. */
  id?: string;
  /** The banner takes focus programmatically, so a caller can move focus to it. */
  ref?: Ref<HTMLElement>;
};

/** A message as a banner whose box shows its scope: one pane, or one section within it. */
export function MessageBanner({ message, placement, id, ref }: MessageBannerProps) {
  if (message === null) {
    return <BannerSlot>{null}</BannerSlot>;
  }
  const { variant } = message;
  return <BannerSlot>{variant === 'muted' ? <MutedBox message={message} id={id} ref={ref} /> : <MessageAsBanner message={message} variant={variant} placement={placement} id={id} ref={ref} />}</BannerSlot>;
}

type MessageAsBannerProps = { message: Message; variant: Exclude<Message['variant'], 'muted'>; placement: MessageBannerProps['placement']; id?: string; ref?: Ref<HTMLElement> };

function MessageAsBanner({ message, variant, placement, id, ref }: MessageAsBannerProps) {
  return (
    <Banner
      id={id}
      ref={ref}
      tabIndex={-1}
      flush={placement === 'pane'}
      title={message.title}
      hideTitle={message.hideTitle}
      variant={variant}
      primaryAction={
        message.action && (
          <Banner.PrimaryAction onClick={message.action.onClick} trailingVisual={message.action.external ? OPENS_BROWSER_ICON : undefined}>
            {message.action.label}
          </Banner.PrimaryAction>
        )
      }
    >
      {message.description !== null && <Banner.Description>{message.description}</Banner.Description>}
    </Banner>
  );
}

/** A quiet bordered box: the reason is in a banner above, so this only marks what is missing. */
function MutedBox({ message, id, ref }: { message: Message; id?: string; ref?: Ref<HTMLElement> }) {
  const Icon = message.icon;
  const titleId = useId();
  // A caller can move focus here, so the box carries the title as its name.
  return (
    <div id={id} ref={ref as Ref<HTMLDivElement>} tabIndex={-1} role="group" aria-labelledby={titleId} className={styles.muted}>
      <Stack direction="horizontal" align="center" gap="condensed" padding="normal">
        <Icon aria-hidden="true" className={styles.icon} />
        <span id={titleId} className={styles.title}>
          {message.title}
        </span>
        {message.action && (
          <Button size="small" trailingVisual={message.action.external ? OPENS_BROWSER_ICON : undefined} onClick={message.action.onClick}>
            {message.action.label}
          </Button>
        )}
      </Stack>
    </div>
  );
}
