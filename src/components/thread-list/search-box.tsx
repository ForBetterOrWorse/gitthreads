import { SearchIcon } from '@primer/octicons-react';
import { SegmentedControl, Stack, TextInput } from '@primer/react';
import { KeybindingHint } from '@primer/react/experimental';
import { useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { usePreferencesStore } from '../../store/preferences-store';
import styles from './search-box.module.css';

/** Finds the search field of whichever list is shown, so the `/` key works on every list screen. */
export const SEARCH_FIELD_SELECTOR = '[data-search-field]';

type SearchBoxProps = {
  value: string;
  onChange: (value: string) => void;
  /** The field's placeholder and accessible name. */
  placeholder: string;
  /** Set when the list can search beyond its own group. Without it, no scope control shows. */
  scope?: { value: 'view' | 'all'; onChange: (scope: 'view' | 'all') => void };
  /** Called when Escape is pressed in the field. The query stays as typed. */
  onExit: () => void;
  /** Controls in the field's row, after it. Focusing them does not show the search scope. */
  trailing: ReactNode;
};

/** The row of controls that decide what the list shows: the field, the controls after it, and the search scope below while searching. */
export function SearchBox({ value, onChange, placeholder, scope, onExit, trailing }: SearchBoxProps) {
  const singleKeyShortcuts = usePreferencesStore((state) => state.singleKeyShortcuts);
  const fieldRef = useRef<HTMLDivElement>(null);
  const scopeRef = useRef<HTMLDivElement>(null);
  const [focusWithin, setFocusWithin] = useState(false);
  const scopeVisible = focusWithin || value !== '';

  function inSearch(node: EventTarget | null): boolean {
    return node instanceof Node && (fieldRef.current?.contains(node) === true || scopeRef.current?.contains(node) === true);
  }

  function handleFocus(event: FocusEvent<HTMLDivElement>) {
    if (inSearch(event.target)) {
      setFocusWithin(true);
    }
  }

  function handleBlur(event: FocusEvent<HTMLDivElement>) {
    if (inSearch(event.target) && !inSearch(event.relatedTarget)) {
      setFocusWithin(false);
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Escape') {
      return;
    }
    event.preventDefault();
    onExit();
  }

  // WebKit does not focus a clicked button, so without this the field would blur and hide the control mid-click.
  function keepInputFocus(event: MouseEvent<HTMLDivElement>) {
    event.preventDefault();
  }

  return (
    <Stack gap="none" paddingBlock="condensed" paddingInline="cozy" className={styles.search} onFocus={handleFocus} onBlur={handleBlur}>
      <Stack direction="horizontal" align="center" gap="condensed">
        <div ref={fieldRef} className={styles.field}>
          <TextInput
            block
            aria-label={placeholder}
            data-search-field
            placeholder={placeholder}
            autoComplete="off"
            leadingVisual={SearchIcon}
            trailingVisual={singleKeyShortcuts ? <KeybindingHint keys="/" /> : undefined}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={handleKeyDown}
          />
        </div>
        {trailing}
      </Stack>
      {scope ? (
        <div ref={scopeRef} className={styles.scope} data-visible={scopeVisible} inert={!scopeVisible} role="presentation" onMouseDown={keepInputFocus}>
          <div className={styles.scopeContent}>
            <div className={styles.scopeInner}>
              <SegmentedControl aria-label="Search scope" size="small" fullWidth onChange={(index) => scope.onChange(index === 1 ? 'all' : 'view')}>
                <SegmentedControl.Button selected={scope.value === 'view'}>This group</SegmentedControl.Button>
                <SegmentedControl.Button selected={scope.value === 'all'}>All repositories</SegmentedControl.Button>
              </SegmentedControl>
            </div>
          </div>
        </div>
      ) : null}
    </Stack>
  );
}
