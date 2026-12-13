import { Banner } from '@primer/react';
import { useViewStore } from '../../store/view-store';
import { BannerSlot } from './banner-slot';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';

type ActionFailureBannerProps = {
  /** Called after the banner is dismissed, to move focus off the leaving button. */
  onDismiss: () => void;
};

/**
 * The result of a triage press that no control can hold: the press may come from a row button that disappears, the bulk bar, or a key.
 * A local save failure (a full disk) and Done or Read refused on a thread that isn't open because it has new updates.
 */
export function ActionFailureBanner({ onDismiss }: ActionFailureBannerProps) {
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
                  // The action moves focus itself, such as to the first loaded item.
                  useViewStore.getState().setFailure(null);
                  action.onAction();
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
