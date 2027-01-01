import { InlineMessage } from '@primer/react/experimental';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';

/** The message under a settings control whose action failed, or nothing while `message` is `null`. The control's `aria-describedby` points at `id`. */
export function SettingError({ id, message }: { id: string; message: string | null }) {
  useAnnounceOnShow(message);

  return message ? (
    <InlineMessage id={id} variant="critical">
      {message}
    </InlineMessage>
  ) : null;
}
