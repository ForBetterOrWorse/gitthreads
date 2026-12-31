import { SearchIcon } from '@primer/octicons-react';
import { Banner, Button, Dialog, Stack, Text, TextInput } from '@primer/react';
import { platform } from '@tauri-apps/plugin-os';
import { Fragment, useId, useRef, useState, type RefObject } from 'react';
import { SHORTCUT_ACTIONS, type ShortcutAction } from '../../keyboard/shortcut-actions';
import { matchesShortcut } from '../../keyboard/shortcut-filter';
import { keyForAction } from '../../keyboard/shortcut-keys';
import { usePreferencesStore } from '../../store/preferences-store';
import { announce } from '../live-region/announce';
import { useAnnounceResults } from '../thread-list/use-announce-results';
import { Title } from '../title';
import { SettingBox } from './setting-box';
import { SettingSection } from './setting-section';
import { SettingSwitchRow } from './setting-switch-row';
import type { EditorStart } from './shortcut-editor';
import { ShortcutRow } from './shortcut-row';
import styles from './shortcut-settings.module.css';

const GROUPS = [
  { group: 'thread', title: 'Thread actions' },
  { group: 'navigation', title: 'Navigation' },
  { group: 'zoom', title: 'Zoom' },
] as const;

const ACTIONS = Object.keys(SHORTCUT_ACTIONS) as ShortcutAction[];

const SEARCH_LABEL = 'Search shortcuts by action or key';

type ResetDialogProps = {
  /** The control to focus when the dialog closes. */
  returnFocusRef: RefObject<HTMLElement | null>;
  onReset: () => void;
  onClose: () => void;
};

function ResetDialog({ returnFocusRef, onReset, onClose }: ResetDialogProps) {
  return (
    <Dialog
      role="alertdialog"
      title="Reset all shortcuts?"
      returnFocusRef={returnFocusRef}
      onClose={onClose}
      footerButtons={[
        { buttonType: 'default', content: 'Cancel', autoFocus: true, onClick: onClose },
        { buttonType: 'danger', content: 'Reset all shortcuts', onClick: onReset },
      ]}
    >
      <Text size="medium">Every shortcut goes back to its default. You can&apos;t undo this.</Text>
    </Dialog>
  );
}

export function ShortcutSettings() {
  const singleKeyShortcuts = usePreferencesStore((state) => state.singleKeyShortcuts);
  const shortcutKeys = usePreferencesStore((state) => state.shortcutKeys);
  const [query, setQuery] = useState('');
  const [resetOpen, setResetOpen] = useState(false);
  // The row last changed, open or not. It stays listed until the search changes, though its new key may no longer match, so that focus has a place to return to.
  const [changed, setChanged] = useState<{ action: ShortcutAction; editing: EditorStart | null } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const headingId = useId();
  const isMac = platform() === 'macos';
  const groups = GROUPS.map(({ group, title }) => ({
    group,
    title,
    actions: ACTIONS.filter((action) => SHORTCUT_ACTIONS[action].group === group && (action === changed?.action || matchesShortcut(query, SHORTCUT_ACTIONS[action].label, keyForAction(action, shortcutKeys), isMac))),
  })).filter(({ actions }) => actions.length > 0);
  const count = groups.reduce((sum, { actions }) => sum + actions.length, 0);
  useAnnounceResults(count, 'shortcut', { nav: null, query, scope: 'view', filters: null });

  function handleReset() {
    // The reset button goes away with the last changed key, so it can't take focus back.
    returnFocusRef.current = searchRef.current;
    usePreferencesStore.getState().resetShortcutKeys();
    setResetOpen(false);
    announce('All shortcuts are reset.');
  }

  return (
    <Stack gap="spacious">
      <SettingBox>
        <SettingSwitchRow label="Keyboard shortcuts" strong checked={singleKeyShortcuts} onChange={(checked) => usePreferencesStore.getState().setSingleKeyShortcuts(checked)} />
      </SettingBox>
      <SettingSection>
        <Stack direction="horizontal" align="center" justify="space-between" gap="normal" className={styles.heading}>
          <Title level="section" as="h3">
            Keyboard mapping
          </Title>
          {Object.keys(shortcutKeys).length > 0 ? (
            <Button
              variant="danger"
              onClick={(event) => {
                returnFocusRef.current = event.currentTarget;
                setResetOpen(true);
              }}
            >
              Reset all to default
            </Button>
          ) : null}
        </Stack>
        <Stack gap="normal">
          {singleKeyShortcuts ? null : <Banner variant="info" title="Keyboard shortcuts are off." description="You can still change the mapping, but the shortcuts won't work until you turn them on." />}
          <TextInput
            ref={searchRef}
            block
            leadingVisual={SearchIcon}
            aria-label={SEARCH_LABEL}
            placeholder={SEARCH_LABEL}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setChanged(null);
            }}
          />
          <div className={styles.list}>
            {groups.length === 0 ? (
              <Stack align="center" padding="normal">
                <Text weight="semibold">Your search didn&apos;t match any shortcuts.</Text>
              </Stack>
            ) : (
              groups.map(({ group, title, actions }) => (
                <Fragment key={group}>
                  <Stack padding="normal" className={styles.group}>
                    <Title level="box" as="h4" id={`${headingId}${group}`}>
                      {title}
                    </Title>
                  </Stack>
                  <ul aria-labelledby={`${headingId}${group}`} className={styles.rows}>
                    {actions.map((action) => (
                      <ShortcutRow key={action} action={action} editing={changed?.action === action ? changed.editing : null} onEdit={(start) => setChanged({ action, editing: start })} onClose={() => setChanged({ action, editing: null })} />
                    ))}
                  </ul>
                </Fragment>
              ))
            )}
          </div>
        </Stack>
      </SettingSection>
      {resetOpen ? <ResetDialog returnFocusRef={returnFocusRef} onReset={handleReset} onClose={() => setResetOpen(false)} /> : null}
    </Stack>
  );
}
