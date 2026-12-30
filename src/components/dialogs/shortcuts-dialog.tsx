import { Banner, Dialog, Stack } from '@primer/react';
import { KeybindingHint } from '@primer/react/experimental';
import { useId, useRef, type ReactNode, type RefObject } from 'react';
import { backShortcut } from '../../hooks/use-back-shortcut';
import { usePreferencesStore } from '../../store/preferences-store';
import { Title } from '../title';
import styles from './shortcuts-dialog.module.css';

type Shortcut = { keys: string[]; action: ReactNode };

/** Shows "a / b" on screen. Screen readers get "a or b", because they read the slash aloud. */
function either(first: string, second: string): ReactNode {
  return (
    <>
      {first} <span aria-hidden="true">/</span>
      <span className={styles.visuallyHidden}>or</span> {second}
    </>
  );
}

// A function, because the Back keys depend on the platform.
function navigationShortcuts(): Shortcut[] {
  return [
    { keys: ['Mod+1'], action: 'Go to first pane' },
    { keys: ['Mod+2'], action: 'Go to second pane' },
    { keys: ['Mod+3'], action: 'Go to third pane' },
    { keys: ['Mod+Shift+S'], action: 'Collapse or expand the sidebar' },
    { keys: ['g n'], action: 'Go to Inbox' },
    { keys: ['g b'], action: 'Go to GitHub news' },
    { keys: ['Mod+,'], action: 'Go to Settings' },
    { keys: [backShortcut()], action: 'Go back from Settings, GitHub status, or sign-in' },
    { keys: ['Escape'], action: "Close the thread or post you're reading" },
    { keys: ['/'], action: 'Go to search' },
    { keys: ['Mod+K'], action: 'Open the command palette' },
    { keys: ['Shift+S'], action: 'Open the filter menu' },
    { keys: ['n'], action: 'Load new notifications or posts' },
    { keys: ['?'], action: 'Show keyboard shortcuts' },
  ];
}

const THREAD_ACTIONS: Shortcut[] = [
  { keys: ['e'], action: 'Mark as done' },
  { keys: ['r'], action: 'Mark as read' },
  { keys: ['Shift+R'], action: 'Mark as unread' },
  { keys: ['d'], action: either('Show', "hide the open thread's details") },
  { keys: ['o'], action: 'Open on GitHub' },
  { keys: ['h'], action: 'Set or change reminder' },
  { keys: ['b'], action: 'Bookmark' },
  { keys: ['Shift+B'], action: 'Remove bookmark' },
  { keys: ['m'], action: 'Unsubscribe' },
  { keys: ['Shift+M'], action: 'Subscribe' },
  { keys: ['Mod+Shift+C'], action: 'Copy link' },
  { keys: ['x'], action: either('Select', 'deselect the focused thread') },
];

type ShortcutsDialogProps = {
  onClose: () => void;
  /** Called from the banner shown while keyboard shortcuts are off. The caller closes this dialog and opens Settings. */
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
        {shortcuts.map(({ keys, action }) => (
          <tr key={keys.join('/')}>
            <td className={styles.keys}>
              {keys.map((key, index) => (
                <span key={key} className={styles.key}>
                  {index > 0 ? <span aria-hidden="true">/</span> : null}
                  <KeybindingHint keys={key} className={styles.hint} />
                </span>
              ))}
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
  // Focus starts on the content, not on a button, so the arrow keys scroll it right away.
  const contentRef = useRef<HTMLDivElement>(null);

  return (
    <Dialog title="Keyboard shortcuts" width="large" returnFocusRef={returnFocusRef} initialFocusRef={contentRef} onClose={onClose} footerButtons={[{ buttonType: 'primary', content: 'Done', onClick: onClose }]}>
      <Dialog.Body ref={contentRef} role="region" aria-label="Shortcut list" tabIndex={0} className={styles.content}>
        {singleKeyShortcuts ? null : <Banner variant="info" title="Keyboard shortcuts are off." primaryAction={<Banner.PrimaryAction onClick={onOpenSettings}>Go to Settings</Banner.PrimaryAction>} className={styles.banner} />}
        <Stack gap="spacious">
          <ShortcutSection label="Navigation" shortcuts={navigationShortcuts()} />
          <ShortcutSection label="Thread actions" shortcuts={THREAD_ACTIONS} />
        </Stack>
      </Dialog.Body>
    </Dialog>
  );
}
