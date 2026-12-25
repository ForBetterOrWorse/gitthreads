import { ClockIcon } from '@primer/octicons-react';
import { Button } from '@primer/react';
import type { RefObject } from 'react';
import { reminderState } from '../../inbox/reminder-state';
import { presetTime } from '../../inbox/reminder-times';
import type { ThreadReminder } from '../../ipc/bindings/ThreadReminder';
import { useInboxStore } from '../../store/inbox-store';
import { leavesWhen } from '../thread-list/reminder-text';
import { useStartOfToday } from '../thread-list/use-start-of-today';
import { PanelPrompt } from './panel-prompt';

type ReminderBannerProps = {
  rowKey: string;
  reminder: ThreadReminder | null;
  /** Takes focus when the button is pressed, because the button leaves with the banner. */
  bodyRef: RefObject<HTMLElement | null>;
};

/** Says when a thread whose due reminder was opened leaves Reminders, and offers to keep it there with a new reminder. */
export function ReminderBanner({ rowKey, reminder, bodyRef }: ReminderBannerProps) {
  const today = useStartOfToday();
  if (reminder === null || reminderState(reminder) !== 'opened') {
    return null;
  }

  function remindTomorrow() {
    const dueAt = presetTime('tomorrow', new Date()).toISOString();
    bodyRef.current?.focus();
    void useInboxStore.getState().setReminder(rowKey, dueAt);
  }

  return (
    <PanelPrompt
      tile={{ icon: <ClockIcon size={24} />, tone: 'severe' }}
      title="This reminder already went off"
      description={`The thread will be removed from Reminders ${leavesWhen(reminder.leavesAt as string, today)}.`}
      actions={<Button onClick={remindTomorrow}>Remind me tomorrow</Button>}
    />
  );
}
