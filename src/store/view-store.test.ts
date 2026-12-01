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

  it('should reset the state filter to All when the nav changes', () => {
    useViewStore.getState().setStateFilter('merged');
    expect(useViewStore.getState().stateFilter).toBe('merged');

    useViewStore.getState().setNav({ kind: 'authored', subject: 'issue' });

    expect(useViewStore.getState().stateFilter).toBe('all');
  });

  it('should show Settings on the section last shown when none is given', () => {
    useViewStore.getState().openSettings('alerts-people');
    useViewStore.getState().closeSettings();
    expect(useViewStore.getState().screen).toBe('inbox');

    useViewStore.getState().openSettings();

    expect(useViewStore.getState().screen).toBe('settings');
    expect(useViewStore.getState().settingsSection).toBe('alerts-people');
  });
});
