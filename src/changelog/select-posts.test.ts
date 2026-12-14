import { describe, expect, it } from 'vitest';
import type { ChangelogPost } from '../ipc/bindings/ChangelogPost';
import { productTree, selectPosts } from './select-posts';

function post(guid: string, overrides: Partial<ChangelogPost> = {}): ChangelogPost {
  return { guid, title: guid, url: `https://github.blog/changelog/${guid}`, publishedAt: '2026-01-01T00:00:00Z', kind: null, products: [], read: false, ...overrides };
}

const POSTS = [
  post('a', { title: 'Copilot gets faster', publishedAt: '2026-03-01T00:00:00Z', kind: 'release', products: ['Copilot'], read: true }),
  post('b', { title: 'Actions runner update', publishedAt: '2026-05-01T00:00:00Z', kind: 'improvement', products: ['Actions', 'Copilot'] }),
  post('c', { title: 'Old Actions retirement', publishedAt: '2026-02-01T00:00:00Z', kind: 'retired', products: ['Actions'] }),
  post('d', { title: 'Untyped note', publishedAt: '2026-04-01T00:00:00Z', products: ['Security'], read: true }),
];

describe('selectPosts', () => {
  it.each([
    { name: 'no filters, newest first', view: { product: null, query: '', filters: { readStates: [], kinds: [] } }, expected: ['b', 'd', 'a', 'c'] },
    { name: 'product match includes posts with several products', view: { product: 'Copilot', query: '', filters: { readStates: [], kinds: [] } }, expected: ['b', 'a'] },
    { name: 'title search ignores case and surrounding spaces', view: { product: null, query: '  ACTIONS ', filters: { readStates: [], kinds: [] } }, expected: ['b', 'c'] },
    { name: 'read states combine with OR', view: { product: null, query: '', filters: { readStates: ['read', 'unread'], kinds: [] } }, expected: ['b', 'd', 'a', 'c'] },
    { name: 'unread only', view: { product: null, query: '', filters: { readStates: ['unread'], kinds: [] } }, expected: ['b', 'c'] },
    { name: 'kinds combine with OR and skip untyped posts', view: { product: null, query: '', filters: { readStates: [], kinds: ['release', 'retired'] } }, expected: ['a', 'c'] },
    { name: 'groups combine with AND', view: { product: 'Actions', query: 'update', filters: { readStates: ['unread'], kinds: ['improvement', 'retired'] } }, expected: ['b'] },
  ] as const)('should return the right posts for $name', ({ view, expected }) => {
    expect(selectPosts(POSTS, view).map((p) => p.guid)).toEqual(expected);
  });
});

describe('productTree', () => {
  it.each([
    {
      name: 'counts a multi-product post under each product and sorts names',
      posts: POSTS,
      expected: {
        total: 2,
        products: [
          { name: 'Actions', unread: 2 },
          { name: 'Copilot', unread: 1 },
          { name: 'Security', unread: 0 },
        ],
      },
    },
    { name: 'counts a post without products only in the total', posts: [post('x')], expected: { total: 1, products: [] } },
    { name: 'is empty without posts', posts: [], expected: { total: 0, products: [] } },
  ])('should $name', ({ posts, expected }) => {
    expect(productTree(posts)).toEqual(expected);
  });
});
