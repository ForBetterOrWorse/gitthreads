import { describe, expect, it } from 'vitest';
import type { NewsPost } from '../ipc/bindings/NewsPost';
import { newsTree, selectPosts } from './select-posts';

function post(guid: string, overrides: Partial<NewsPost> = {}): NewsPost {
  return { guid, source: 'changelog', title: guid, url: `https://github.blog/changelog/${guid}`, publishedAt: '2026-01-01T00:00:00Z', kind: null, labels: [], read: false, ...overrides };
}

const POSTS = [
  post('a', { title: 'Copilot gets faster', publishedAt: '2026-03-01T00:00:00Z', kind: 'Release', labels: ['Copilot'], read: true }),
  post('b', { title: 'Actions runner update', publishedAt: '2026-05-01T00:00:00Z', kind: 'Improvement', labels: ['Actions', 'Copilot'] }),
  post('c', { title: 'Old Actions retirement', publishedAt: '2026-02-01T00:00:00Z', kind: 'Retired', labels: ['Actions'] }),
  post('d', { title: 'Untyped note', publishedAt: '2026-04-01T00:00:00Z', labels: ['Security'], read: true }),
];

const NO_FILTERS = { readStates: [], labels: [] };

describe('selectPosts', () => {
  it.each([
    { name: 'no filters, newest first', view: { source: 'changelog', kind: null, query: '', filters: NO_FILTERS }, expected: ['b', 'd', 'a', 'c'] },
    { name: 'a type', view: { source: 'changelog', kind: 'Improvement', query: '', filters: NO_FILTERS }, expected: ['b'] },
    { name: 'title search ignores case and surrounding spaces', view: { source: 'changelog', kind: null, query: '  ACTIONS ', filters: NO_FILTERS }, expected: ['b', 'c'] },
    { name: 'read states combine with OR', view: { source: 'changelog', kind: null, query: '', filters: { readStates: ['read', 'unread'], labels: [] } }, expected: ['b', 'd', 'a', 'c'] },
    { name: 'unread only', view: { source: 'changelog', kind: null, query: '', filters: { readStates: ['unread'], labels: [] } }, expected: ['b', 'c'] },
    { name: 'labels combine with OR and match any of a post’s labels', view: { source: 'changelog', kind: null, query: '', filters: { readStates: [], labels: ['Copilot', 'Security'] } }, expected: ['b', 'd', 'a'] },
    { name: 'groups combine with AND', view: { source: 'changelog', kind: 'Improvement', query: 'update', filters: { readStates: ['unread'], labels: ['Actions'] } }, expected: ['b'] },
  ] as const)('should return the right posts for $name', ({ view, expected }) => {
    expect(selectPosts(POSTS, view).map((p) => p.guid)).toEqual(expected);
  });
});

describe('selectPosts across sources', () => {
  const MIXED = [
    post('c1', { kind: 'Security', publishedAt: '2026-01-02T00:00:00Z' }),
    post('b1', { source: 'blog', kind: 'Security', publishedAt: '2026-01-03T00:00:00Z' }),
    post('b2', { source: 'blog', kind: 'AI & ML', publishedAt: '2026-01-04T00:00:00Z' }),
  ];

  it.each([
    { name: 'a source lists only its posts', source: 'blog', kind: null, expected: ['b2', 'b1'] },
    { name: 'a blog section skips a changelog type of the same name', source: 'blog', kind: 'Security', expected: ['b1'] },
    { name: 'a changelog type skips a blog section of the same name', source: 'changelog', kind: 'Security', expected: ['c1'] },
  ] as const)('should show $name', ({ source, kind, expected }) => {
    expect(selectPosts(MIXED, { source, kind, query: '', filters: NO_FILTERS }).map((p) => p.guid)).toEqual(expected);
  });
});

describe('newsTree', () => {
  it('should group the types in GitHub tab order and the sections by name, counting only unread posts', () => {
    const posts = [
      post('c1', { kind: 'Retired' }),
      post('c2', { kind: 'Release' }),
      post('c3', { kind: 'Release', read: true }),
      post('c4', { kind: 'Changelog digest' }),
      post('c5', { kind: 'Improvement', read: true }),
      post('b1', { source: 'blog', kind: 'Security' }),
      post('b2', { source: 'blog', kind: 'AI & ML' }),
      post('b3', { source: 'blog', kind: 'AI & ML' }),
      post('b4', { source: 'blog', kind: 'Engineering', read: true }),
      post('b5', { source: 'blog' }),
    ];
    expect(newsTree(posts)).toEqual({
      changelog: {
        total: 3,
        kinds: [
          { kind: 'Release', unread: 1 },
          { kind: 'Improvement', unread: 0 },
          { kind: 'Retired', unread: 1 },
          { kind: 'Changelog digest', unread: 1 },
        ],
      },
      blog: {
        total: 4,
        kinds: [
          { kind: 'AI & ML', unread: 2 },
          { kind: 'Engineering', unread: 0 },
          { kind: 'Security', unread: 1 },
        ],
      },
    });
  });

  it('should keep both groups present without posts', () => {
    expect(newsTree([])).toEqual({ changelog: { total: 0, kinds: [] }, blog: { total: 0, kinds: [] } });
  });
});
