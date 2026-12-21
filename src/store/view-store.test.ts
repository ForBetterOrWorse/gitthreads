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
    useViewStore.getState().setFilters({ types: ['pull-request'], statuses: ['merged'], checks: [], authors: [], readStates: ['unread'], teams: [] });

    useViewStore.getState().setNav({ kind: 'authored', subject: 'issue' });

    expect(useViewStore.getState().filters).toEqual({ types: [], statuses: [], checks: [], authors: [], readStates: ['unread'], teams: [] });
  });

  it('should show Settings on the section last shown when none is given', () => {
    useViewStore.getState().openSettings('alerts-people');
    useViewStore.getState().closeSettings();
    expect(useViewStore.getState().screen).toBe('inbox');

    useViewStore.getState().openSettings();

    expect(useViewStore.getState().screen).toBe('settings');
    expect(useViewStore.getState().settingsSection).toBe('alerts-people');
  });

  it('should clear the selection but keep the filters and query when the news scope changes', () => {
    useViewStore.getState().setNewsQuery('actions');
    useViewStore.getState().setNewsFilters({ readStates: ['unread'], labels: ['Copilot'] });
    useViewStore.getState().setNewsSelection(new Set(['p1']));

    useViewStore.getState().setNewsScope('changelog', 'Release');

    const { news } = useViewStore.getState();
    expect(news.source).toBe('changelog');
    expect(news.kind).toBe('Release');
    expect(news.filters).toEqual({ readStates: ['unread'], labels: ['Copilot'] });
    expect(news.selection.size).toBe(0);
    expect(news.query).toBe('actions');
  });

  it('should drop the label filter but keep the read state when the news source changes', () => {
    useViewStore.getState().setNewsFilters({ readStates: ['unread'], labels: ['Copilot'] });

    useViewStore.getState().setNewsScope('blog', null);

    expect(useViewStore.getState().news.filters).toEqual({ readStates: ['unread'], labels: [] });
  });
});
