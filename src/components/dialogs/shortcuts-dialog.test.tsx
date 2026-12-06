import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { usePreferencesStore } from '../../store/preferences-store';
import { ShortcutsDialog } from './shortcuts-dialog';

function Harness({ onOpenSettings = vi.fn() }: { onOpenSettings?: () => void }) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={triggerRef} type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      {open ? <ShortcutsDialog returnFocusRef={triggerRef} onOpenSettings={onOpenSettings} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

describe('ShortcutsDialog', () => {
  beforeEach(() => {
    usePreferencesStore.setState({ singleKeyShortcuts: false });
  });

  it('should list Navigation first and Thread actions second, and focus Done on open', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole('button', { name: 'Open' }));

    const dialog = screen.getByRole('dialog', { name: 'Keyboard shortcuts' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Done' })).toHaveFocus());
    expect(screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual(['Navigation', 'Thread actions']);
    const threadActions = within(screen.getByRole('table', { name: 'Thread actions' }));
    expect(dialog).toContainElement(threadActions.getByRole('cell', { name: 'Open on GitHub' }));
  });

  it('should list each thread action with its own key', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole('button', { name: 'Open' }));

    const rows = within(screen.getByRole('table', { name: 'Thread actions' }))
      .getAllByRole('row')
      .slice(1);
    // Each key cell holds the hidden spoken key, then the visible key. A chord puts a visible "+" between its keys.
    expect(rows.map((row) => row.textContent?.trim())).toEqual([
      'eEMark as done',
      'rRMark as read',
      'shiftShift +  rRMark as unread',
      'bBBookmark',
      'shiftShift +  bBRemove bookmark',
      'mMUnsubscribe',
      'shiftShift +  mMSubscribe',
      'oOOpen on GitHub',
      'xXSelect /or deselect the focused thread',
    ]);
  });

  it('should show a slash but read "or" to screen readers for the selection action', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole('button', { name: 'Open' }));

    const spoken = /^Select\s+or\s+deselect the focused thread$/;
    const cell = within(screen.getByRole('table', { name: 'Thread actions' })).getByRole('cell', { name: spoken });
    expect(cell).toHaveTextContent(/^Select\s*\//);
  });

  it('should show the banner with a way to open Settings while keyboard shortcuts are off', async () => {
    const user = userEvent.setup();
    const onOpenSettings = vi.fn();
    render(<Harness onOpenSettings={onOpenSettings} />);
    await user.click(screen.getByRole('button', { name: 'Open' }));

    expect(screen.getByText("You haven't enabled keyboard shortcuts.")).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'Go to Settings' })[0]);

    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('should hide the banner while keyboard shortcuts are on', async () => {
    const user = userEvent.setup();
    usePreferencesStore.setState({ singleKeyShortcuts: true });
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: 'Open' }));

    expect(screen.queryByText("You haven't enabled keyboard shortcuts.")).not.toBeInTheDocument();
    expect(screen.queryAllByRole('button', { name: 'Go to Settings' })).toHaveLength(0);
  });

  it('should close on Escape and return focus to the trigger', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: 'Open' }));

    await user.keyboard('{Escape}');

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus();
  });
});
