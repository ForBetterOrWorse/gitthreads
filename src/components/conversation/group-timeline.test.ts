import { describe, expect, it } from 'vitest';
import type { ConversationCommit } from '../../ipc/bindings/ConversationCommit';
import type { ConversationEvent } from '../../ipc/bindings/ConversationEvent';
import type { Segment } from './collapse-to-events';
import { groupTimeline } from './group-timeline';

function commit(id: string, login: string | null = 'octocat', authorName: string | null = null): Segment {
  const author = login === null ? null : { login, avatarUrl: `https://avatars.githubusercontent.com/${login}`, isBot: false, association: null };
  const item: ConversationCommit = { type: 'commit', id, author, authorName, abbreviatedOid: id, headline: `Commit ${id}`, url: `https://github.com/acme/frontend/commit/${id}`, createdAt: '2026-06-01T13:00:00Z', checkState: null };
  return { kind: 'shown', item, children: [] };
}

function push(id: string, actor = 'hubot'): Segment {
  const item: ConversationEvent = { type: 'event', id, actor, actorAvatarUrl: null, actorIsBot: false, createdAt: '2026-06-01T13:00:00Z', event: 'headRefForcePushed', refName: 'fix-it', beforeOid: 'aaaaaaa', afterOid: 'bbbbbbb' };
  return { kind: 'shown', item, children: [] };
}

function label(id: string, kind: 'labeled' | 'unlabeled' = 'labeled', actor: string | null = 'hubot', createdAt = '2026-06-01T13:00:00Z'): Segment {
  const item: ConversationEvent = { type: 'event', id, actor, actorAvatarUrl: null, actorIsBot: false, createdAt, event: kind, label: { name: `label-${id}`, color: 'd73a4a' } };
  return { kind: 'shown', item, children: [] };
}

const mergedEvent: ConversationEvent = { type: 'event', id: 'e1', actor: 'hubot', actorAvatarUrl: null, actorIsBot: false, createdAt: '2026-06-01T13:00:00Z', event: 'merged', commit: null, refName: null };
const event: Segment = { kind: 'shown', item: mergedEvent, children: [] };
const hidden: Segment = { kind: 'hidden', items: [{ ...mergedEvent, id: 'h1' }] };
const unavailable: Segment = { kind: 'unavailable', event: { id: 'gone', createdAt: '2026-06-01T13:00:00Z' } };

/** Each unit as the ids it holds: a commit run lists its commits, a label line its changes, anything else is `-`. */
function shape(segments: Segment[], firstNewId: string | null = null, expanded: string[] = []): string[][] {
  return groupTimeline(segments, firstNewId, new Set(expanded)).map((unit) => {
    if (unit.kind === 'commits') {
      return unit.commits.map(({ item }) => item.id);
    }
    if (unit.kind === 'forcePushes') {
      return unit.pushes.map(({ item }) => item.id);
    }
    return unit.kind === 'labels' ? unit.changes.map(({ item }) => item.id) : ['-'];
  });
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

  it.each([
    { name: 'one actor', segments: [label('a'), label('b', 'unlabeled'), label('c')], firstNewId: null, expanded: [], expected: [['a', 'b', 'c']] },
    { name: 'a single change', segments: [label('a')], firstNewId: null, expanded: [], expected: [['-']] },
    { name: 'a change of actor', segments: [label('a'), label('b', 'labeled', 'mona'), label('c', 'labeled', 'mona')], firstNewId: null, expanded: [], expected: [['-'], ['b', 'c']] },
    { name: 'a hidden run between changes', segments: [label('a'), label('b'), hidden, label('c'), label('d')], firstNewId: null, expanded: [], expected: [['a', 'b'], ['-'], ['c', 'd']] },
    { name: 'an unavailable event between changes', segments: [label('a'), unavailable, label('b')], firstNewId: null, expanded: [], expected: [['-'], ['-'], ['-']] },
    { name: 'another item between changes', segments: [label('a'), label('b'), event, label('c'), label('d')], firstNewId: null, expanded: [], expected: [['a', 'b'], ['-'], ['c', 'd']] },
    { name: 'the first new change in the middle', segments: [label('a'), label('b'), label('c')], firstNewId: 'b', expanded: [], expected: [['-'], ['b', 'c']] },
    {
      name: 'the first item of an expanded run',
      segments: [label('a'), label('b'), label('c'), label('d')],
      firstNewId: null,
      expanded: ['c'],
      expected: [
        ['a', 'b'],
        ['c', 'd'],
      ],
    },
    { name: 'a change a minute after the first', segments: [label('a'), label('b', 'labeled', 'hubot', '2026-06-01T13:01:00Z')], firstNewId: null, expanded: [], expected: [['a', 'b']] },
    {
      name: 'a change over a minute after the first',
      segments: [label('a'), label('b', 'labeled', 'hubot', '2026-06-01T13:00:30Z'), label('c', 'labeled', 'hubot', '2026-06-01T13:01:01Z')],
      firstNewId: null,
      expanded: [],
      expected: [['a', 'b'], ['-']],
    },
    { name: 'label changes next to commits', segments: [commit('k1'), label('a'), label('b'), commit('k2')], firstNewId: null, expanded: [], expected: [['k1'], ['a', 'b'], ['k2']] },
  ])('should group labels with $name', ({ segments, firstNewId, expanded, expected }) => {
    expect(shape(segments, firstNewId, expanded)).toEqual(expected);
  });

  it.each([
    { name: 'one actor', segments: [push('a'), push('b'), push('c')], firstNewId: null, expanded: [], expected: [['a', 'b', 'c']] },
    { name: 'a change of actor', segments: [push('a'), push('b', 'mona'), push('c', 'mona')], firstNewId: null, expanded: [], expected: [['-'], ['b', 'c']] },
    { name: 'a commit between pushes', segments: [push('a'), push('b'), commit('c'), push('d')], firstNewId: null, expanded: [], expected: [['a', 'b'], ['c'], ['-']] },
    { name: 'a label change between pushes', segments: [push('a'), label('b'), push('c')], firstNewId: null, expanded: [], expected: [['-'], ['-'], ['-']] },
    { name: 'the first new push in the middle', segments: [push('a'), push('b'), push('c')], firstNewId: 'b', expanded: [], expected: [['-'], ['b', 'c']] },
    { name: 'the first push of an expanded run', segments: [push('a'), push('b'), push('c')], firstNewId: null, expanded: ['c'], expected: [['a', 'b'], ['-']] },
  ])('should group force pushes with $name', ({ segments, firstNewId, expanded, expected }) => {
    expect(shape(segments, firstNewId, expanded)).toEqual(expected);
  });
});
