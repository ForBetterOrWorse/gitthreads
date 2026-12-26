import { InboxIcon } from '@primer/octicons-react';
import { TreeView } from '@primer/react';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConversationPane } from '../components/conversation/conversation-pane';
import { makeThread } from '../components/conversation/conversation-fixtures';
import { NavStripButton } from '../components/nav-strip/nav-strip-button';
import { NavToolbar } from '../components/nav-strip/nav-toolbar';
import { useInboxStore } from '../store/inbox-store';
import { useViewStore } from '../store/view-store';
import { installTauriMocks } from '../test/tauri-mocks';
import { usePreferencesStore } from '../store/preferences-store';
import { FilterMenu, inboxFilterGroups } from '../components/thread-list/filter-menu';
import { showFocusRingAfterKeys } from './focus-pane';
import { useKeyboardShortcuts } from './use-keyboard-shortcuts';

function Panes() {
  useKeyboardShortcuts({ onOpenSettings: () => undefined, onShowShortcuts: vi.fn() });
  return (
    <>
      <nav aria-label="Inbox navigation" data-pane="navigation">
        <TreeView aria-label="Tree">
          <TreeView.Item id="first">First</TreeView.Item>
          <TreeView.Item id="current" current>
            Current
          </TreeView.Item>
        </TreeView>
      </nav>
      <section id="thread-list" data-pane="list" tabIndex={-1} aria-label="Thread list">
        <div role="row" data-item-key="a" tabIndex={-1}>
          Alpha
        </div>
        <div role="row" data-item-key="b" tabIndex={0}>
          Beta
        </div>
      </section>
      <section id="conversation-pane" data-pane="content" tabIndex={-1} aria-label="Conversation" />
    </>
  );
}

function ShellWithConversation() {
  useKeyboardShortcuts({ onOpenSettings: () => undefined, onShowShortcuts: vi.fn() });
  return (
    <section id="conversation-pane" data-pane="content" tabIndex={-1} aria-label="Conversation">
      <ConversationPane />
    </section>
  );
}

function SplitNav({ currentInSecond }: { currentInSecond: boolean }) {
  useKeyboardShortcuts({ onOpenSettings: () => undefined, onShowShortcuts: vi.fn() });
  return (
    <nav aria-label="Inbox navigation" data-pane="navigation">
      <TreeView aria-label="First tree">
        <TreeView.Item id="a">A</TreeView.Item>
      </TreeView>
      <TreeView aria-label="Second tree">
        <TreeView.Item id="b">B</TreeView.Item>
        <TreeView.Item id="c" current={currentInSecond}>
          C
        </TreeView.Item>
      </TreeView>
    </nav>
  );
}

function CollapsedNav() {
  useKeyboardShortcuts({ onOpenSettings: () => undefined, onShowShortcuts: vi.fn() });
  return (
    <nav aria-label="Inbox navigation" data-pane="navigation">
      <NavToolbar label="Lists">
        <NavStripButton label="First" count={0} icon={InboxIcon} current={false} />
        <NavStripButton label="Current" count={0} icon={InboxIcon} current />
      </NavToolbar>
    </nav>
  );
}

