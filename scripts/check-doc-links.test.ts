import { checkDocLinks } from './check-doc-links.mjs';

const CONFIG = { guides: ['AGENTS.md'], records: ['docs/adr/**'], ignored: ['CHANGELOG.md'], longDocWords: 20 };
const LONG = 'word '.repeat(30);

function check(docs: Record<string, string>, config = CONFIG) {
  const all = {
    'AGENTS.md': '# Agents',
    'CHANGELOG.md': `# Changes\n\n${LONG}\n\n\`docs/gone.md\``,
    'docs/adr/choice.md': `# Choice\n\n${LONG}`,
    'docs/guide.md': '# Guide\n\n## Rules\n\n## Use `pnpm` & "tools"\n\n## Rules',
    'docs/long.md': `# Long\n\n${LONG}\n\n## Rules`,
    ...docs,
  };
  return checkDocLinks(new Map(Object.entries(all)), config);
}

describe('checkDocLinks', () => {
  it.each([
    ['a missing doc in a link', 'docs/a.md', '[Gone](gone.md#rules)', "gone.md doesn't exist"],
    ['a missing doc in backticks', 'docs/a.md', 'See `docs/gone.md`.', "docs/gone.md doesn't exist"],
    ['a link written from the root instead of its doc', 'docs/a.md', '[Rules](docs/guide.md#rules)', "docs/guide.md doesn't exist"],
    ['a missing section', 'docs/a.md', '[Old](guide.md#old)', 'docs/guide.md has no section #old'],
    ['a missing section in the same doc', 'docs/a.md', '[Old](#old)', 'docs/a.md has no section #old'],
    ['a broken pointer in a record', 'docs/adr/a.md', '[Old](../guide.md#old)', 'docs/guide.md has no section #old'],
    ['a section in quotes after its doc', 'docs/a.md', 'See `docs/guide.md`, "Rules".', 'name the section with a link: [Rules](guide.md#rules)'],
    ['a section in quotes in parentheses', 'AGENTS.md', 'See `docs/guide.md` ("Rules").', 'name the section with a link: [Rules](docs/guide.md#rules)'],
    ['a section in quotes before its doc', 'docs/a.md', 'See "Rules" in `guide.md`.', 'name the section with a link: [Rules](guide.md#rules)'],
    ['a section in quotes that does not exist', 'docs/a.md', 'See "Old" in `guide.md`.', 'docs/guide.md has no section "Old"'],
    ['a whole long doc in a guide', 'AGENTS.md', 'Read `docs/long.md`.', 'docs/long.md has 34 words'],
    ['a whole long doc in the body of a reference doc', 'docs/a.md', '# A\n\n## Part\n\nSee [the doc](long.md).', 'docs/long.md has 34 words'],
  ])('should refuse %s', (_case, path, text, problem) => {
    expect(check({ [path]: text })).toEqual([expect.stringContaining(problem)]);
  });

  it.each([
    ['a link to a section', 'docs/a.md', '## Part\n\n[Rules](long.md#rules)'],
    ['a heading with code and punctuation', 'docs/a.md', '[Use](guide.md#use-pnpm--tools)'],
    ['the second of two headings with one name', 'docs/a.md', '[Rules](guide.md#rules-1)'],
    ['a whole short doc', 'AGENTS.md', 'Read `docs/guide.md`.'],
    ['a whole long doc above the first section of a reference doc', 'docs/a.md', '# A\n\nFailures are in `docs/long.md`.\n\n## Part'],
    ['a whole long doc in a record', 'docs/adr/a.md', '## Part\n\nSee `docs/long.md`.'],
    ['a whole long record', 'AGENTS.md', 'The reason is in `docs/adr/choice.md`.'],
    ['a whole long doc that is not checked', 'AGENTS.md', 'See `CHANGELOG.md`.'],
    ['a pointer inside a code block', 'docs/a.md', '```md\n[Gone](gone.md)\n```'],
    ['a web page', 'docs/a.md', '[Page](https://example.com/gone.md#old)'],
  ])('should allow %s', (_case, path, text) => {
    expect(check({ [path]: text })).toEqual([]);
  });

  it('should give the line of each problem', () => {
    expect(check({ 'docs/a.md': '# A\n\n```sh\n# not a heading\n```\n\n[Gone](gone.md)' })).toEqual([expect.stringMatching(/^docs\/a\.md:7: /)]);
  });

  it('should refuse a pattern that matches no doc', () => {
    expect(check({}, { ...CONFIG, records: ['docs/decisions/**'] })).toEqual([expect.stringContaining('"docs/decisions/**" matches no doc')]);
  });
});
