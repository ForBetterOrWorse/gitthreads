import { startMockServer, type RunningMockServer } from '../server';
import { BLOG_POSTS } from '../data/blog-posts';
import { NEWS_POSTS } from '../data/news-posts';

const running: RunningMockServer[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((instance) => instance.close()));
});

async function getFeed(path: string, feed = 'changelog') {
  const instance = await startMockServer({ port: 0, controlPort: 0 });
  running.push(instance);
  const response = await fetch(`${instance.url}/${feed}/feed/${path}`);
  return { response, text: await response.text() };
}

const pubDates = (xml: string) => [...xml.matchAll(/<pubDate>(.*?)<\/pubDate>/g)].map((match) => Date.parse(match[1] ?? ''));

describe('news handlers', () => {
  it('should serve ten items on page 1 as RSS', async () => {
    const { response, text } = await getFeed('');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/rss+xml; charset=UTF-8');
    expect(text.match(/<item>/g)).toHaveLength(10);
  });

  it('should serve the remainder on the last page and 404 after it', async () => {
    const lastPage = Math.ceil(NEWS_POSTS.length / 10);
    const last = await getFeed(`?paged=${lastPage}`);
    expect(last.response.status).toBe(200);
    expect(last.text.match(/<item>/g)).toHaveLength(NEWS_POSTS.length - (lastPage - 1) * 10);
    expect((await getFeed(`?paged=${lastPage + 1}`)).response.status).toBe(404);
  });

  it('should order items newest first across pages', async () => {
    const first = pubDates((await getFeed('')).text);
    const second = pubDates((await getFeed('?paged=2')).text);
    expect(first.at(-1)).toBeGreaterThan(second[0] ?? Infinity);
    expect([...first, ...second]).toEqual([...first, ...second].sort((a, b) => b - a));
  });

  describe('blog feed', () => {
    it('should serve ten items on page 1 and the rest on page 2, then 404', async () => {
      const first = await getFeed('', 'blog');
      expect(first.response.status).toBe(200);
      expect(first.text.match(/<item>/g)).toHaveLength(10);
      const second = await getFeed('?paged=2', 'blog');
      expect(second.text.match(/<item>/g)).toHaveLength(BLOG_POSTS.length - 10);
      expect((await getFeed('?paged=3', 'blog')).response.status).toBe(404);
    });

    it('should order items newest first across pages', async () => {
      const dates = [...pubDates((await getFeed('', 'blog')).text), ...pubDates((await getFeed('?paged=2', 'blog')).text)];
      expect(dates).toEqual([...dates].sort((a, b) => b - a));
    });

    it('should put the section first in each item and link under its path', async () => {
      const { text } = await getFeed('', 'blog');
      expect(text).toContain('<category><![CDATA[AI & ML]]></category>');
      expect(text).toContain('https://blog.github.com/ai-and-ml/');
      expect(text).toContain('<category><![CDATA[Security]]></category>');
      expect(text).toContain('https://blog.github.com/security/');
      expect(text).not.toContain('changelog-type');
    });

    it('should include a wide table, a code block, and a YouTube embed', async () => {
      const { text } = await getFeed('', 'blog');
      expect(text.match(/<th scope="col">/g)?.length).toBeGreaterThanOrEqual(5);
      expect(text).toMatch(/<pre[^>]*><code/);
      expect(text).toContain('data-video-play=""');
    });
  });
});
