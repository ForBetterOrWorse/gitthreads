import { type ReactNode } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { usePreferencesStore } from '../../store/preferences-store';
import { useViewStore } from '../../store/view-store';
import { SearchBox as BaseSearchBox } from './search-box';

/** Wires the box to the view store the way the thread list does. */
function SearchBox({ onExit, trailing }: { onExit: () => void; trailing: ReactNode }) {
  const query = useViewStore((state) => state.query);
  const scope = useViewStore((state) => state.scope);
  return (
    <BaseSearchBox
      value={query}
      onChange={(value) => useViewStore.getState().setQuery(value)}
      placeholder="Search titles and numbers"
      scope={{ value: scope, onChange: (value) => useViewStore.getState().setScope(value) }}
      onExit={onExit}
      trailing={trailing}
    />
  );
}

function isHidden(): boolean {
  return screen.getByRole('button', { name: 'This group', hidden: true }).closest('[inert]') !== null;
}

describe('SearchBox', () => {
  beforeEach(() => {
    useViewStore.setState({ query: '', scope: 'view' });
  });

  it('should show the slash key hint only while single-key shortcuts are on', () => {
    usePreferencesStore.setState({ singleKeyShortcuts: false });
    const { unmount } = render(<SearchBox onExit={vi.fn()} trailing={null} />);
    expect(screen.queryByText('/')).not.toBeInTheDocument();
    unmount();

    usePreferencesStore.setState({ singleKeyShortcuts: true });
    render(<SearchBox onExit={vi.fn()} trailing={null} />);
    expect(screen.getByText('/')).toBeInTheDocument();
  });

  it('should show the scope control while the field has focus or text and hide it otherwise', async () => {
    const user = userEvent.setup();
    render(<SearchBox onExit={vi.fn()} trailing={null} />);
    const input = screen.getByRole('textbox', { name: 'Search titles and numbers' });
    expect(isHidden()).toBe(true);

    await user.click(input);
    expect(isHidden()).toBe(false);

    await user.keyboard('a');
    await user.tab();
    await user.tab({ shift: true });
    expect(isHidden()).toBe(false);

    await user.clear(input);
    await user.click(document.body);
    expect(isHidden()).toBe(true);
  });

  it('should keep the scope control visible while focus moves from the field into it', async () => {
    const user = userEvent.setup();
    render(<SearchBox onExit={vi.fn()} trailing={null} />);

    await user.click(screen.getByRole('textbox', { name: 'Search titles and numbers' }));
    await user.tab();

    expect(screen.getByRole('button', { name: 'This group' })).toHaveFocus();
    expect(isHidden()).toBe(false);
  });

  it('should show the scope control only for focus in the field, not in the controls after it', async () => {
    const user = userEvent.setup();
    render(<SearchBox onExit={vi.fn()} trailing={<button type="button">After</button>} />);

    await user.click(screen.getByRole('textbox', { name: 'Search titles and numbers' }));
    await user.click(screen.getByRole('button', { name: 'After' }));
    expect(isHidden()).toBe(true);
  });

  it('should keep the scope control reachable by Tab past the controls after the field while there is a query', async () => {
    const user = userEvent.setup();
    render(<SearchBox onExit={vi.fn()} trailing={<button type="button">After</button>} />);

    await user.type(screen.getByRole('textbox', { name: 'Search titles and numbers' }), 'fix');
    await user.tab();
    expect(screen.getByRole('button', { name: 'Clear search' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'After' })).toHaveFocus();
    await user.tab();

    expect(screen.getByRole('button', { name: 'This group' })).toHaveFocus();
  });

  it('should keep the scope control visible when text remains after focus leaves', async () => {
    const user = userEvent.setup();
    render(<SearchBox onExit={vi.fn()} trailing={null} />);

    await user.type(screen.getByRole('textbox', { name: 'Search titles and numbers' }), 'fix');
    await user.click(document.body);

    expect(isHidden()).toBe(false);
  });

  it('should bind the scope control to the view store', async () => {
    const user = userEvent.setup();
    render(<SearchBox onExit={vi.fn()} trailing={null} />);

    await user.click(screen.getByRole('textbox', { name: 'Search titles and numbers' }));
    await user.click(screen.getByRole('button', { name: 'All repositories' }));
    expect(useViewStore.getState().scope).toBe('all');

    await user.click(screen.getByRole('button', { name: 'This group' }));
    expect(useViewStore.getState().scope).toBe('view');
  });

  it('should keep the query and call onExit on Escape, whether or not the query is empty', async () => {
    const user = userEvent.setup();
    const onExit = vi.fn();
    render(<SearchBox onExit={onExit} trailing={null} />);
    const input = screen.getByRole('textbox', { name: 'Search titles and numbers' });

    await user.type(input, 'fix');
    await user.keyboard('{Escape}');

    expect(useViewStore.getState().query).toBe('fix');
    expect(onExit).toHaveBeenCalledOnce();

    await user.clear(input);
    await user.keyboard('{Escape}');

    expect(onExit).toHaveBeenCalledTimes(2);
  });

  it('should clear the query with the clear button and keep focus in the field', async () => {
    const user = userEvent.setup();
    render(<SearchBox onExit={vi.fn()} trailing={null} />);
    const input = screen.getByRole('textbox');
    await user.type(input, 'export');

    await user.click(screen.getByRole('button', { name: 'Clear search' }));

    expect(input).toHaveValue('');
    expect(input).toHaveFocus();
  });
});
