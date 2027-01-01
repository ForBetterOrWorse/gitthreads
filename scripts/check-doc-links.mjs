// Checks how Markdown docs point to each other: a named doc and section must exist, a section is named with a
// link, and a pointer to a long doc names a section, so a reader doesn't load the whole doc for one part of it.
// doc-paths.json sets the word limit and says which docs are guides, records, or ignored. Every other doc is a
// reference doc.
//
//   node scripts/check-doc-links.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/**
 * @typedef {Object} Config
 * @property {string[]} guides Patterns for docs that tell an agent what to read.
 * @property {string[]} records Patterns for docs whose pointers may name a whole doc, and that can be cited whole.
 * @property {string[]} ignored Patterns for docs that are not checked.
 * @property {number} longDocWords A doc with more words than this is long.
 *
 * @typedef {Object} Pointer
 * @property {number} line
 * @property {string} target The path as written.
 * @property {string | undefined} anchor
 * @property {boolean} isLink Whether it is a Markdown link, not a path in backticks.
 * @property {string | undefined} quoted The section named in quotes beside it.
 * @property {boolean} inIntro Whether it sits above the first `##` heading.
 */

const POINTER = /\[[^\]]*\]\((?<link>(?![a-z]+:)[^)\s#]*\.md)?(?:#(?<anchor>[^)\s]+))?\)|`(?<path>[\w./-]+\.md)`/g;
const QUOTED_AFTER = /^(?:,| \(|:)?(?: (?:under|see|section))? ?"([^"]+)"/;
const QUOTED_BEFORE = /"([^"]+)" (?:in|of|under) $/;

/** The lines outside code blocks, with their numbers. @param {string} text */
function proseLines(text) {
  let fence;
  return text.split('\n').flatMap((content, index) => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(content)?.[1];
    if (fence === undefined && marker !== undefined) {
      fence = marker;
      return [];
    }
    if (fence !== undefined) {
      if (marker?.startsWith(fence)) {
        fence = undefined;
      }
      return [];
    }
    return [{ line: index + 1, content }];
  });
}

/** The anchor GitHub gives a heading. @param {string} heading */
function slug(heading) {
  return heading
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '')
    .replaceAll(' ', '-');
}

/** @param {string} text @returns {Set<string>} */
function anchorsOf(text) {
  const anchors = new Set();
  for (const { content } of proseLines(text)) {
    const heading = /^#{1,6} +(.+?)(?: +#+)? *$/.exec(content)?.[1];
    if (heading !== undefined) {
      const base = slug(heading);
      let anchor = base;
      for (let count = 1; anchors.has(anchor); count += 1) {
        anchor = `${base}-${count}`;
      }
      anchors.add(anchor);
    }
  }
  return anchors;
}

/** @param {string} text @returns {Pointer[]} */
function pointersOf(text) {
  const pointers = [];
  let inIntro = true;
  for (const { line, content } of proseLines(text)) {
    if (content.startsWith('## ')) {
      inIntro = false;
    }
    for (const match of content.matchAll(POINTER)) {
      const { link, anchor, path } = match.groups;
      if (link === undefined && anchor === undefined && path === undefined) {
        continue;
      }
      const before = QUOTED_BEFORE.exec(content.slice(0, match.index));
      const after = QUOTED_AFTER.exec(content.slice(match.index + match[0].length));
      pointers.push({ line, target: link ?? path ?? '', anchor, isLink: path === undefined, quoted: anchor === undefined ? (before ?? after)?.[1] : undefined, inIntro });
    }
  }
  return pointers;
}

/**
 * @param {Map<string, string>} docs Each doc's path from the root, with its text.
 * @param {Config} config
 * @param {(path: string) => boolean} exists Whether a path from the root exists, for a doc that isn't in `docs`.
 * @returns {string[]} The problems found.
 */
export function checkDocLinks(docs, config, exists = (path) => docs.has(path)) {
  const matches = (path, patterns) => patterns.some((pattern) => posix.matchesGlob(path, pattern));
  const problems = [...config.guides, ...config.records, ...config.ignored]
    .filter((pattern) => ![...docs.keys()].some((path) => posix.matchesGlob(path, pattern)))
    .map((pattern) => `scripts/doc-paths.json: "${pattern}" matches no doc. Update it to where the docs are now.`);
  const anchors = new Map([...docs].map(([path, text]) => [path, anchorsOf(text)]));

  for (const [path, text] of docs) {
    if (matches(path, config.ignored)) {
      continue;
    }
    for (const pointer of pointersOf(text)) {
      const report = (problem) => problems.push(`${path}:${pointer.line}: ${problem}`);
      const beside = posix.join(posix.dirname(path), pointer.target);
      let target = pointer.target === '' ? path : beside;
      // A link is relative to its doc. A path in backticks can also start at the root, and a bare name is a doc beside
      // this one when there is one.
      if (!pointer.isLink && exists(pointer.target) && (pointer.target.includes('/') || !exists(beside))) {
        target = pointer.target;
      }
      if (!exists(target)) {
        report(`${pointer.target} doesn't exist. Point to where its content is now.`);
        continue;
      }
      if (pointer.anchor !== undefined) {
        if (anchors.has(target) && !anchors.get(target).has(pointer.anchor)) {
          report(`${target} has no section #${pointer.anchor}. Link to the heading that covers this now.`);
        }
        continue;
      }
      if (pointer.quoted !== undefined) {
        const section = slug(pointer.quoted);
        const link = `[${pointer.quoted}](${posix.relative(posix.dirname(path), target)}#${section})`;
        report(anchors.get(target)?.has(section) ? `name the section with a link: ${link}.` : `${target} has no section "${pointer.quoted}". Link to the heading that covers this now.`);
        continue;
      }
      const words = docs.get(target)?.split(/\s+/).filter(Boolean).length ?? 0;
      const allowed = matches(path, config.records) || matches(target, [...config.guides, ...config.records, ...config.ignored]) || (pointer.inIntro && !matches(path, config.guides));
      if (words > config.longDocWords && !allowed) {
        report(`${target} has ${words} words. Link to the section that covers this, such as [Name](${posix.relative(posix.dirname(path), target)}#name).`);
      }
    }
  }
  return problems;
}

function main() {
  const config = JSON.parse(readFileSync(join(ROOT, 'scripts/doc-paths.json'), 'utf8'));
  const paths = execFileSync('git', ['ls-files', '-z', '*.md'], { cwd: ROOT, encoding: 'utf8' }).split('\0');
  const docs = new Map(paths.filter((path) => path !== '' && existsSync(join(ROOT, path))).map((path) => [path, readFileSync(join(ROOT, path), 'utf8')]));
  const problems = checkDocLinks(docs, config, (path) => existsSync(join(ROOT, path)));
  for (const problem of problems) {
    console.error(problem);
  }
  if (problems.length > 0) {
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
