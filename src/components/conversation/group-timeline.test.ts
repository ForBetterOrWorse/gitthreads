import { describe, expect, it } from 'vitest';
import type { ConversationCommit } from '../../ipc/bindings/ConversationCommit';
import type { ConversationEvent } from '../../ipc/bindings/ConversationEvent';
import type { Segment } from './collapse-to-events';
import { groupTimeline } from './group-timeline';

function commit(id: string, login: string | null = 'octocat', authorName: string | null = null): Segment {
  const author = login === null ? null : { login, avatarUrl: `https://avatars.githubusercontent.com/${login}` };
  const item: ConversationCommit = { type: 'commit', id, author, authorName, abbreviatedOid: id, headline: `Commit ${id}`, url: `https://github.com/acme/frontend/commit/${id}`, createdAt: '2026-06-01T13:00:00Z' };
  return { kind: 'shown', item, children: [] };
}

const mergedEvent: ConversationEvent = { type: 'event', id: 'e1', actor: 'hubot', createdAt: '2026-06-01T13:00:00Z', event: 'merged', commit: null, refName: null };
const event: Segment = { kind: 'shown', item: mergedEvent, children: [] };
const hidden: Segment = { kind: 'hidden', items: [{ ...mergedEvent, id: 'h1' }] };
const unavailable: Segment = { kind: 'unavailable', event: { id: 'gone', createdAt: '2026-06-01T13:00:00Z' } };

/** Each unit as the ids it holds: a commit run lists its commits, anything else is `-`. */
function shape(segments: Segment[], firstNewId: string | null = null): string[][] {
  return groupTimeline(segments, firstNewId).map((unit) => (unit.kind === 'commits' ? unit.commits.map(({ item }) => item.id) : ['-']));
}

describe('groupTimeline', () => {
  it.each([
    { name: 'one author', segments: [commit('a'), commit('b'), commit('c')], firstNewId: null, expected: [['a', 'b', 'c']] },
    { name: 'a single commit', segments: [commit('a')], firstNewId: null, expected: [['a']] },
    { name: 'a hidden run between commits', segments: [commit('a'), commit('b'), hidden, commit('c'), commit('d')], firstNewId: null, expected: [['a', 'b'], ['-'], ['c', 'd']] },
    { name: 'an unavailable event between commits', segments: [commit('a'), unavailable, commit('b')], firstNewId: null, expected: [['a'], ['-'], ['b']] },
    { name: 'an event between commits', segments: [commit('a'), commit('b'), event, commit('c')], firstNewId: null, expected: [['a', 'b'], ['-'], ['c']] },
    { name: 'the first new commit in the middle', segments: [commit('a'), commit('b'), commit('c')], firstNewId: 'b', expected: [['a'], ['b', 'c']] },
    { name: 'the first new commit at the start', segments: [commit('a'), commit('b')], firstNewId: 'a', expected: [['a', 'b']] },
    { name: 'a change of author', segments: [commit('a'), commit('b', 'hubot'), commit('c', 'hubot')], firstNewId: null, expected: [['a'], ['b', 'c']] },
    { name: 'authors named by their author line', segments: [commit('a', null, 'Octo Cat'), commit('b', null, 'Octo Cat'), commit('c', null, 'Mona Lisa')], firstNewId: null, expected: [['a', 'b'], ['c']] },
  ])('should group $name', ({ segments, firstNewId, expected }) => {
    expect(shape(segments, firstNewId)).toEqual(expected);
  });

  it('should name a run after the author of its first commit', () => {
    const [unit] = groupTimeline([commit('a'), commit('b')], null);

    expect(unit).toMatchObject({ kind: 'commits', author: 'octocat' });
  });
});
