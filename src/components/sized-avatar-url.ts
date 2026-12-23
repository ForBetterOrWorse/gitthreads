/** Twice the largest avatar shown, for high-density screens. One size for all means one download per person. */
const AVATAR_PIXELS = '80';

/** The address of a GitHub avatar at the size the app shows it. Any other address is returned as it is. */
export function sizedAvatarUrl(url: string): string {
  if (!url.startsWith('https://avatars.githubusercontent.com/')) {
    return url;
  }
  const sized = new URL(url);
  sized.searchParams.set('s', AVATAR_PIXELS);
  return sized.href;
}
