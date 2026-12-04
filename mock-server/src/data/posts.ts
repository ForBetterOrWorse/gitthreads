import { renderBody, type Block, type RenderedBody } from './markdown';
import type { Random } from './random';

const bugs: readonly { summary: string; steps: readonly string[]; expected: string }[] = [
  {
    summary: 'Saving a draft twice in a row drops the changes from the second save.',
    steps: ['Sign in and open any project.', 'Edit a field and press Save.', 'Edit the same field again and press Save within a few seconds.', 'Reload the page.'],
    expected: 'The field shows the value from the second save.',
  },
  {
    summary: 'The settings page shows an empty panel after the session expires.',
    steps: ['Sign in and leave the tab idle until the session expires.', 'Open Settings from the account menu.', 'Watch the main panel.'],
    expected: 'The app asks me to sign in again, then opens Settings.',
  },
  {
    summary: 'Exporting a report with more than 1,000 rows times out and returns a 504.',
    steps: ['Open Reports and pick a date range longer than a month.', 'Press Export as CSV.', 'Wait for the download.'],
    expected: 'The CSV downloads, even if it takes a while.',
  },
];

const environments = ['OS: macOS 15.1\nBrowser: Firefox 132\nApp version: v1.4.2', 'OS: Windows 11\nBrowser: Chrome 131\nApp version: v1.5.0-beta.2', 'OS: Ubuntu 24.04\nNode: 22.11.0\nApp version: main@4f2c9e1'];

const featureProblems = [
  'Teams with many repositories have no way to filter the activity feed, so the useful updates get buried under bot noise.',
  'There is no keyboard shortcut to jump between unread items, so triage takes a lot of mouse travel.',
  'The API returns every field on every request, which makes the mobile client slow on poor connections.',
];

const featureProposals = [
  'Add a filter bar above the feed with repository, author, and type filters. Keep the choice in the URL so it can be shared.',
  'Add `j` and `k` to move between unread items and `e` to mark the current one done, matching the shortcuts people already know.',
  'Support a `fields` query parameter that limits the response to the listed fields.',
];

const pullRequestSummaries = [
  'This moves session refresh out of the request path so a slow token endpoint no longer blocks page loads.',
  'This replaces the hand-rolled date formatting with `Intl.DateTimeFormat`, which fixes the wrong week start in some locales.',
  'This adds retry with backoff to the webhook sender and records each failed attempt for later inspection.',
  'This splits the settings page into smaller components and adds tests for the validation rules.',
];

const pullRequestChanges = [
  'Add a `refreshSession` helper and call it from the background worker',
  'Remove the duplicate validation in the form submit handler',
  'Store failed deliveries in a new `webhook_attempts` table',
  'Update the README with the new environment variables',
  'Bump the minimum Node version to 20',
  'Add unit tests for the edge cases reported in the linked issue',
];

const discussionIntros = [
  'We have grown past the point where one shared config file works for every package, and I would like to agree on a direction before anyone starts moving files around.',
  'A few people have asked how we decide what goes into each release, so here is a draft of the process for feedback.',
  'I have been experimenting with a plugin API for the CLI and would like opinions on the shape before I open a pull request.',
];

const discussionQuestions = ['Does this cover the cases you run into day to day?', 'Is anything here going to be painful to migrate?', 'Would you rather we do this in one release or spread it over two?', 'Who wants to help review the first draft?'];

const quoteExchanges: readonly { quoted: string; reply: readonly string[] }[] = [
  {
    quoted: 'Another option is to run the migration in batches overnight, so the table never locks during working hours. Rows written during a batch would be picked up by the next one.',
    reply: [
      'This is close to what we tried last year. The batches worked, but rows edited twice in one night ended up with the older value, so we would need a `updated_at` check before each write.',
      'Have you measured how long a full batch takes on the production copy? If it fits in an hour, I would rather do one short maintenance window than keep two code paths alive for weeks.',
    ],
  },
  {
    quoted: 'We could cache the rendered page for anonymous visitors and skip the cache for anyone signed in. That covers most of the traffic without touching the session code.',
    reply: [
      'I like that it leaves the session code alone. One catch: the banner for expired trials is rendered for anonymous visitors too, so it would need to move into a client-side check first.',
      'If someone picks up the banner change, I am happy to review the caching part right after.',
    ],
  },
];

