import type { SearchLevel } from '../../ipc/bindings/SearchLevel';
import type { Thread } from '../../ipc/bindings/Thread';
import type { ThreadSearch } from '../../ipc/bindings/ThreadSearch';

/** A search's answer, with the trimmed query and the level it is for. */
export type Answer = ThreadSearch & { query: string; level: SearchLevel | null };

export type Row = { kind: 'suggestion'; level: SearchLevel } | { kind: 'thread'; thread: Thread } | { kind: 'everywhere' } | { kind: 'github' };

/** `owner`, or `owner/repo`. */
export function levelName(level: SearchLevel): string {
  return level.repo === null ? level.owner : `${level.owner}/${level.repo}`;
}

/** The answer's rows in the order they show: suggestions, threads, then the ways to search further. */
export function rowsOf({ suggestions, threads, github, query, level }: Answer): Row[] {
  const rows: Row[] = [...suggestions.map((suggestion) => ({ kind: 'suggestion' as const, level: suggestion })), ...threads.map((thread) => ({ kind: 'thread' as const, thread }))];
  if (query === '') {
    return rows;
  }
  // A link or a full reference names its item wherever the search is. Only `#123` takes its repository from the level.
  const ignoresLevel = github.item !== null && !query.startsWith('#');
  if (level !== null && threads.length === 0 && !ignoresLevel) {
    rows.push({ kind: 'everywhere' });
  }
  rows.push({ kind: 'github' });
  return rows;
}

/** The row highlighted as an answer arrives: the first thread, else the first row. */
export function defaultRowOf(rows: Row[]): number {
  return Math.max(
    0,
    rows.findIndex((row) => row.kind === 'thread')
  );
}

/** Whether there is nothing to show for the query. An owner with no text only offers its repositories. */
export function hasNoResults({ threads, suggestions, query, level }: Answer): boolean {
  return threads.length === 0 && suggestions.length === 0 && (query !== '' || level?.repo != null);
}

/**
 * The rest of the suggestion's name after the typed text, which is empty once the name is typed in full.
 * `null` when the suggestion doesn't fit the text and the level now in the field.
 */
export function completionFor(text: string, level: SearchLevel | null, suggestion: SearchLevel): string | null {
  if (text === '') {
    return null;
  }
  let name: string;
  if (level !== null) {
    if (level.repo !== null || suggestion.repo === null || suggestion.owner.toLowerCase() !== level.owner.toLowerCase()) {
      return null;
    }
    name = suggestion.repo;
  } else if (text.includes('/')) {
    name = levelName(suggestion);
  } else {
    name = suggestion.repo ?? suggestion.owner;
  }
  return name.toLowerCase().startsWith(text.toLowerCase()) ? name.slice(text.length) : null;
}
