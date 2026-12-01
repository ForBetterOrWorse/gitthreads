import { Banner } from '@primer/react';
import { useViewStore } from '../../store/view-store';
import { BannerSlot } from '../app-shell/banner-slot';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';

type FailureBannerProps = {
  /** Called after the banner is dismissed or its action runs, to return focus to the list. */
  onDismiss: () => void;
};

export function FailureBanner({ onDismiss }: FailureBannerProps) {
  const failure = useViewStore((state) => state.failure);

  function handleDismiss() {
    useViewStore.getState().setFailure(null);
    onDismiss();
  }

  const text = failure?.message ?? null;
  // Each failure is a new object, so a second identical failure is announced again.
  useAnnounceOnShow(text, { key: failure });

  const action = failure?.action;

  return (
    <BannerSlot>
      {text ? (
        <Banner
          title={failure?.blocked ? 'Action not available' : 'Action failed'}
          hideTitle
          variant={failure?.blocked ? 'warning' : 'critical'}
          flush
          onDismiss={handleDismiss}
          primaryAction={
            action ? (
              <Banner.PrimaryAction
                onClick={() => {
                  action.onAction();
                  handleDismiss();
                }}
              >
                {action.label}
              </Banner.PrimaryAction>
            ) : undefined
          }
        >
          <Banner.Description>{text}</Banner.Description>
        </Banner>
      ) : null}
    </BannerSlot>
  );
}
