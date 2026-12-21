import { http, HttpResponse, type RequestHandler } from 'msw';
import { BLOG_POSTS, type BlogPost } from '../data/blog-posts';
import { NEWS_POSTS, type NewsPost } from '../data/news-posts';

const PAGE_SIZE = 10;
const DAY_MS = 86_400_000;
const BLOG = 'https://blog.github.com';
// Real files from GitHub's changelog, so the media in mock posts loads in the app.
const IMAGE_URL = `${BLOG}/media/changelog/view-and-remove-organization-access-to-your-npm-packages/image-1.jpg`;
const VIDEO_URL = `${BLOG}/media/changelog/programmatic-tool-calling-in-github-copilot/programmatic-tool-calling.mp4`;
const POSTER_URL = `${BLOG}/media/changelog/programmatic-tool-calling-in-github-copilot/programmatic-tool-calling-poster.png`;

function escapeXml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function renderItem(post: NewsPost, now: number): string {
  const published = new Date(now - post.daysAgo * DAY_MS);
  published.setUTCHours(post.hour, 0, 0, 0);
  const day = published.toISOString().slice(0, 10);
  const slug = `${day}-${post.slug}`;
  const link = `${BLOG}/changelog/${slug}/`;
  const footer = `<p>The post <a href="${link}">${escapeXml(post.title)}</a> appeared first on <a href="${BLOG}">The GitHub Blog</a>.</p>`;
  const media =
    post.media === 'image' ? `<p><img src="${IMAGE_URL}" alt="A screenshot of ${escapeXml(post.title)}"></p>` : post.media === 'video' ? `<p><video src="${VIDEO_URL}" poster="${POSTER_URL}" autoplay muted loop playsinline></video></p>` : '';
  const description = `<p>${escapeXml(post.summary)}</p>${footer}`;
  const content = `<p>${escapeXml(post.summary)}</p>${media}<h2><a href="${link}#availability">Availability</a></h2><p>This change is rolling out to all users over the next few days.</p><p>Learn more in the <a href="https://docs.github.com/en/${post.slug}">GitHub Docs</a>.</p>${footer}`;
  const labels = post.labels.map((product) => `<category domain="changelog-label"><![CDATA[${product}]]></category>`).join('');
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

function renderBlogItem(post: BlogPost, now: number): string {
  const published = new Date(now - post.daysAgo * DAY_MS);
  published.setUTCHours(post.hour, 0, 0, 0);
  const link = `${BLOG}/${post.section.path}/${post.slug}/`;
  const footer = `<p>The post <a href="${link}">${escapeXml(post.title)}</a> appeared first on <a href="${BLOG}">The GitHub Blog</a>.</p>`;
  const description = `<p>${escapeXml(post.summary)}</p>${footer}`;
  const content = `<p>${escapeXml(post.summary)}</p>${post.body ?? ''}<p>Read more in the <a href="https://docs.github.com/en/${post.slug}">GitHub Docs</a>.</p>${footer}`;
  return [
    '<item>',
    `<title>${escapeXml(post.title)}</title>`,
    `<link>${link}</link>`,
    `<guid isPermaLink="false">${link}</guid>`,
    `<pubDate>${published.toUTCString()}</pubDate>`,
    `<category><![CDATA[${post.section.name}]]></category>`,
    '<category><![CDATA[Copilot]]></category>',
    `<description><![CDATA[${description}]]></description>`,
    `<content:encoded><![CDATA[${content}]]></content:encoded>`,
    '</item>',
  ].join('');
}

function feedResponse(request: Request, title: string, link: string, render: (now: number) => string[]): HttpResponse<string | null> {
  const requested = Number(new URL(request.url).searchParams.get('paged') ?? '1');
  const page = Number.isInteger(requested) && requested >= 1 ? requested : 1;
  const items = render(Date.now()).slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  if (items.length === 0) {
    return new HttpResponse(null, { status: 404 });
  }
  const xml = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>${title}</title><link>${link}</link><description>The latest updates to GitHub.</description>${items.join('')}</channel></rss>`;
  return new HttpResponse(xml, { headers: { 'content-type': 'application/rss+xml; charset=UTF-8' } });
}

/** GitHub's changelog and blog feeds, paged ten items at a time, newest first. Dates are relative to the request so the app's 30-day cutoff is always reachable. */
export function createNewsHandlers(): RequestHandler[] {
  return [
    http.get('/changelog/feed/', ({ request }) => feedResponse(request, 'GitHub Changelog', `${BLOG}/changelog`, (now) => NEWS_POSTS.map((post) => renderItem(post, now)))),
    http.get('/blog/feed/', ({ request }) => feedResponse(request, 'The GitHub Blog', BLOG, (now) => BLOG_POSTS.map((post) => renderBlogItem(post, now)))),
  ];
}
