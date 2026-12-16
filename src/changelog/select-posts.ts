import type { ChangelogPost } from '../ipc/bindings/ChangelogPost';
import type { ChangelogView } from '../store/view-store';

export type KindTree = { total: number; kinds: { kind: string; unread: number }[] };

/** The order of GitHub's own changelog tabs. A type GitHub adds later follows these, by name. */
const KIND_ORDER: readonly string[] = ['Release', 'Improvement', 'Announcement', 'Retired'];

function kindRank(kind: string): number {
  const index = KIND_ORDER.indexOf(kind);
  return index === -1 ? KIND_ORDER.length : index;
}

/** Choices within a filter group combine with OR, and the groups combine with AND. Newest first. */
export function selectPosts(posts: readonly ChangelogPost[], view: Pick<ChangelogView, 'kind' | 'query' | 'filters'>): ChangelogPost[] {
  const query = view.query.trim().toLowerCase();
  const { readStates, products } = view.filters;
  return posts
    .filter((post) => {
      if (view.kind !== null && post.kind !== view.kind) {
        return false;
      }
      if (query !== '' && !post.title.toLowerCase().includes(query)) {
        return false;
      }
      if (readStates.length > 0 && !readStates.includes(post.read ? 'read' : 'unread')) {
        return false;
      }
      return products.length === 0 || post.products.some((product) => products.includes(product));
    })
    .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
}

/** The types in the posts with their unread counts, in GitHub's tab order. A post has one type, so the counts add up to `total`, less any untyped posts. */
export function kindTree(posts: readonly ChangelogPost[]): KindTree {
  const unread = new Map<string, number>();
  let total = 0;
  for (const post of posts) {
    if (!post.read) {
      total += 1;
    }
    if (post.kind !== null) {
      unread.set(post.kind, (unread.get(post.kind) ?? 0) + (post.read ? 0 : 1));
    }
  }
  const kinds = [...unread].map(([kind, count]) => ({ kind, unread: count })).sort((a, b) => kindRank(a.kind) - kindRank(b.kind) || a.kind.localeCompare(b.kind));
  return { total, kinds };
}

/** Every label in the posts, by name. */
export function productsOf(posts: readonly ChangelogPost[]): string[] {
  return [...new Set(posts.flatMap((post) => post.products))].sort((a, b) => a.localeCompare(b));
}
