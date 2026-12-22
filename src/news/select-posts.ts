import type { NewsPost } from '../ipc/bindings/NewsPost';
import type { Source } from '../ipc/bindings/Source';
import type { NewsScope, NewsView } from '../store/view-store';

/** `unread` is the sum of the kinds' counts. */
export type SourceTree = { unread: number; kinds: { kind: string; unread: number }[] };
/** `unread` counts every unread post, including a post without a kind, which only All posts lists. */
export type NewsTree = { unread: number } & Record<Source, SourceTree>;

/** The order of GitHub's own changelog tabs. A type GitHub adds later follows these, by name. */
const KIND_ORDER: readonly string[] = ['Release', 'Improvement', 'Announcement', 'Retired'];

function kindRank(kind: string): number {
  const index = KIND_ORDER.indexOf(kind);
  return index === -1 ? KIND_ORDER.length : index;
}

/** Choices within a filter group combine with OR, and the groups combine with AND. Newest first. */
export function selectPosts(posts: readonly NewsPost[], view: Pick<NewsView, 'scope' | 'query' | 'filters'>): NewsPost[] {
  const query = view.query.trim().toLowerCase();
  const { scope } = view;
  const { sources, readStates, labels } = view.filters;
  return posts
    .filter((post) => {
      if (scope !== null && (post.source !== scope.source || post.kind !== scope.kind)) {
        return false;
      }
      if (sources.length > 0 && !sources.includes(post.source)) {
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

/** One source's types or sections with their unread counts. */
function sourceTree(posts: readonly NewsPost[], source: Source): SourceTree {
  const unread = new Map<string, number>();
  for (const post of posts) {
    if (post.source === source && post.kind !== null) {
      unread.set(post.kind, (unread.get(post.kind) ?? 0) + (post.read ? 0 : 1));
    }
  }
  const kinds = [...unread].map(([kind, count]) => ({ kind, unread: count }));
  // Changelog types follow GitHub's tab order. Blog sections have no such order, so they go by name.
  const rank = source === 'changelog' ? kindRank : () => 0;
  kinds.sort((a, b) => rank(a.kind) - rank(b.kind) || a.kind.localeCompare(b.kind));
  return { unread: kinds.reduce((total, { unread }) => total + unread, 0), kinds };
}

/** The left pane's lists from the stored posts: All posts, the changelog's types, and the blog's sections, with unread counts. */
export function newsTree(posts: readonly NewsPost[]): NewsTree {
  return { unread: posts.filter((post) => !post.read).length, changelog: sourceTree(posts, 'changelog'), blog: sourceTree(posts, 'blog') };
}

/** Every label the posts of the scope's source have, or of both sources in All posts, by name. */
export function labelsOf(posts: readonly NewsPost[], scope: NewsScope | null): string[] {
  return [...new Set(posts.filter((post) => scope === null || post.source === scope.source).flatMap((post) => post.labels))].sort((a, b) => a.localeCompare(b));
}