/** A longer comment and a reply that opens by quoting it, as GitHub's "Quote reply" does. */
export function quoteExchange(r: Random): { quoted: RenderedBody; reply: RenderedBody } {
  const { quoted, reply } = r.pick(quoteExchanges);
  return {
    quoted: renderBody([{ kind: 'p', text: quoted }]),
    reply: renderBody([{ kind: 'quote', text: quoted }, ...reply.map((text): Block => ({ kind: 'p', text }))]),
  };
}

function distinct(r: Random, items: readonly string[], count: number): string[] {
  const pool = [...items];
  return Array.from({ length: count }, () => pool.splice(r.int(0, pool.length - 1), 1)[0]);
}

function withMention(blocks: Block[], mention: string | null): RenderedBody {
  return renderBody(mention === null ? blocks : [...blocks, { kind: 'p', text: mention }]);
}

function bugReport(r: Random): Block[] {
  const bug = r.pick(bugs);
  return [
    { kind: 'h3', text: 'Describe the bug' },
    { kind: 'p', text: bug.summary },
    { kind: 'h3', text: 'Steps to reproduce' },
    { kind: 'ol', items: bug.steps },
    { kind: 'h3', text: 'Expected behavior' },
    { kind: 'p', text: bug.expected },
    { kind: 'h3', text: 'Environment' },
    { kind: 'code', text: r.pick(environments) },
  ];
}

function featureRequest(r: Random): Block[] {
  return [
    { kind: 'h3', text: 'Problem' },
    { kind: 'p', text: r.pick(featureProblems) },
    { kind: 'h3', text: 'Proposal' },
    { kind: 'p', text: r.pick(featureProposals) },
    { kind: 'h3', text: 'Alternatives considered' },
    { kind: 'ul', items: ['A saved search per user, which does not help people new to the project', 'A browser extension, which only some of the team would install'] },
  ];
}

/** The opening post of an issue: a bug report or a feature request, with the mention as its last paragraph. */
export function issuePost(r: Random, mention: string | null = null): RenderedBody {
  return withMention(r.chance(0.6) ? bugReport(r) : featureRequest(r), mention);
}

/** The description of a pull request: summary, changes, a testing checklist, and the issue it closes. */
export function pullRequestPost(r: Random, mention: string | null = null): RenderedBody {
  return withMention(
    [
      { kind: 'h3', text: 'Summary' },
      { kind: 'p', text: r.pick(pullRequestSummaries) },
      { kind: 'h3', text: 'Changes' },
      { kind: 'ul', items: distinct(r, pullRequestChanges, r.int(2, 4)) },
      { kind: 'h3', text: 'Testing' },
      {
        kind: 'tasks',
        items: [
          [true, 'Unit tests pass locally'],
          [true, 'Checked the change in the preview deployment'],
          [r.chance(0.5), 'Updated the docs'],
        ],
      },
      { kind: 'p', text: `Closes #${r.int(10, 400)}` },
    ],
    mention
  );
}

/** The opening post of a discussion: an intro, open questions, and a call for replies. */
export function discussionPost(r: Random, mention: string | null = null): RenderedBody {
  return withMention(
    [
      { kind: 'p', text: r.pick(discussionIntros) },
      { kind: 'p', text: 'A few questions to start with:' },
      { kind: 'ul', items: distinct(r, discussionQuestions, 2) },
      { kind: 'p', text: 'Reply here or react with a thumbs up if the direction looks right to you.' },
    ],
    mention
  );
}
