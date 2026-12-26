import type { CalendarDateTime } from '@internationalized/date';
import { Banner, Dialog, FormControl, Radio, RadioGroup, Stack, type DialogButtonProps } from '@primer/react';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import { focusAfterLastInput, focusPane } from '../../hooks/focus-pane';
import { checkCustomTime, defaultCustomTime, presetTime, reminderPresets, type CustomTimeProblem, type PresetId } from '../../inbox/reminder-times';
import type { Thread } from '../../ipc/bindings/Thread';
import { upcomingReminder } from '../../inbox/reminder-state';
import { lookupThreads, useInboxStore } from '../../store/inbox-store';
import { useViewStore, type ReminderTarget } from '../../store/view-store';
import { formatDateTime } from '../app-shell/format-time';
import { SubjectIcon } from '../thread-list/subject-icon';
import { DateTimeField, type DateTimeFieldHandle } from './date-time-field';
import styles from './reminder-dialog.module.css';

const PRESET_LABELS: Record<PresetId, string> = { laterToday: 'Later today', tomorrow: 'Tomorrow', nextWeek: 'Next week' };

const PROBLEM_MESSAGES: Record<CustomTimeProblem, string> = {
  empty: 'Enter a date and time.',
  passedDate: 'Choose a date in the future.',
  passedTime: 'Choose a time in the future.',
  lateDate: 'Choose a date within the next 3 months.',
  lateTime: 'Choose a time within the next 3 months.',
};

