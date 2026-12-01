import { resolveKey } from './dev-keys';

describe('resolveKey', () => {
  it.each([
    [false, true, 'offline on'],
    [true, false, 'offline off'],
  ])('should flip offline from %s when o is pressed', (offline, on, log) => {
    expect(resolveKey('o', { offline })).toEqual({ kind: 'send', command: { path: '/__mock/offline', body: { on } }, log });
  });

  it.each([
    ['\u0003', 'quit'],
    ['?', 'help'],
    ['z', 'unknown'],
    ['\r', 'unknown'],
    ['nn', 'unknown'],
  ])('should map %j to %s', (key, kind) => {
    expect(resolveKey(key, { offline: false })).toEqual({ kind });
  });
});
