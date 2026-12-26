import { describe, expect, it } from 'vitest';
import type { NewsPost } from '../ipc/bindings/NewsPost';
import { labelsOf, newsTree, selectPosts } from './select-posts';

function post(guid: string, overrides: Partial<NewsPost> = {}): NewsPost {
  return { guid, source: 'changelog', title: guid, url: `https://github.blog/changelog/${guid}`, publishedAt: '2026-01-01T00:00:00Z', kind: null, labels: [], read: false, bookmarked: false, done: false, ...overrides };
}

const POSTS = [
  post('a', { title: 'Copilot gets faster', publishedAt: '2026-03-01T00:00:00Z', kind: 'Release', labels: ['Copilot'], read: true }),
  post('b', { title: 'Actions runner update', publishedAt: '2026-05-01T00:00:00Z', kind: 'Improvement', labels: ['Actions', 'Copilot'] }),
  post('c', { title: 'Old Actions retirement', publishedAt: '2026-02-01T00:00:00Z', kind: 'Retired', labels: ['Actions'] }),
  post('d', { title: 'Untyped note', publishedAt: '2026-04-01T00:00:00Z', labels: ['Security'], read: true }),
];

const NO_FILTERS = { sources: [], readStates: [], labels: [] };

describe('selectPosts', () => {
  it.each([
    { name: 'no filters, newest first', view: { scope: null, query: '', filters: NO_FILTERS }, expected: ['b', 'd', 'a', 'c'] },
    { name: 'a type', view: { scope: { source: 'changelog', kind: 'Improvement' }, query: '', filters: NO_FILTERS }, expected: ['b'] },
    { name: 'title search ignores case and surrounding spaces', view: { scope: null, query: '  ACTIONS ', filters: NO_FILTERS }, expected: ['b', 'c'] },
    { name: 'read states combine with OR', view: { scope: null, query: '', filters: { sources: [], readStates: ['read', 'unread'], labels: [] } }, expected: ['b', 'd', 'a', 'c'] },
    { name: 'unread only', view: { scope: null, query: '', filters: { sources: [], readStates: ['unread'], labels: [] } }, expected: ['b', 'c'] },
    { name: 'labels combine with OR and match any of a post’s labels', view: { scope: null, query: '', filters: { sources: [], readStates: [], labels: ['Copilot', 'Security'] } }, expected: ['b', 'd', 'a'] },
    { name: 'groups combine with AND', view: { scope: { source: 'changelog', kind: 'Improvement' }, query: 'update', filters: { sources: [], readStates: ['unread'], labels: ['Actions'] } }, expected: ['b'] },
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
    { name: 'both sources in All posts, newest first', scope: null, sources: [], expected: ['b2', 'b1', 'c1'] },
    { name: 'a blog section skips a changelog type of the same name', scope: { source: 'blog', kind: 'Security' }, sources: [], expected: ['b1'] },
    { name: 'a changelog type skips a blog section of the same name', scope: { source: 'changelog', kind: 'Security' }, sources: [], expected: ['c1'] },
    { name: 'only the chosen source', scope: null, sources: ['blog'], expected: ['b2', 'b1'] },
    { name: 'both sources when both are chosen', scope: null, sources: ['blog', 'changelog'], expected: ['b2', 'b1', 'c1'] },
  ] as const)('should show $name', ({ scope, sources, expected }) => {
    expect(selectPosts(MIXED, { scope, query: '', filters: { ...NO_FILTERS, sources } }).map((p) => p.guid)).toEqual(expected);
  });
});

describe('bookmarked posts', () => {
  const KEPT = [
    post('open', { kind: 'Release', labels: ['Actions'] }),
    post('kept', { kind: 'Release', labels: ['Copilot'], bookmarked: true }),
    post('done', { source: 'blog', kind: 'Security', labels: ['Runners'], read: true, bookmarked: true, done: true }),
  ];

  it.each([
    { name: 'every bookmarked post, Done or not, in Bookmarked', scope: 'bookmarked', expected: ['kept', 'done'] },
    { name: 'no Done post in All posts', scope: null, expected: ['open', 'kept'] },
    { name: "no Done post in its kind's list", scope: { source: 'blog', kind: 'Security' }, expected: [] },
  ] as const)('should show $name', ({ scope, expected }) => {
    expect(selectPosts(KEPT, { scope, query: '', filters: NO_FILTERS }).map((p) => p.guid)).toEqual(expected);
  });

  it('should leave Done posts out of the lists and counts but Bookmarked', () => {
    expect(newsTree(KEPT)).toEqual({ unread: 2, hasBookmarks: true, bookmarkedUnread: 1, changelog: { unread: 2, kinds: [{ kind: 'Release', unread: 2 }] }, blog: { unread: 0, kinds: [] } });
  });

  it('should offer only the labels of the posts the list can show', () => {
    expect(labelsOf(KEPT, 'bookmarked')).toEqual(['Copilot', 'Runners']);
    expect(labelsOf(KEPT, null)).toEqual(['Actions', 'Copilot']);
  });
});

describe('newsTree', () => {
  it('should group the types in GitHub tab order and the sections by name, and count a post without a kind only in All posts', () => {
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
      unread: 7,
      hasBookmarks: false,
      bookmarkedUnread: 0,
      changelog: {
        unread: 3,
        kinds: [
          { kind: 'Release', unread: 1 },
          { kind: 'Improvement', unread: 0 },
          { kind: 'Retired', unread: 1 },
          { kind: 'Changelog digest', unread: 1 },
        ],
      },
      blog: {
        unread: 3,
        kinds: [
          { kind: 'AI & ML', unread: 2 },
          { kind: 'Engineering', unread: 0 },
          { kind: 'Security', unread: 1 },
        ],
      },
    });
  });

  it('should keep both groups present without posts', () => {
    expect(newsTree([])).toEqual({ unread: 0, hasBookmarks: false, bookmarkedUnread: 0, changelog: { unread: 0, kinds: [] }, blog: { unread: 0, kinds: [] } });
  });
});
