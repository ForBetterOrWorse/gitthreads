import type { NewsPost } from '../ipc/bindings/NewsPost';
import type { Source } from '../ipc/bindings/Source';
import type { NewsScope, NewsView } from '../store/view-store';

/** `unread` is the sum of the kinds' counts. */
export type SourceTree = { unread: number; kinds: { kind: string; unread: number }[] };
/** `unread` counts every unread post, including a post without a kind, which only All posts and Bookmarked list. */
export type NewsTree = { unread: number; hasBookmarks: boolean; bookmarkedUnread: number } & Record<Source, SourceTree>;

/** The order of GitHub's own changelog tabs. A type GitHub adds later follows these, by name. */
const KIND_ORDER: readonly string[] = ['Release', 'Improvement', 'Announcement', 'Retired'];

function kindRank(kind: string): number {
  const index = KIND_ORDER.indexOf(kind);
  return index === -1 ? KIND_ORDER.length : index;
}

/** Whether the list can hold posts of both sources, as All posts and Bookmarked do. */
export function mixesSources(scope: NewsScope | null): scope is 'bookmarked' | null {
  return scope === null || scope === 'bookmarked';
}

/** The posts of one left-pane list, before search and filters. A Done post is only in Bookmarked. */
export function postsInScope(posts: readonly NewsPost[], scope: NewsScope | null): NewsPost[] {
  if (scope === 'bookmarked') {
    return posts.filter((post) => post.bookmarked);
  }
  return posts.filter((post) => !post.done && (scope === null || (post.source === scope.source && post.kind === scope.kind)));
}

/** Choices within a filter group combine with OR, and the groups combine with AND. Newest first. */
export function selectPosts(posts: readonly NewsPost[], view: Pick<NewsView, 'scope' | 'query' | 'filters'>): NewsPost[] {
  const query = view.query.trim().toLowerCase();
  const { sources, readStates, labels } = view.filters;
  return postsInScope(posts, view.scope)
    .filter((post) => {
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

/** The left pane's lists from the stored posts: All posts, Bookmarked, the changelog's types, and the blog's sections, with unread counts. */
export function newsTree(posts: readonly NewsPost[]): NewsTree {
  const listed = postsInScope(posts, null);
  const bookmarked = postsInScope(posts, 'bookmarked');
  const countUnread = (list: NewsPost[]) => list.filter((post) => !post.read).length;
  return { unread: countUnread(listed), hasBookmarks: bookmarked.length > 0, bookmarkedUnread: countUnread(bookmarked), changelog: sourceTree(listed, 'changelog'), blog: sourceTree(listed, 'blog') };
}

/** Every label of the posts in All posts or Bookmarked, or of the scope's whole source, by name. */
export function labelsOf(posts: readonly NewsPost[], scope: NewsScope | null): string[] {
  const labeled = mixesSources(scope) ? postsInScope(posts, scope) : postsInScope(posts, null).filter((post) => post.source === scope.source);
  return [...new Set(labeled.flatMap((post) => post.labels))].sort((a, b) => a.localeCompare(b));
}
