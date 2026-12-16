import { describe, expect, it } from 'vitest';
import type { ChangelogPost } from '../ipc/bindings/ChangelogPost';
import { kindTree, selectPosts } from './select-posts';

function post(guid: string, overrides: Partial<ChangelogPost> = {}): ChangelogPost {
  return { guid, title: guid, url: `https://github.blog/changelog/${guid}`, publishedAt: '2026-01-01T00:00:00Z', kind: null, products: [], read: false, ...overrides };
}

const POSTS = [
  post('a', { title: 'Copilot gets faster', publishedAt: '2026-03-01T00:00:00Z', kind: 'Release', products: ['Copilot'], read: true }),
  post('b', { title: 'Actions runner update', publishedAt: '2026-05-01T00:00:00Z', kind: 'Improvement', products: ['Actions', 'Copilot'] }),
  post('c', { title: 'Old Actions retirement', publishedAt: '2026-02-01T00:00:00Z', kind: 'Retired', products: ['Actions'] }),
  post('d', { title: 'Untyped note', publishedAt: '2026-04-01T00:00:00Z', products: ['Security'], read: true }),
];

const NO_FILTERS = { readStates: [], products: [] };

describe('selectPosts', () => {
  it.each([
    { name: 'no filters, newest first', view: { kind: null, query: '', filters: NO_FILTERS }, expected: ['b', 'd', 'a', 'c'] },
    { name: 'a type', view: { kind: 'Improvement', query: '', filters: NO_FILTERS }, expected: ['b'] },
    { name: 'title search ignores case and surrounding spaces', view: { kind: null, query: '  ACTIONS ', filters: NO_FILTERS }, expected: ['b', 'c'] },
    { name: 'read states combine with OR', view: { kind: null, query: '', filters: { readStates: ['read', 'unread'], products: [] } }, expected: ['b', 'd', 'a', 'c'] },
    { name: 'unread only', view: { kind: null, query: '', filters: { readStates: ['unread'], products: [] } }, expected: ['b', 'c'] },
    { name: 'labels combine with OR and match any of a post’s labels', view: { kind: null, query: '', filters: { readStates: [], products: ['Copilot', 'Security'] } }, expected: ['b', 'd', 'a'] },
    { name: 'groups combine with AND', view: { kind: 'Improvement', query: 'update', filters: { readStates: ['unread'], products: ['Actions'] } }, expected: ['b'] },
  ] as const)('should return the right posts for $name', ({ view, expected }) => {
    expect(selectPosts(POSTS, view).map((p) => p.guid)).toEqual(expected);
  });
});

describe('kindTree', () => {
  it.each([
    {
      name: "count unread posts per type in GitHub's tab order, with a new type last",
      posts: [...POSTS, post('e', { kind: 'Announcement' }), post('f', { kind: 'Changelog digest' })],
      expected: {
        total: 4,
        kinds: [
          { kind: 'Release', unread: 0 },
          { kind: 'Improvement', unread: 1 },
          { kind: 'Announcement', unread: 1 },
          { kind: 'Retired', unread: 1 },
          { kind: 'Changelog digest', unread: 1 },
        ],
      },
    },
    { name: 'count an untyped post only in the total', posts: [post('x')], expected: { total: 1, kinds: [] } },
    { name: 'be empty without posts', posts: [], expected: { total: 0, kinds: [] } },
  ])('should $name', ({ posts, expected }) => {
    expect(kindTree(posts)).toEqual(expected);
  });
});
