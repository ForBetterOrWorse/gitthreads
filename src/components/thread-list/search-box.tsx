import { SearchIcon } from '@primer/octicons-react';
import { SegmentedControl, Stack, TextInput } from '@primer/react';
import { KeybindingHint } from '@primer/react/experimental';
import { useState, type FocusEvent, type KeyboardEvent, type MouseEvent } from 'react';
import { usePreferencesStore } from '../../store/preferences-store';
import { useViewStore } from '../../store/view-store';
import styles from './search-box.module.css';

type SearchBoxProps = {
  /** Called when Escape is pressed in the field. The query stays as typed. */
  onExit: () => void;
};

export function SearchBox({ onExit }: SearchBoxProps) {
  const query = useViewStore((state) => state.query);
  const scope = useViewStore((state) => state.scope);
  const singleKeyShortcuts = usePreferencesStore((state) => state.singleKeyShortcuts);
  const [focusWithin, setFocusWithin] = useState(false);
  const scopeVisible = focusWithin || query !== '';

  function handleBlur(event: FocusEvent<HTMLDivElement>) {
    if (!event.currentTarget.contains(event.relatedTarget)) {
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
    <Stack gap="none" paddingBlock="condensed" paddingInline="cozy" className={styles.search} onFocus={() => setFocusWithin(true)} onBlur={handleBlur}>
      <TextInput
        block
        aria-label="Search titles and numbers"
        placeholder="Search titles and numbers"
        autoComplete="off"
        leadingVisual={SearchIcon}
        trailingVisual={singleKeyShortcuts ? <KeybindingHint keys="/" /> : undefined}
        value={query}
        onChange={(event) => useViewStore.getState().setQuery(event.target.value)}
        onKeyDown={handleKeyDown}
      />
      <div className={styles.scope} data-visible={scopeVisible} inert={!scopeVisible} role="presentation" onMouseDown={keepInputFocus}>
        <div className={styles.scopeContent}>
          <SegmentedControl aria-label="Search scope" size="small" fullWidth onChange={(index) => useViewStore.getState().setScope(index === 1 ? 'all' : 'view')}>
            <SegmentedControl.Button selected={scope === 'view'}>This group</SegmentedControl.Button>
            <SegmentedControl.Button selected={scope === 'all'}>All repositories</SegmentedControl.Button>
          </SegmentedControl>
        </div>
      </div>
    </Stack>
  );
}
