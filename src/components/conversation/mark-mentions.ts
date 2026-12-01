/**
 * Replaces each @mention anchor in GitHub's rendered `bodyHtml` with styled plain text: `self` for the signed-in user,
 * `other` for any other user or a team. GitHub gives every mention the `user-mention` class. The marker is added after
 * sanitizing, so the Rust sanitizer never sees it.
 */
export function markMentions(html: string, login: string | null): string {
  if (!html.includes('user-mention')) {
    return html;
  }
  const doc = new DOMParser().parseFromString(html, 'text/html');
  for (const anchor of doc.querySelectorAll<HTMLAnchorElement>('a.user-mention')) {
    const [first, second] = anchor.pathname.split('/').filter(Boolean);
    const isTeam = first === 'orgs';
    const isSelf = !isTeam && login !== null && second === undefined && first?.toLowerCase() === login.toLowerCase();
    const mention = doc.createElement('span');
    mention.dataset.mention = isSelf ? 'self' : 'other';
    mention.append(...Array.from(anchor.childNodes));
    anchor.replaceWith(mention);
  }
  return doc.body.innerHTML;
}
