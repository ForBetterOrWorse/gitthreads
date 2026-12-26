import { render, screen, within } from '@testing-library/react';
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

  it('should open with focus on the list, so the arrow keys scroll it', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole('button', { name: 'Open' }));

    expect(screen.getByRole('region', { name: 'Shortcut list' })).toHaveFocus();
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

    expect(screen.getByText('Keyboard shortcuts are off.')).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'Go to Settings' })[0]);

    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('should hide the banner while keyboard shortcuts are on', async () => {
    const user = userEvent.setup();
    usePreferencesStore.setState({ singleKeyShortcuts: true });
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: 'Open' }));

    expect(screen.queryByText('Keyboard shortcuts are off.')).not.toBeInTheDocument();
    expect(screen.queryAllByRole('button', { name: 'Go to Settings' })).toHaveLength(0);
  });
});
