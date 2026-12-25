import { FormControl } from '@primer/react';
import { CalendarDate, toCalendar, type CalendarDateTime } from '@internationalized/date';
import { useContext, useEffect, useEffectEvent, useId, useImperativeHandle, useRef, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { DateField, DateFieldStateContext, DateInput, DateSegment, Label, type DateFieldState, type DateSegmentProps } from 'react-aria-components/DateField';
import styles from './date-time-field.module.css';

export type DateTimeFieldHandle = {
  /** Moves focus to the first part. */
  focus: () => void;
  hasBlankPart: () => boolean;
};

type DateTimeFieldProps = {
  ref: Ref<DateTimeFieldHandle>;
  label: string;
  caption: string;
  /** Shown in place of the caption, and marks the field invalid. */
  error: string | null;
  /** The last complete time. It stays the same while a part is blank, so check `hasBlankPart` before using it. A day the month doesn't have is corrected when focus leaves the field. */
  value: CalendarDateTime | null;
  onChange: (value: CalendarDateTime | null) => void;
  /** Runs on any change to a part, including one that leaves the field incomplete. */
  onEdit: () => void;
};

/** A required date and time, typed part by part. */
export function DateTimeField({ ref, label, caption, error, value, onChange, onEdit }: DateTimeFieldProps) {
  const messageId = useId();
  const partsRef = useRef<HTMLDivElement>(null);

  function parts() {
    return [...(partsRef.current?.querySelectorAll<HTMLElement>('[role="spinbutton"]') ?? [])];
  }

  function focusNextPart() {
    const all = parts();
    all[all.findIndex((part) => part === document.activeElement) + 1]?.focus();
  }

  return (
    <DateField
      granularity="minute"
      value={value}
      onChange={onChange}
      isRequired
      isInvalid={error !== null}
      validationBehavior="aria"
      aria-describedby={messageId}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          // Confirms the part. Saving here could take a half-typed date, such as a 1 meant to be 12.
          event.preventDefault();
          focusNextPart();
        } else {
          // React Aria stops every key it hands to this callback, and the dialog closes on an Escape that reaches the document.
          event.continuePropagation();
        }
      }}
    >
      <FormControl required>
        {/* Primer's label gives the look and the required mark. React Aria's names the parts, and a click on it focuses the first one. */}
        <FormControl.Label as="span">
          <Label>{label}</Label>
        </FormControl.Label>
        <MonthTyping focusNextPart={focusNextPart}>
          <DateInput ref={partsRef} className={styles.input}>
            {(segment) => <DatePart segment={segment} />}
          </DateInput>
        </MonthTyping>
        {error === null ? (
          <FormControl.Caption id={messageId}>{caption}</FormControl.Caption>
        ) : (
          <FormControl.Validation id={messageId} variant="error">
            {error}
          </FormControl.Validation>
        )}
      </FormControl>
      <PartsHandle ref={ref} focusFirst={() => parts()[0]?.focus()} onEdit={onEdit} />
    </DateField>
  );
}

/** One part, or the text between two. React Aria can only show the month as a number, which leaves a date such as 05/06 unclear, so this shows its short name and the separators that go with it. */
function DatePart({ segment }: Pick<DateSegmentProps, 'segment'>) {
  const { segments, dateFormatter, dateValue } = useContext(DateFieldStateContext) as DateFieldState;

  function text() {
    const { locale, calendar, numberingSystem, timeZone } = dateFormatter.resolvedOptions();
    const withMonthName = new Intl.DateTimeFormat(locale, { calendar, numberingSystem, timeZone, year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric' }).formatToParts(dateValue);
    if (segment.type === 'month' && !segment.isPlaceholder) {
      return withMonthName.find((part) => part.type === 'month')?.value;
    }
    const before = segments[segments.indexOf(segment) - 1]?.type;
    if (segment.type === 'literal' && (before === 'year' || before === 'month' || before === 'day')) {
      return withMonthName[withMonthName.findIndex((part) => part.type === before) + 1].value;
    }
    return segment.text;
  }

  return (
    <DateSegment segment={segment} className={styles.part}>
      {text()}
    </DateSegment>
  );
}

/** What the user can type for each month, in order: its short name, long name, and number, with or without a leading zero. */
function monthSpellings({ calendar, dateFormatter }: DateFieldState): string[][] {
  const { locale, calendar: calendarId, timeZone } = dateFormatter.resolvedOptions();
  const formatters = (['short', 'long'] as const).map((month) => new Intl.DateTimeFormat(locale, { calendar: calendarId, timeZone, month, day: 'numeric' }));
  const firstDay = toCalendar(new CalendarDate(2026, 6, 15), calendar).set({ day: 1 });
  return Array.from({ length: calendar.getMonthsInYear(firstDay) }, (_, index) => {
    const month = index + 1;
    const date = firstDay.set({ month }).toDate(timeZone);
    const names = formatters.map((formatter) => formatter.formatToParts(date).find((part) => part.type === 'month')?.value ?? '');
    return [...names.map((name) => name.toLocaleLowerCase(locale)), String(month), String(month).padStart(2, '0')];
  });
}

type MonthTypingProps = {
  focusNextPart: () => void;
  children: ReactNode;
};

/** Lets the user type the month as a name or a number. React Aria reads only numbers there, and its Backspace turns 12 into 1, which would show Dec as Jan. So this takes those keys before React Aria sees them. */
function MonthTyping({ focusNextPart, children }: MonthTypingProps) {
  const state = useContext(DateFieldStateContext) as DateFieldState;
  const typedRef = useRef('');

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const month = state.segments.find((segment) => segment.type === 'month');
    if ((event.target as HTMLElement).dataset.type !== 'month' || event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    if (event.key.length > 1) {
      typedRef.current = '';
      // On a blank month, React Aria moves focus to the part before it.
      if ((event.key === 'Backspace' || event.key === 'Delete') && !month?.isPlaceholder) {
        event.preventDefault();
        event.stopPropagation();
        state.clearSegment('month');
      }
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    const spellings = monthSpellings(state);
    const key = event.key.toLocaleLowerCase();
    // A key that doesn't continue what was typed starts over, so J then D gives December.
    for (const typed of [typedRef.current + key, key]) {
      const matches = spellings.flatMap((options, index) => (options.some((option) => option.startsWith(typed)) ? [index + 1] : []));
      if (matches.length > 0) {
        typedRef.current = typed;
        state.setSegment('month', matches[0]);
        if (matches.length === 1) {
          focusNextPart();
        }
        return;
      }
    }
  }

  return (
    <div onKeyDownCapture={handleKeyDown} onFocus={() => (typedRef.current = '')}>
      {children}
    </div>
  );
}

type PartsHandleProps = {
  ref: Ref<DateTimeFieldHandle>;
  focusFirst: () => void;
  onEdit: () => void;
};

/** Renders nothing. It sits inside `DateField` because only its children can read which parts are blank. */
function PartsHandle({ ref, focusFirst, onEdit }: PartsHandleProps) {
  const state = useContext(DateFieldStateContext) as DateFieldState;
  const parts = state.segments.map((segment) => (segment.isPlaceholder ? '' : segment.text)).join('|');
  const onPartsChange = useEffectEvent(onEdit);

  useEffect(() => {
    onPartsChange();
  }, [parts]);

  useImperativeHandle(ref, () => ({
    focus: focusFirst,
    hasBlankPart: () => state.segments.some((segment) => segment.isPlaceholder),
  }));

  return null;
}
