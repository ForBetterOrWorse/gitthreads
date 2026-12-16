import { startMockServer, type RunningMockServer } from '../server';
import { CHANGELOG_POSTS } from '../data/changelog-posts';

const running: RunningMockServer[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((instance) => instance.close()));
});

async function getFeed(path: string) {
  const instance = await startMockServer({ port: 0, controlPort: 0 });
  running.push(instance);
  const response = await fetch(`${instance.url}/changelog/feed/${path}`);
  return { response, text: await response.text() };
}

const pubDates = (xml: string) => [...xml.matchAll(/<pubDate>(.*?)<\/pubDate>/g)].map((match) => Date.parse(match[1] ?? ''));

describe('changelog handlers', () => {
  it('should serve ten items on page 1 as RSS', async () => {
    const { response, text } = await getFeed('');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/rss+xml; charset=UTF-8');
    expect(text.match(/<item>/g)).toHaveLength(10);
  });

  it('should serve the remainder on the last page and 404 after it', async () => {
    const lastPage = Math.ceil(CHANGELOG_POSTS.length / 10);
    const last = await getFeed(`?paged=${lastPage}`);
    expect(last.response.status).toBe(200);
    expect(last.text.match(/<item>/g)).toHaveLength(CHANGELOG_POSTS.length - (lastPage - 1) * 10);
    expect((await getFeed(`?paged=${lastPage + 1}`)).response.status).toBe(404);
  });

  it('should order items newest first across pages', async () => {
    const first = pubDates((await getFeed('')).text);
    const second = pubDates((await getFeed('?paged=2')).text);
    expect(first.at(-1)).toBeGreaterThan(second[0] ?? Infinity);
    expect([...first, ...second]).toEqual([...first, ...second].sort((a, b) => b - a));
  });
});
