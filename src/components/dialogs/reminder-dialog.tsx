import { Banner, Dialog, FormControl, Radio, RadioGroup, Stack, TextInput, type DialogButtonProps } from '@primer/react';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import { focusAfterLastInput, focusPane } from '../../hooks/focus-pane';
import { checkCustomTime, defaultCustomTime, latestReminderTime, presetTime, reminderPresets, toFieldValue, type CustomTimeProblem, type PresetId } from '../../inbox/reminder-times';
import type { Thread } from '../../ipc/bindings/Thread';
import type { ThreadReminder } from '../../ipc/bindings/ThreadReminder';
import { reminderState } from '../../inbox/reminder-state';
import { applyPending, useInboxStore } from '../../store/inbox-store';
import { useViewStore, type ReminderTarget } from '../../store/view-store';
import { formatDateTime } from '../app-shell/format-time';
import { leavesWhen } from '../thread-list/reminder-text';
import { SubjectIcon } from '../thread-list/subject-icon';
import { useStartOfToday } from '../thread-list/use-start-of-today';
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

/** What the dialog says about the reminder the thread has. */
function currentText(reminder: ThreadReminder, today: number): string {
  switch (reminderState(reminder)) {
    case 'upcoming':
      return `Your reminder is set for ${formatDateTime(reminder.dueAt)}.`;
    case 'due':
      // The 7 days are Rust's, which sets `leavesAt` only once the thread is opened.
      return 'This reminder already went off. The thread will be removed from Reminders 7 days after you open it.';
    case 'opened':
      return `This reminder already went off. The thread will be removed from Reminders ${leavesWhen(reminder.leavesAt as string, today)}.`;
  }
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
  const thread = useMemo(() => (target === null ? undefined : applyPending(threads, pending).find((candidate) => candidate.rowKey === target.rowKey)), [target, threads, pending]);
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
  const { reminder } = thread;
  // As of opening, so an option doesn't change or leave under the user. Submitting computes the time again.
  const [{ presets, openedAt }] = useState(() => {
    const now = new Date();
    return { presets: reminderPresets(now), openedAt: now };
  });
  const [choice, setChoice] = useState<PresetId | 'custom'>(presets[0].id);
  const [value, setValue] = useState(() => toFieldValue(defaultCustomTime(openedAt)));
  const [problem, setProblem] = useState<CustomTimeProblem | null>(null);
  const firstChoiceRef = useRef<HTMLInputElement>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const formId = useId();
  const today = useStartOfToday();
  const title = reminder ? 'Change reminder' : 'Set reminder';
  const isPast = reminder !== null && reminderState(reminder) !== 'upcoming';
  const subtitle = (
    <Stack as="span" direction="horizontal" gap="condensed" align="start">
      <SubjectIcon thread={thread} />
      <span>{thread.title}</span>
    </Stack>
  );

  function submit() {
    const now = new Date();
    let time: Date;
    if (choice === 'custom') {
      const result = checkCustomTime(value, now);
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

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    submit();
  }

  function handleFieldKeyDown(event: KeyboardEvent) {
    if (event.key === 'Enter') {
      event.preventDefault();
      submit();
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
    <Dialog title={title} subtitle={subtitle} width="large" position={{ narrow: 'fullscreen', regular: 'center' }} initialFocusRef={firstChoiceRef} onClose={close} footerButtons={footerButtons}>
      {/* The field's own message replaces the browser's, which `min` and `max` would otherwise show. */}
      <form id={formId} noValidate onSubmit={handleSubmit}>
        <Stack gap="normal">
          {reminder ? (
            <Banner
              variant="info"
              title="Current reminder"
              hideTitle
              // A reminder that has come due leaves on its own, so only an upcoming one can be removed.
              primaryAction={isPast ? undefined : <Banner.PrimaryAction onClick={handleRemove}>Remove reminder</Banner.PrimaryAction>}
            >
              <Banner.Description>{currentText(reminder, today)}</Banner.Description>
            </Banner>
          ) : null}
          <RadioGroup name="reminder-time" onChange={(selected) => setChoice(selected as PresetId | 'custom')}>
            <RadioGroup.Label>{reminder ? 'New time' : 'Time'}</RadioGroup.Label>
            {presets.map(({ id, time }, index) => (
              <FormControl key={id}>
                <Radio ref={index === 0 ? firstChoiceRef : undefined} value={id} defaultChecked={index === 0} />
                <FormControl.Label>{PRESET_LABELS[id]}</FormControl.Label>
                <FormControl.Caption>{formatPresetTime(time)}</FormControl.Caption>
              </FormControl>
            ))}
            <FormControl>
              <Radio value="custom" />
              <FormControl.Label>Custom</FormControl.Label>
            </FormControl>
          </RadioGroup>
          {choice === 'custom' ? (
            <FormControl required className={styles.custom}>
              <FormControl.Label>Date and time</FormControl.Label>
              <TextInput
                ref={fieldRef}
                type="datetime-local"
                value={value}
                min={toFieldValue(openedAt)}
                max={toFieldValue(latestReminderTime(openedAt))}
                validationStatus={problem ? 'error' : undefined}
                onChange={(event) => {
                  setValue(event.target.value);
                  setProblem(null);
                }}
                onKeyDown={handleFieldKeyDown}
              />
              {problem ? <FormControl.Validation variant="error">{PROBLEM_MESSAGES[problem]}</FormControl.Validation> : <FormControl.Caption>Up to 3 months from now.</FormControl.Caption>}
            </FormControl>
          ) : null}
        </Stack>
      </form>
    </Dialog>
  );
}
