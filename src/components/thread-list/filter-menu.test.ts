import { describe, expect, it } from 'vitest';
import { GitPullRequestDraftIcon, IssueDraftIcon } from '@primer/octicons-react';
import { inboxFilterGroups } from './filter-menu';

describe('inboxFilterGroups', () => {
  it('should use the draft icon for the subject in authored views', () => {
    const draftIcon = (subject: 'pr' | 'issue' | null) =>
      inboxFilterGroups(subject)
        .find((group) => group.id === 'statuses')
        ?.options.find((option) => option.value === 'draft')?.icon;

    expect(draftIcon('pr')).toBe(GitPullRequestDraftIcon);
    expect(draftIcon('issue')).toBe(IssueDraftIcon);
    expect(draftIcon(null)).toBe(IssueDraftIcon);
  });

  it('should offer a Team group when there are two or more teams to choose from, or while one is chosen', () => {
    const teamGroup = (teams: string[], chosen: string[] = []) => inboxFilterGroups(null, teams, chosen).find((group) => group.heading === 'Team');

    expect(teamGroup([])).toBeUndefined();
    expect(teamGroup(['acme/frontend'])).toBeUndefined();
    expect(teamGroup(['acme/frontend', 'other/frontend'])?.options.map((option) => option.label)).toEqual(['acme/frontend', 'other/frontend']);
    expect(teamGroup(['acme/frontend'], ['acme/frontend'])?.options.map((option) => option.label)).toEqual(['acme/frontend']);
  });
});
