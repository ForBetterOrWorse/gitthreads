import { describe, expect, it } from 'vitest';
import { markMentions } from './mark-mentions';

const user = (login: string) => `<a class="user-mention notranslate" href="https://github.com/${login}">@${login}</a>`;
const team = '<a class="user-mention notranslate" href="https://github.com/orgs/acme/teams/web">@acme/web</a>';

describe('markMentions', () => {
  it.each([
    ['the signed-in user', user('mockuser'), 'mockuser', 'self'],
    ['the signed-in user in another letter case', user('MockUser'), 'mockuser', 'self'],
    ['another user', user('alice-dev'), 'mockuser', 'other'],
    ['a team', team, 'mockuser', 'other'],
    ['a user while the session has no login', user('mockuser'), null, 'other'],
  ])('should mark a mention of %s', (_name, html, login, expected) => {
    const doc = new DOMParser().parseFromString(markMentions(`<p>${html}</p>`, login), 'text/html');
    const mention = doc.querySelector<HTMLSpanElement>('span[data-mention]');

    expect(mention?.dataset.mention).toBe(expected);
    expect(mention?.textContent).toMatch(/^@/);
    expect(doc.querySelector('a.user-mention')).toBeNull();
  });

  it('should mark every mention in one body', () => {
    const doc = new DOMParser().parseFromString(markMentions(`<p>${user('mockuser')} ${user('bob')} ${team}</p>`, 'mockuser'), 'text/html');

    expect([...doc.querySelectorAll<HTMLSpanElement>('span[data-mention]')].map((mention) => mention.dataset.mention)).toEqual(['self', 'other', 'other']);
  });

  it('should leave ordinary links and bodies without mentions untouched', () => {
    const html = '<p><a href="https://github.com/mockuser">profile</a></p>';

    expect(markMentions(html, 'mockuser')).toBe(html);
    const doc = new DOMParser().parseFromString(markMentions(`${html}${user('x')}`, 'mockuser'), 'text/html');

    expect(doc.querySelector('a[href="https://github.com/mockuser"]')?.textContent).toBe('profile');
    expect(doc.querySelector('span[data-mention="other"]')?.textContent).toBe('@x');
  });
});
