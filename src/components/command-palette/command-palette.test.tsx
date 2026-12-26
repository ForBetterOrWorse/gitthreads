import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SearchLevel } from '../../ipc/bindings/SearchLevel';
import type { ThreadSearch } from '../../ipc/bindings/ThreadSearch';
import { useInboxStore } from '../../store/inbox-store';
import { useViewStore } from '../../store/view-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { makeThread } from '../conversation/conversation-fixtures';
import { LiveRegion } from '../live-region/live-region';
import { CommandPalette } from './command-palette';

const alpha = makeThread({ id: 'a', rowKey: 'a', title: 'Alpha', isDone: true });
const beta = makeThread({ id: 'b', rowKey: 'b', title: 'Beta', isDone: true });

function found(threads: ThreadSearch['threads'], github: Partial<ThreadSearch['github']> = {}, suggestions: SearchLevel[] = []): ThreadSearch {
  return { threads, github: { url: 'https://github.com/search?q=x', item: null, ...github }, suggestions };
}

const acme: SearchLevel = { owner: 'acme', repo: null };
const frontend: SearchLevel = { owner: 'acme', repo: 'frontend' };

/** A search as asked: the query, then the level it stays inside. */
function asked(query: string, level: SearchLevel | null = null): string {
  return `${level === null ? '' : `${level.owner}/${level.repo ?? ''}`}:${query}`;
}