function formatPresetTime(time: Date): string {
  return time.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/** Gives focus back to the control that opened the dialog, or to what is left of it. */
function restoreFocus({ itemKey, opener }: ReminderTarget) {
  if (opener?.isConnected) {
    // A row's controls are hidden, and can't take focus, until focus is in the row.
    focusAfterLastInput(opener.closest<HTMLElement>('[data-item-key]'));
    focusAfterLastInput(opener);
    return;
  }
  const row = [...document.querySelectorAll<HTMLElement>('[data-item-key]')].find((element) => element.dataset.itemKey === itemKey);
  if (row) {
    focusAfterLastInput(row);
  } else {
    focusPane('list', { ring: false });
  }
}

function close() {
  const { reminderDialog, closeReminderDialog } = useViewStore.getState();
  closeReminderDialog();
  if (reminderDialog !== null) {
    // After the dialog has gone and the list shows the change.
    requestAnimationFrame(() => restoreFocus(reminderDialog));
  }
}

/** Sets, changes, or removes the reminder of the thread the view store names. */
export function ReminderDialog() {
  const target = useViewStore((state) => state.reminderDialog);
  const threads = useInboxStore((state) => state.threads);
  const pending = useInboxStore((state) => state.pending);
  const openedThread = useInboxStore((state) => state.openedThread);
  const doneThreads = useInboxStore((state) => state.doneThreads);
  const thread = useMemo(() => (target === null ? undefined : lookupThreads(threads, pending, doneThreads, openedThread).find((candidate) => candidate.rowKey === target.rowKey)), [target, threads, pending, doneThreads, openedThread]);
  // A sync removed the thread.
  const gone = target !== null && thread === undefined;

  useEffect(() => {
    if (gone) {
      close();
    }
  }, [gone]);

  return thread ? <ReminderForm key={thread.rowKey} thread={thread} /> : null;
}

function ReminderForm({ thread }: { thread: Thread }) {
  const reminder = upcomingReminder(thread);
  // As of opening, so an option doesn't change or leave under the user. Submitting computes the time again.
  const [{ presets, openedAt }] = useState(() => {
    const now = new Date();
    return { presets: reminderPresets(now), openedAt: now };
  });
  const [choice, setChoice] = useState<PresetId | 'custom'>(presets[0].id);
  const [value, setValue] = useState<CalendarDateTime | null>(() => defaultCustomTime(openedAt));
  const [problem, setProblem] = useState<CustomTimeProblem | null>(null);
  const firstChoiceRef = useRef<HTMLInputElement>(null);
  const bannerRef = useRef<HTMLElement>(null);
  const currentTimeId = useId();
  const fieldRef = useRef<DateTimeFieldHandle>(null);
  const formId = useId();
  const title = reminder ? 'Change reminder' : 'Set reminder';
  const subtitle = (
    <Stack as="span" direction="horizontal" gap="condensed" align="start">
      <SubjectIcon thread={thread} />
      <span>{thread.title}</span>
    </Stack>
  );

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const now = new Date();
    let time: Date;
    if (choice === 'custom') {
      const isBlank = value === null || fieldRef.current?.hasBlankPart();
      const result = checkCustomTime(isBlank ? '' : value.toString(), now);
      if ('problem' in result) {
        // Rendered before focus moves, so the field is read with its message.
        flushSync(() => setProblem(result.problem));
        fieldRef.current?.focus();
        return;
      }
      time = result.time;
    } else {
      time = presetTime(choice, now);
    }
    void useInboxStore.getState().setReminder(thread.rowKey, time.toISOString());
    close();
  }

  // The browser submits the form on Return in a radio button, which would save Custom before the user has seen its date.
  function handleRadioKeyDown(event: KeyboardEvent) {
    if (event.key === 'Enter') {
      event.preventDefault();
    }
  }

  function handleRemove() {
    void useInboxStore.getState().removeReminder(thread.rowKey);
    close();
  }

  const footerButtons: DialogButtonProps[] = [
    { content: 'Cancel', onClick: close },
    { buttonType: 'primary', content: title, type: 'submit', form: formId },
  ];

  return (
    <Dialog title={title} subtitle={subtitle} width="large" position={{ narrow: 'fullscreen', regular: 'center' }} initialFocusRef={reminder ? bannerRef : firstChoiceRef} onClose={close} footerButtons={footerButtons}>
      <form id={formId} onSubmit={handleSubmit}>
        <Stack gap="normal">
          {reminder ? (
            // Focus starts here, not on its button, so that Return right after opening removes nothing.
            <Banner
              ref={bannerRef}
              tabIndex={-1}
              aria-describedby={currentTimeId}
              variant="info"
              title="Current reminder"
              hideTitle
              actionsLayout="inline"
              primaryAction={<Banner.PrimaryAction onClick={handleRemove}>Remove reminder</Banner.PrimaryAction>}
            >
              <Banner.Description id={currentTimeId}>{`Set for ${formatDateTime(reminder.dueAt)}.`}</Banner.Description>
            </Banner>
          ) : null}
          <RadioGroup name="reminder-time" onChange={(selected) => setChoice(selected as PresetId | 'custom')}>
            <RadioGroup.Label>{reminder ? 'New time' : 'Time'}</RadioGroup.Label>
            {presets.map(({ id, time }, index) => (
              <FormControl key={id}>
                <Radio ref={index === 0 ? firstChoiceRef : undefined} value={id} defaultChecked={index === 0} onKeyDown={handleRadioKeyDown} />
                <FormControl.Label>{PRESET_LABELS[id]}</FormControl.Label>
                <FormControl.Caption>{formatPresetTime(time)}</FormControl.Caption>
              </FormControl>
            ))}
            <FormControl>
              <Radio value="custom" onKeyDown={handleRadioKeyDown} />
              <FormControl.Label>Custom</FormControl.Label>
            </FormControl>
          </RadioGroup>
          {choice === 'custom' ? (
            <div className={styles.custom}>
              <DateTimeField ref={fieldRef} label="Date and time" caption="Up to 3 months from now." error={problem && PROBLEM_MESSAGES[problem]} value={value} onChange={setValue} onEdit={() => setProblem(null)} />
            </div>
          ) : null}
        </Stack>
      </form>
    </Dialog>
  );
}
