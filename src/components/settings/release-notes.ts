export type ReleaseNotes = {
  /** The release date as written in the changelog heading, `YYYY-MM-DD`. */
  date: string;
  groups: { title: string; items: string[] }[];
};

const VERSION_HEADING = /^## \[?(\d+\.\d+\.\d+(?:-[\w.]+)?)\]?(?:\([^)]*\))? \((\d{4}-\d{2}-\d{2})\)\s*$/;
/** The commit and pull request links release-please appends to each entry, such as ` ([44494ba](https://…))`. */
const REFERENCE_LINKS = /\s*\(\[[^\]]*\]\([^)]*\)\)/g;

export function formatReleaseDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
}

/** Reads the notes for `version` from the text of `CHANGELOG.md`. Returns `null` when the changelog has no section for it. */
export function parseReleaseNotes(changelog: string, version: string): ReleaseNotes | null {
  const lines = changelog.split('\n');
  let notes: ReleaseNotes | null = null;

  for (const line of lines) {
    if (line.startsWith('## ')) {
      if (notes) {
        break;
      }
      const heading = VERSION_HEADING.exec(line);
      if (heading?.[1] === version) {
        notes = { date: heading[2], groups: [] };
      }
    } else if (notes && line.startsWith('### ')) {
      notes.groups.push({ title: line.slice(4).trim(), items: [] });
    } else if (notes && line.startsWith('* ')) {
      const text = line.slice(2).replace(REFERENCE_LINKS, '').replace(/\*\*/g, '').trim();
      notes.groups[notes.groups.length - 1]?.items.push(text);
    }
  }

  return notes;
}
