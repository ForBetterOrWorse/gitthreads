import { mockAvatarUrl } from './avatar';

const LOGINS = ['alice', 'bob-codes', 'carol', 'dave-ops', 'erin-ui', 'frank', 'otheruser', 'acme-labs'];

function decode(url: string): string {
  return decodeURIComponent(url.replace('data:image/svg+xml,', ''));
}

describe('mockAvatarUrl', () => {
  it('should return the same image for the same login', () => {
    expect(mockAvatarUrl('dave-ops')).toBe(mockAvatarUrl('dave-ops'));
  });

  it('should keep generated avatar colors below 46% saturation', () => {
    for (const login of LOGINS) {
      const [, saturation] = decode(mockAvatarUrl(login)).match(/<g fill="hsl\(\d+,(\d+)%,\d+%\)">/) ?? [];
      expect(Number(saturation)).toBeLessThanOrEqual(45);
    }
  });
});
