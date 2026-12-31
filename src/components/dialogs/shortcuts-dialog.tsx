import { Banner, Dialog, Stack } from '@primer/react';
import { KeybindingHint } from '@primer/react/experimental';
import { platform } from '@tauri-apps/plugin-os';
import { useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { backShortcut } from '../../hooks/use-back-shortcut';
import { SHORTCUT_ACTIONS, type ShortcutAction } from '../../keyboard/shortcut-actions';
import { matchesShortcut } from '../../keyboard/shortcut-filter';
import { keyForAction, type ShortcutKeys } from '../../keyboard/shortcut-keys';
import { usePreferencesStore } from '../../store/preferences-store';
import { NoShortcutsFound, ShortcutSearch } from '../shortcut-search';
import { useAnnounceResults } from '../thread-list/use-announce-results';
import { Title } from '../title';
import styles from './shortcuts-dialog.module.css';

/** `label` is the text the search matches, and `action` is what the row shows. */
type Shortcut = { id: string; key: string | null; label: string; action: ReactNode };

/** Shows "a / b" on screen. Screen readers get "a or b", because they read the slash aloud. */
function either(first: string, second: string): ReactNode {
  return (
    <>
      {first} <span aria-hidden="true">/</span>
      <span className={styles.visuallyHidden}>or</span> {second}
    </>
  );
}

/** The labels that show a slash on screen. */
const SLASHED_LABELS: Partial<Record<ShortcutAction, ReactNode>> = {
  toggleDetails: either('Show', "hide the open thread's details"),
  select: either('Select', 'deselect the focused thread'),
};

function actionShortcuts(group: (typeof SHORTCUT_ACTIONS)[ShortcutAction]['group'], saved: ShortcutKeys): Shortcut[] {
  return (Object.keys(SHORTCUT_ACTIONS) as ShortcutAction[])
    .filter((action) => SHORTCUT_ACTIONS[action].group === group)
    .map((action) => {
      const { label } = SHORTCUT_ACTIONS[action];
      return { id: action, key: keyForAction(action, saved), label, action: SLASHED_LABELS[action] ?? label };
    });
}

/** The navigation actions, with the fixed keys listed after Go to Settings. */
function navigationShortcuts(saved: ShortcutKeys): Shortcut[] {
  const shortcuts = actionShortcuts('navigation', saved);
  const fixedAt = shortcuts.findIndex(({ id }) => id === 'openSettings') + 1;
  // Read on each render, because the Back keys depend on the platform.
  const fixed = [
    { id: 'back', key: backShortcut(), label: 'Go back from Settings, GitHub status, or sign-in' },
    { id: 'escape', key: 'Escape', label: "Close the thread or post you're reading" },
  ].map((shortcut) => ({ ...shortcut, action: shortcut.label }));
  return [...shortcuts.slice(0, fixedAt), ...fixed, ...shortcuts.slice(fixedAt)];
}

type ShortcutsDialogProps = {
  onClose: () => void;
  /** Called from the banner shown while keyboard shortcuts are off. The caller closes this dialog and opens the Keyboard shortcuts page of Settings. */
  onOpenSettings: () => void;
  /** Receives focus when the dialog closes. */
  returnFocusRef: RefObject<HTMLElement | null>;
};

function ShortcutSection({ label, shortcuts }: { label: string; shortcuts: Shortcut[] }) {
  const headingId = useId();
  return (
    <Stack gap="condensed">
      <Title level="box" as="h3" id={headingId}>
        {label}
      </Title>
      <ShortcutTable labelledBy={headingId} shortcuts={shortcuts} />
    </Stack>
  );
}

function ShortcutTable({ labelledBy, shortcuts }: { labelledBy: string; shortcuts: Shortcut[] }) {
  return (
    <table className={styles.table} aria-labelledby={labelledBy}>
      <colgroup>
        <col className={styles.keysColumn} />
        <col />
      </colgroup>
      <thead className={styles.visuallyHidden}>
        <tr>
          <th scope="col">Shortcut</th>
          <th scope="col">Action</th>
        </tr>
      </thead>
      <tbody>
        {shortcuts.map(({ id, key, action }) => (
          <tr key={id}>
            <td className={styles.keys}>
              {key === null ? (
                'None'
              ) : (
                <span className={styles.key}>
                  <KeybindingHint keys={key} className={styles.hint} />
                </span>
              )}
            </td>
            <td>{action}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function ShortcutsDialog({ onClose, onOpenSettings, returnFocusRef }: ShortcutsDialogProps) {
  const singleKeyShortcuts = usePreferencesStore((state) => state.singleKeyShortcuts);
  const shortcutKeys = usePreferencesStore((state) => state.shortcutKeys);
  // Focus starts on the content, not on a button, so the arrow keys scroll it right away.
  const contentRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const isMac = platform() === 'macos';
  const sections = [
    { label: 'Navigation', shortcuts: navigationShortcuts(shortcutKeys) },
    { label: 'Thread actions', shortcuts: actionShortcuts('thread', shortcutKeys) },
    { label: 'Zoom', shortcuts: actionShortcuts('zoom', shortcutKeys) },
  ]
    .map(({ label, shortcuts }) => ({ label, shortcuts: shortcuts.filter((shortcut) => matchesShortcut(query, shortcut.label, shortcut.key, isMac)) }))
    .filter(({ shortcuts }) => shortcuts.length > 0);
  const count = sections.reduce((sum, { shortcuts }) => sum + shortcuts.length, 0);
  useAnnounceResults(count, 'shortcut', { nav: null, query, scope: 'view', filters: null });

  return (
    <Dialog title="Keyboard shortcuts" width="large" height="large" returnFocusRef={returnFocusRef} initialFocusRef={contentRef} onClose={onClose} footerButtons={[{ buttonType: 'primary', content: 'Done', onClick: onClose }]}>
      <Dialog.Body ref={contentRef} role="region" aria-label="Shortcut list" tabIndex={0} className={styles.content}>
        {singleKeyShortcuts ? null : <Banner variant="info" title="Keyboard shortcuts are off." primaryAction={<Banner.PrimaryAction onClick={onOpenSettings}>Go to Settings</Banner.PrimaryAction>} className={styles.banner} />}
        <div className={styles.search}>
          <ShortcutSearch value={query} onChange={setQuery} />
        </div>
        {sections.length === 0 ? (
          <NoShortcutsFound />
        ) : (
          <Stack gap="spacious">
            {sections.map(({ label, shortcuts }) => (
              <ShortcutSection key={label} label={label} shortcuts={shortcuts} />
            ))}
          </Stack>
        )}
      </Dialog.Body>
    </Dialog>
  );
}
