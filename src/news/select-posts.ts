import type { NewsPost } from '../ipc/bindings/NewsPost';
import type { Source } from '../ipc/bindings/Source';
import type { NewsView } from '../store/view-store';

export type SourceTree = { total: number; kinds: { kind: string; unread: number }[] };
export type NewsTree = { changelog: SourceTree; blog: SourceTree };

/** The order of GitHub's own changelog tabs. A type GitHub adds later follows these, by name. */
const KIND_ORDER: readonly string[] = ['Release', 'Improvement', 'Announcement', 'Retired'];

function kindRank(kind: string): number {
  const index = KIND_ORDER.indexOf(kind);
  return index === -1 ? KIND_ORDER.length : index;
}

/** Choices within a filter group combine with OR, and the groups combine with AND. Newest first. */
export function selectPosts(posts: readonly NewsPost[], view: Pick<NewsView, 'source' | 'kind' | 'query' | 'filters'>): NewsPost[] {
  const query = view.query.trim().toLowerCase();
  const { readStates, labels } = view.filters;
  return posts
    .filter((post) => {
      if (post.source !== view.source) {
        return false;
      }
      if (view.kind !== null && post.kind !== view.kind) {
        return false;
      }
      if (query !== '' && !post.title.toLowerCase().includes(query)) {
        return false;
      }
      if (readStates.length > 0 && !readStates.includes(post.read ? 'read' : 'unread')) {
        return false;
      }
      return labels.length === 0 || post.labels.some((product) => labels.includes(product));
    })
    .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
}

/** One source's types or sections with their unread counts. A post has one kind, so the counts add up to `total`, less any posts without a kind. */
function sourceTree(posts: readonly NewsPost[], source: Source): SourceTree {
  const unread = new Map<string, number>();
  let total = 0;
  for (const post of posts) {
    if (post.source !== source) {
      continue;
    }
    if (!post.read) {
      total += 1;
    }
    if (post.kind !== null) {
      unread.set(post.kind, (unread.get(post.kind) ?? 0) + (post.read ? 0 : 1));
    }
  }
  const kinds = [...unread].map(([kind, count]) => ({ kind, unread: count }));
  // Changelog types follow GitHub's tab order. Blog sections have no such order, so they go by name.
  const rank = source === 'changelog' ? kindRank : () => 0;
  kinds.sort((a, b) => rank(a.kind) - rank(b.kind) || a.kind.localeCompare(b.kind));
  return { total, kinds };
}

/** The left pane's items from the stored posts: the changelog's types and the blog's sections, each with unread counts. */
export function newsTree(posts: readonly NewsPost[]): NewsTree {
  return { changelog: sourceTree(posts, 'changelog'), blog: sourceTree(posts, 'blog') };
}

/** Every label in one source's posts, by name. A label from the other source would match nothing here. */
export function labelsOf(posts: readonly NewsPost[], source: Source): string[] {
  return [...new Set(posts.filter((post) => post.source === source).flatMap((post) => post.labels))].sort((a, b) => a.localeCompare(b));
}
