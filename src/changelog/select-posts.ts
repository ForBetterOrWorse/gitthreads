import type { ChangelogPost } from '../ipc/bindings/ChangelogPost';
import type { ChangelogView } from '../store/view-store';

export type ProductTree = { total: number; products: { name: string; unread: number }[] };

/** Choices within a filter group combine with OR, and the groups combine with AND. Newest first. */
export function selectPosts(posts: readonly ChangelogPost[], view: Pick<ChangelogView, 'product' | 'query' | 'filters'>): ChangelogPost[] {
  const query = view.query.trim().toLowerCase();
  const { readStates, kinds } = view.filters;
  return posts
    .filter((post) => {
      if (view.product !== null && !post.products.includes(view.product)) {
        return false;
      }
      if (query !== '' && !post.title.toLowerCase().includes(query)) {
        return false;
      }
      if (readStates.length > 0 && !readStates.includes(post.read ? 'read' : 'unread')) {
        return false;
      }
      return kinds.length === 0 || (post.kind !== null && kinds.includes(post.kind));
    })
    .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
}

/** `total` counts unread posts across all products. A post with several products counts under each. */
export function productTree(posts: readonly ChangelogPost[]): ProductTree {
  const unread = new Map<string, number>();
  let total = 0;
  for (const post of posts) {
    if (!post.read) {
      total += 1;
    }
    for (const product of post.products) {
      unread.set(product, (unread.get(product) ?? 0) + (post.read ? 0 : 1));
    }
  }
  const products = [...unread].map(([name, count]) => ({ name, unread: count })).sort((a, b) => a.name.localeCompare(b.name));
  return { total, products };
}
