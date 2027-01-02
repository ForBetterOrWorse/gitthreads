import { useEffect } from 'react';
import { AlertIcon, CheckIcon, InfoIcon } from '@primer/octicons-react';
import { Toast, type ToastVariant } from './toast';
import { useToastStore } from './toast-store';

const SHOW_MS = 2000;

const ICONS: Record<ToastVariant, typeof InfoIcon> = { info: InfoIcon, success: CheckIcon, error: AlertIcon };

/** Shows the last message for a moment. Screen readers hear it through the live region. */
export function MessageToast() {
  const message = useToastStore((state) => state.message);

  useEffect(() => {
    if (message === null) {
      return undefined;
    }
    const timer = setTimeout(() => useToastStore.setState({ message: null }), SHOW_MS);
    return () => clearTimeout(timer);
  }, [message]);

  if (message === null) {
    return null;
  }
  const Icon = ICONS[message.variant];
  return (
    <div aria-hidden="true">
      <Toast variant={message.variant} icon={<Icon />} passThrough>
        {message.text}
      </Toast>
    </div>
  );
}
