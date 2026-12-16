import { http, HttpResponse, type RequestHandler } from 'msw';
import { CHANGELOG_POSTS, type ChangelogPost } from '../data/changelog-posts';

const PAGE_SIZE = 10;
const DAY_MS = 86_400_000;
const BLOG = 'https://blog.github.com';

function escapeXml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function renderItem(post: ChangelogPost, now: number): string {
  const published = new Date(now - post.daysAgo * DAY_MS);
  published.setUTCHours(post.hour, 0, 0, 0);
  const day = published.toISOString().slice(0, 10);
  const slug = `${day}-${post.slug}`;
  const link = `${BLOG}/changelog/${slug}/`;
  const footer = `<p>The post <a href="${link}">${escapeXml(post.title)}</a> appeared first on <a href="${BLOG}">The GitHub Blog</a>.</p>`;
  const media =
    post.media === 'image'
      ? `<p><img src="${BLOG}/wp-content/uploads/2026/12/example.png" alt="A screenshot of ${escapeXml(post.title)}"></p>`
      : post.media === 'video'
        ? `<p><video src="${BLOG}/media/changelog/example.mp4" poster="${BLOG}/media/changelog/example.jpg" autoplay muted loop playsinline></video></p>`
        : '';
  const description = `<p>${escapeXml(post.summary)}</p>${footer}`;
  const content = `<p>${escapeXml(post.summary)}</p>${media}<p>This change is rolling out to all users over the next few days.</p><p>Learn more in the <a href="https://docs.github.com/en/${post.slug}">GitHub Docs</a>.</p>${footer}`;
  const labels = post.products.map((product) => `<category domain="changelog-label"><![CDATA[${product}]]></category>`).join('');
  return [
    '<item>',
    `<title>${escapeXml(post.title)}</title>`,
    `<link>${link}</link>`,
    `<guid isPermaLink="false">https://github.blog/changelog/${slug}</guid>`,
    `<pubDate>${published.toUTCString()}</pubDate>`,
    `<category domain="changelog-type"><![CDATA[${post.type}]]></category>`,
    labels,
    `<description><![CDATA[${description}]]></description>`,
    `<content:encoded><![CDATA[${content}]]></content:encoded>`,
    '</item>',
  ].join('');
}

/** GitHub's changelog feed, paged ten items at a time, newest first. Dates are relative to the request so the app's 30-day cutoff is always reachable. */
export function createChangelogHandlers(): RequestHandler[] {
  return [
    http.get('/changelog/feed/', ({ request }) => {
      const requested = Number(new URL(request.url).searchParams.get('paged') ?? '1');
      const page = Number.isInteger(requested) && requested >= 1 ? requested : 1;
      const posts = CHANGELOG_POSTS.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
      if (posts.length === 0) {
        return new HttpResponse(null, { status: 404 });
      }
      const now = Date.now();
      const xml = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>GitHub Changelog</title><link>${BLOG}/changelog</link><description>The latest updates to GitHub.</description>${posts.map((post) => renderItem(post, now)).join('')}</channel></rss>`;
      return new HttpResponse(xml, { headers: { 'content-type': 'application/rss+xml; charset=UTF-8' } });
    }),
  ];
}
