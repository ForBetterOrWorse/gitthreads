import { http, HttpResponse, type RequestHandler } from 'msw';
import { BLOG_POSTS, type BlogPost } from '../data/blog-posts';
import { NEWS_POSTS, type NewsPost } from '../data/news-posts';

const PAGE_SIZE = 10;
const DAY_MS = 86_400_000;
const BLOG = 'https://blog.github.com';

function escapeXml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function category(name: string, domain?: string): string {
  return `<category${domain === undefined ? '' : ` domain="${domain}"`}><![CDATA[${name}]]></category>`;
}

function renderItem(post: NewsPost | BlogPost, categories: string[], shiftMs: number): string {
  const footer = `<p>The post <a href="${post.link}">${escapeXml(post.title)}</a> appeared first on <a href="${BLOG}">The GitHub Blog</a>.</p>`;
  const opening = post.body.slice(0, post.body.indexOf('</p>') + '</p>'.length);
  return [
    '<item>',
    `<title>${escapeXml(post.title)}</title>`,
    `<link>${post.link}</link>`,
    `<guid isPermaLink="false">${post.guid}</guid>`,
    `<pubDate>${new Date(Date.parse(post.publishedAt) + shiftMs).toUTCString()}</pubDate>`,
    ...categories,
    `<description><![CDATA[${opening}${footer}]]></description>`,
    `<content:encoded><![CDATA[${post.body}${footer}]]></content:encoded>`,
    '</item>',
  ].join('');
}

/** Moves every post forward by the same whole number of days, so the newest is less than a day old and the gaps between posts stay real. */
function renderFeed<Post extends NewsPost | BlogPost>(posts: Post[], categoriesOf: (post: Post) => string[]): string[] {
  const newest = Math.max(...posts.map((post) => Date.parse(post.publishedAt)));
  const shiftMs = Math.floor((Date.now() - newest) / DAY_MS) * DAY_MS;
  return posts.map((post) => renderItem(post, categoriesOf(post), shiftMs));
}

function feedResponse(request: Request, title: string, link: string, posts: string[]): HttpResponse<string | null> {
  const requested = Number(new URL(request.url).searchParams.get('paged') ?? '1');
  const page = Number.isInteger(requested) && requested >= 1 ? requested : 1;
  const items = posts.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  if (items.length === 0) {
    return new HttpResponse(null, { status: 404 });
  }
  const xml = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>${title}</title><link>${link}</link><description>The latest updates to GitHub.</description>${items.join('')}</channel></rss>`;
  return new HttpResponse(xml, { headers: { 'content-type': 'application/rss+xml; charset=UTF-8' } });
}

/** GitHub's changelog and blog feeds, paged ten items at a time, newest first. */
export function createNewsHandlers(): RequestHandler[] {
  return [
    http.get('/changelog/feed/', ({ request }) =>
      feedResponse(
        request,
        'GitHub Changelog',
        `${BLOG}/changelog`,
        renderFeed(NEWS_POSTS, (post) => [category(post.type, 'changelog-type'), ...post.labels.map((label) => category(label, 'changelog-label'))])
      )
    ),
    http.get('/blog/feed/', ({ request }) =>
      feedResponse(
        request,
        'The GitHub Blog',
        BLOG,
        renderFeed(BLOG_POSTS, (post) => post.categories.map((name) => category(name)))
      )
    ),
  ];
}
