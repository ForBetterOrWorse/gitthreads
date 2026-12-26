import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ThreadSearch } from '../../ipc/bindings/ThreadSearch';
import { useInboxStore } from '../../store/inbox-store';
import { useViewStore } from '../../store/view-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { makeThread } from '../conversation/conversation-fixtures';
import { CommandPalette } from './command-palette';

const alpha = makeThread({ id: 'a', rowKey: 'a', title: 'Alpha', isDone: true });
const beta = makeThread({ id: 'b', rowKey: 'b', title: 'Beta', isDone: true });

function found(threads: ThreadSearch['threads'], github: Partial<ThreadSearch['github']> = {}): ThreadSearch {
  return { threads, github: { url: 'https://github.com/search?q=x', item: null, ...github }, suggestions: [] };
}

describe('CommandPalette', () => {
  const openLink = vi.fn();
  /** The searches asked for and not yet answered, by query. */
  let waiting: Map<string, (result: ThreadSearch) => void>;

  async function answer(query: string, result: ThreadSearch) {
    await act(async () => waiting.get(query)!(result));
  }

  function openPalette() {
    const user = userEvent.setup();
    render(<CommandPalette />);
    act(() => useViewStore.getState().openPalette());
    return { user, field: screen.getByRole('combobox') };
  }

  const opened = () => useViewStore.getState().openId;

  beforeEach(() => {
    waiting = new Map();
    openLink.mockClear();
    useInboxStore.setState(useInboxStore.getInitialState(), true);
    useViewStore.setState(useViewStore.getInitialState(), true);
    installTauriMocks({
      search_threads: ({ query }) => new Promise((resolve) => waiting.set(query, resolve)),
      open_link: openLink,
    });
  });

  it.each([
    { query: 'nothing', item: null, row: "Search 'nothing' on GitHub" },
    { query: 'acme/frontend#9', item: 'acme/frontend#9', row: 'Open acme/frontend#9 on GitHub' },
  ])('should open GitHub on Enter when nothing matches $query', async ({ query, item, row }) => {
    const { user, field } = openPalette();
    await user.click(field);
    await user.paste(query);
    await answer(query, found([], { url: 'https://github.com/target', item }));
    expect(screen.getByRole('option', { name: row })).toHaveAttribute('aria-selected', 'true');

    await user.keyboard('{Enter}');

    expect(openLink).toHaveBeenCalledExactlyOnceWith({ url: 'https://github.com/target' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('should drop the answer to an older query that arrives late', async () => {
    const { user, field } = openPalette();
    await user.type(field, 'ab');
    await answer('ab', found([beta]));

    await answer('a', found([alpha]));

    expect(screen.getByRole('option', { name: /Beta/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Alpha/ })).not.toBeInTheDocument();
  });

  it('should hold Enter for the answer to the typed text, never acting on the old rows', async () => {
    const { user, field } = openPalette();
    await user.type(field, 'a');
    await answer('a', found([alpha]));
    await user.type(field, 'b{Enter}');
    expect(opened()).toBeNull();

    await answer('ab', found([beta]));

    expect(opened()).toBe('b');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('should cancel a waiting Enter when the user types again', async () => {
    const { user, field } = openPalette();
    await user.type(field, 'a{Enter}b');

    await answer('a', found([alpha]));
    await answer('ab', found([beta]));

    expect(opened()).toBeNull();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('should open nothing when the palette closes while Enter waits', async () => {
    const { user, field } = openPalette();
    await user.type(field, 'a{Enter}{Escape}');

    await answer('a', found([alpha]));

    expect(opened()).toBeNull();
  });

  it('should move the highlight with the arrow keys, wrapping, and open that row', async () => {
    const { user, field } = openPalette();
    await user.type(field, 'a');
    await answer('a', found([alpha, beta]));
    /** The highlighted row, which the field must name as its active one. */
    function active() {
      const row = screen.getByRole('option', { selected: true });
      expect(field).toHaveAttribute('aria-activedescendant', row.id);
      return row;
    }

    expect(active()).toHaveAccessibleName(/Alpha/);
    await user.keyboard('{ArrowUp}');
    expect(active()).toHaveAccessibleName("Search 'a' on GitHub");
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(active()).toHaveAccessibleName(/Beta/);
    await user.keyboard('{Enter}');

    expect(opened()).toBe('b');
  });
});