describe('CommandPalette', () => {
  const openLink = vi.fn();
  /** The searches asked for and not yet answered. */
  let waiting: Map<string, (result: ThreadSearch) => void>;

  async function answer(query: string, result: ThreadSearch, level: SearchLevel | null = null) {
    await act(async () => waiting.get(asked(query, level))!(result));
  }

  function openPalette() {
    const user = userEvent.setup();
    render(<CommandPalette />);
    act(() => useViewStore.getState().openPalette());
    return { user, field: screen.getByRole('combobox') };
  }

  const opened = () => useViewStore.getState().openId;

  /** Opens the palette with the inbox showing acme/frontend, and answers its first search. */
  async function openInRepository(threads = [alpha]) {
    useViewStore.setState({ nav: { kind: 'repo', repo: 'acme/frontend' } });
    const palette = openPalette();
    await answer('', found(threads), frontend);
    return palette;
  }

  beforeEach(() => {
    waiting = new Map();
    openLink.mockClear();
    useInboxStore.setState(useInboxStore.getInitialState(), true);
    useViewStore.setState(useViewStore.getInitialState(), true);
    installTauriMocks({
      search_threads: ({ query, level }) => new Promise((resolve) => waiting.set(asked(query, level), resolve)),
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

  it('should name a Done result as Done, and not one in Inbox', async () => {
    const { user, field } = openPalette();
    await user.type(field, 'a');
    await answer('a', found([alpha, makeThread({ id: 'c', rowKey: 'c', title: 'Gamma' })]));

    expect(screen.getByRole('option', { name: /Alpha/ })).toHaveAccessibleName(/, Done$/);
    expect(screen.getByRole('option', { name: /Gamma/ })).not.toHaveAccessibleName(/Done/);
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

  it.each([
    { how: 'Tab', keys: '{Tab}' },
    { how: 'Enter', keys: '{ArrowUp}{Enter}' },
  ])('should add the suggested level on $how and search inside it', async ({ keys }) => {
    const { user, field } = openPalette();
    await user.type(field, 'ac');
    await answer('ac', found([alpha], {}, [acme]));

    await user.keyboard(keys);

    expect(field).toHaveValue('');
    expect(field).toHaveFocus();
    expect(field).toHaveAccessibleName('Search in acme');
    // Primer would describe the field with the level again. jsdom skips hidden text in a description, so the attribute is checked.
    expect(field).not.toHaveAttribute('aria-describedby');
    await answer('', found([], {}, [frontend]), acme);
    expect(screen.getByRole('option', { name: 'acme/frontend, repository' })).toBeInTheDocument();
  });

  it('should announce the new level together with its results', async () => {
    render(<LiveRegion />);
    const { user, field } = openPalette();
    await user.type(field, 'ac');
    await answer('ac', found([], {}, [acme]));

    await user.keyboard('{Tab}');
    await answer('', found([], {}, [frontend]), acme);

    expect(await screen.findByText('Searching in acme. 1 result')).toBeInTheDocument();
  });

  it('should move focus to Clear on Tab with nothing to accept', async () => {
    const { user, field } = openPalette();
    await user.type(field, 'a');
    await answer('a', found([alpha]));

    await user.tab();

    expect(screen.getByRole('button', { name: /Clear/ })).toHaveFocus();
  });

  it('should not complete with the cursor away from the end', async () => {
    const { user, field } = openPalette();
    await user.type(field, 'ac');
    await answer('ac', found([alpha], {}, [acme]));

    await user.keyboard('{ArrowLeft}{Tab}');

    expect(field).not.toHaveFocus();
    expect(field).toHaveValue('ac');
  });

  it('should open the first thread on Enter with suggestions above it', async () => {
    const { user, field } = openPalette();
    await user.type(field, 'a');
    await answer('a', found([alpha, beta], {}, [acme]));

    await user.keyboard('{Enter}');

    expect(opened()).toBe('a');
  });

  it('should remove one level on Backspace at the start, keeping the text', async () => {
    const { user, field } = await openInRepository();
    await user.type(field, 'x');
    await answer('x', found([alpha]), frontend);

    await user.keyboard('{Backspace}');
    expect(field).toHaveValue('');
    expect(field).toHaveAccessibleName('Search in acme/frontend');

    await user.type(field, 'x{Home}{Backspace}');

    expect(field).toHaveValue('x');
    expect(field).toHaveAccessibleName('Search in acme');
    await answer('x', found([beta]), acme);
    expect(screen.getByRole('option', { name: /Beta/ })).toBeInTheDocument();
  });

  it('should remove every level and the text on the clear chord', async () => {
    const { user, field } = await openInRepository();
    await user.type(field, 'x');

    await user.keyboard('{Control>}{Backspace}{/Control}');

    expect(field).toHaveValue('');
    expect(field).toHaveAccessibleName('Search or jump to...');
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
    expect(field).toHaveAttribute('aria-expanded', 'false');
  });

  it('should search the selected repository as it opens, in strict mode too', async () => {
    useViewStore.setState({ nav: { kind: 'repo', repo: 'acme/frontend' } });
    render(<CommandPalette />, { reactStrictMode: true });
    act(() => useViewStore.getState().openPalette());

    await answer('', found([alpha]), frontend);

    expect(screen.getByRole('option', { name: /Alpha/ })).toBeInTheDocument();
  });

  it('should start with no level from News while the inbox has a repository selected', () => {
    useViewStore.setState({ screen: 'news', nav: { kind: 'repo', repo: 'acme/frontend' } });

    const { field } = openPalette();

    expect(field).toHaveAccessibleName('Search or jump to...');
    expect(waiting.size).toBe(0);
  });

  it('should open a pasted link to another repository from inside a level', async () => {
    const { user, field } = await openInRepository();
    const link = 'https://github.com/beta/api/pull/9';
    await user.click(field);
    await user.paste(link);
    await answer(link, found([], { url: link, item: 'beta/api#9' }), frontend);
    expect(screen.queryByRole('option', { name: 'Search all repositories' })).not.toBeInTheDocument();

    await user.keyboard('{Enter}');

    expect(openLink).toHaveBeenCalledExactlyOnceWith({ url: link });
  });

  it('should search everywhere with the same text from Search all repositories', async () => {
    const { user, field } = await openInRepository();
    await user.type(field, 'bet');
    await answer('bet', found([]), frontend);

    await user.click(screen.getByRole('option', { name: 'Search all repositories' }));

    expect(field).toHaveValue('bet');
    await answer('bet', found([beta]));
    expect(screen.getByRole('option', { name: /Beta/ })).toBeInTheDocument();
  });

  it('should drop the answer for an older level that arrives late', async () => {
    const { user, field } = await openInRepository([]);
    await user.type(field, 'a{Home}{Backspace}');
    await answer('a', found([beta]), acme);

    await answer('a', found([alpha]), frontend);

    expect(screen.getByRole('option', { name: /Beta/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Alpha/ })).not.toBeInTheDocument();
  });

  it('should list an owner with no text as its repositories, without saying there are no results', async () => {
    const { user } = await openInRepository();

    await user.keyboard('{Backspace}');
    await answer('', found([], {}, [frontend]), acme);

    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(screen.queryByText('No results matched your search')).not.toBeInTheDocument();
  });

  it('should say nothing about results in an owner with no text and no repositories to offer', async () => {
    render(<LiveRegion />);
    const { user, field } = await openInRepository([]);

    await user.keyboard('{Backspace}');
    await answer('', found([]), acme);

    expect(await screen.findByText('Searching in acme.')).toBeInTheDocument();
    expect(screen.queryByText('No results matched your search')).not.toBeInTheDocument();
    expect(field).toHaveAttribute('aria-expanded', 'false');
  });

  it('should say an empty repository has no results, with no list to point at', async () => {
    const { user, field } = await openInRepository([]);

    await user.keyboard('{ArrowDown}{Enter}');

    expect(screen.getByText('No results matched your search')).toBeInTheDocument();
    expect(field).toHaveAttribute('aria-expanded', 'false');
    expect(field).not.toHaveAttribute('aria-activedescendant');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('should close on a click outside', () => {
    openPalette();

    // eslint-disable-next-line testing-library/no-node-access -- the backdrop has no role to find it by.
    const backdrop = screen.getByRole('dialog').parentElement!;
    fireEvent.mouseDown(backdrop);
    fireEvent.click(backdrop);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