describe('pane shortcuts', () => {
  beforeEach(() => {
    usePreferencesStore.setState({ singleKeyShortcuts: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    useInboxStore.setState(useInboxStore.getInitialState(), true);
    useViewStore.setState(useViewStore.getInitialState(), true);
  });

  it('should focus the current tree item with Ctrl+1 even after another item had focus', async () => {
    const user = userEvent.setup();
    render(<Panes />);
    act(() => screen.getByRole('treeitem', { name: 'Current' }).focus());
    await user.keyboard('{ArrowUp}');
    expect(screen.getByRole('treeitem', { name: 'First' })).toHaveAttribute('tabindex', '0');
    act(() => screen.getByRole('region', { name: 'Conversation' }).focus());

    await user.keyboard('{Control>}1{/Control}');

    expect(screen.getByRole('treeitem', { name: 'Current' })).toHaveFocus();
  });

  it('should focus the current item of a later tree with Ctrl+1', async () => {
    const user = userEvent.setup();
    render(<SplitNav currentInSecond />);

    await user.keyboard('{Control>}1{/Control}');

    expect(screen.getByRole('treeitem', { name: 'C' })).toHaveFocus();
  });

  it("should focus the collapsed sidebar's current button with Ctrl+1", async () => {
    const user = userEvent.setup();
    render(<CollapsedNav />);
    act(() => screen.getByRole('button', { name: 'First' }).focus());

    await user.keyboard('{Control>}1{/Control}');

    expect(screen.getByRole('button', { name: 'Current' })).toHaveFocus();
  });

  it('should focus the first tree entry with Ctrl+1 when no item is current', async () => {
    const user = userEvent.setup();
    render(<SplitNav currentInSecond={false} />);

    await user.keyboard('{Control>}1{/Control}');

    expect(screen.getByRole('treeitem', { name: 'A' })).toHaveFocus();
  });

  it('should focus the current row with Ctrl+2 and the list itself when it has none', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Panes />);

    await user.keyboard('{Control>}2{/Control}');
    expect(screen.getByRole('row', { name: 'Beta' })).toHaveFocus();
    unmount();

    render(<Panes />);
    screen.getAllByRole('row').forEach((row) => row.remove());
    await user.keyboard('{Control>}2{/Control}');
    expect(screen.getByRole('region', { name: 'Thread list' })).toHaveFocus();
  });

  it('should focus the conversation with Ctrl+3', async () => {
    const user = userEvent.setup();
    render(<Panes />);

    await user.keyboard('{Control>}3{/Control}');

    expect(screen.getByRole('region', { name: 'Conversation' })).toHaveFocus();
  });

  it('should focus the body, named by the thread title, with Ctrl+3 when a thread is open', async () => {
    const user = userEvent.setup();
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => new Promise(() => undefined) });
    const thread = makeThread();
    useInboxStore.setState({ threads: [thread], pending: new Map() });
    useViewStore.setState({ openId: thread.id });
    render(<ShellWithConversation />);

    await user.keyboard('{Control>}3{/Control}');

    expect(screen.getByRole('region', { name: `${thread.title} #${thread.number}` })).toHaveFocus();
  });

  it.each(['1', '2', '3'])('should ask for a visible focus ring when Ctrl+%s moves focus', async (key) => {
    const user = userEvent.setup();
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    render(<Panes />);

    await user.keyboard(`{Control>}${key}{/Control}`);

    expect(focus).toHaveBeenCalledWith(expect.objectContaining({ focusVisible: true }));
  });

  it('should do nothing when keyboard shortcuts are off', async () => {
    const user = userEvent.setup();
    usePreferencesStore.setState({ singleKeyShortcuts: false });
    render(<Panes />);

    await user.keyboard('{Control>}1{/Control}{Control>}2{/Control}{Control>}3{/Control}');

    expect(document.body).toHaveFocus();
  });
});

describe('showFocusRingAfterKeys', () => {
  const nativeFocus = HTMLElement.prototype.focus;

  afterEach(() => {
    HTMLElement.prototype.focus = nativeFocus;
  });

  // jsdom does not draw or match a focus ring, so this checks what the browser is asked for.
  it('should ask for the ring when Escape returns focus from a menu opened by mouse, but not for the click', async () => {
    const focus = vi.fn(nativeFocus);
    HTMLElement.prototype.focus = focus;
    showFocusRingAfterKeys();
    const user = userEvent.setup();
    render(<FilterMenu groups={inboxFilterGroups(null)} selection={{}} onSelectionChange={vi.fn()} />);
    const trigger = screen.getByRole('button', { name: 'Filter' });

    await user.click(trigger);
    await screen.findByRole('menu');

    expect(focus).toHaveBeenCalled();
    expect(focus).not.toHaveBeenCalledWith(expect.objectContaining({ focusVisible: true }));

    await user.keyboard('{Escape}');

    expect(trigger).toHaveFocus();
    expect(focus).toHaveBeenLastCalledWith(expect.objectContaining({ focusVisible: true }));
  });
});
