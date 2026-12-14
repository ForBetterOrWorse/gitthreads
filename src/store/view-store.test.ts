import { beforeEach, describe, expect, it } from 'vitest';
import { useViewStore } from './view-store';

describe('view store', () => {
  beforeEach(() => {
    useViewStore.setState(useViewStore.getInitialState(), true);
  });

  it('should reset scope and selection but keep the query when the nav changes', () => {
    useViewStore.setState({ scope: 'all', query: 'fix', selection: new Set(['t1']) });

    useViewStore.getState().setNav({ kind: 'bookmarked' });

    const state = useViewStore.getState();
    expect(state.nav).toEqual({ kind: 'bookmarked' });
    expect(state.scope).toBe('view');
    expect(state.selection.size).toBe(0);
    expect(state.query).toBe('fix');
  });

  it('should clear the type and status filters but keep the read state filter when the nav changes', () => {
    useViewStore.getState().setFilters({ types: ['pull-request'], statuses: ['merged'], authors: [], readStates: ['unread'] });

    useViewStore.getState().setNav({ kind: 'authored', subject: 'issue' });

    expect(useViewStore.getState().filters).toEqual({ types: [], statuses: [], authors: [], readStates: ['unread'] });
  });

  it('should show Settings on the section last shown when none is given', () => {
    useViewStore.getState().openSettings('alerts-people');
    useViewStore.getState().closeSettings();
    expect(useViewStore.getState().screen).toBe('inbox');

    useViewStore.getState().openSettings();

    expect(useViewStore.getState().screen).toBe('settings');
    expect(useViewStore.getState().settingsSection).toBe('alerts-people');
  });

  it('should clear the kind filter and selection but keep the read state filter and query when the changelog product changes', () => {
    useViewStore.getState().setChangelogQuery('actions');
    useViewStore.getState().setChangelogFilters({ readStates: ['unread'], kinds: ['release'] });
    useViewStore.getState().setChangelogSelection(new Set(['p1']));

    useViewStore.getState().setChangelogProduct('Copilot');

    const { changelog } = useViewStore.getState();
    expect(changelog.product).toBe('Copilot');
    expect(changelog.filters).toEqual({ readStates: ['unread'], kinds: [] });
    expect(changelog.selection.size).toBe(0);
    expect(changelog.query).toBe('actions');
  });
});
