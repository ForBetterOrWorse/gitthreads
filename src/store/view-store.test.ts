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
    useViewStore.getState().setFilters({ types: ['pull-request'], statuses: ['merged'], checks: [], authors: [], readStates: ['unread'], teams: [], reminders: [] });

    useViewStore.getState().setNav({ kind: 'authored', subject: 'issue' });

    expect(useViewStore.getState().filters).toEqual({ types: [], statuses: [], checks: [], authors: [], readStates: ['unread'], teams: [], reminders: [] });
  });

  it('should show Settings on the section last shown when none is given', () => {
    useViewStore.getState().openSettings('alerts-repositories');
    useViewStore.getState().closeSettings();
    expect(useViewStore.getState().screen).toBe('inbox');

    useViewStore.getState().openSettings();

    expect(useViewStore.getState().screen).toBe('settings');
    expect(useViewStore.getState().settingsSection).toBe('alerts-repositories');
  });

  it('should clear the selection and the source filter but keep the other filters and query when a changelog type is chosen', () => {
    useViewStore.getState().setNewsQuery('actions');
    useViewStore.getState().setNewsFilters({ sources: ['changelog'], readStates: ['unread'], labels: ['Copilot'] });
    useViewStore.getState().setNewsSelection(new Set(['p1']));

    useViewStore.getState().setNewsScope({ source: 'changelog', kind: 'Release' });

    const { news } = useViewStore.getState();
    expect(news.scope).toEqual({ source: 'changelog', kind: 'Release' });
    expect(news.filters).toEqual({ sources: [], readStates: ['unread'], labels: ['Copilot'] });
    expect(news.selection.size).toBe(0);
    expect(news.query).toBe('actions');
  });

  it('should drop the label filter but keep the read state when a blog section is chosen', () => {
    useViewStore.getState().setNewsFilters({ sources: [], readStates: ['unread'], labels: ['Copilot'] });

    useViewStore.getState().setNewsScope({ source: 'blog', kind: 'Security' });

    expect(useViewStore.getState().news.filters).toEqual({ sources: [], readStates: ['unread'], labels: [] });
  });
});
