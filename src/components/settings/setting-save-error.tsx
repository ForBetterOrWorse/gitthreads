import { InlineMessage } from '@primer/react/experimental';
import { SETTING_SAVE_FAILED } from '../feedback/github-errors';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';

/** The message under a settings switch whose save failed. The switch's `aria-describedby` points at `id`. */
export function SettingSaveError({ id, failed }: { id: string; failed: boolean }) {
  const message = failed ? SETTING_SAVE_FAILED : null;
  useAnnounceOnShow(message);

  return message ? (
    <InlineMessage id={id} variant="critical">
      {message}
    </InlineMessage>
  ) : null;
}
