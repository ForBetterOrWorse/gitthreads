import { errorType, parseStack } from './report-error';

const WEBKIT_STACK = ['canaryRender@tauri://localhost/assets/index-Bx3k9.js:1:48213', 'tauri://localhost/assets/vendor_react-D1.js:2:120', 'canaryHelper@https://canary.example/assets/index-Bx3k9.js:3:4', 'forEach@[native code]', ''].join('\n');

const CHROMIUM_STACK = [
  'TypeError: Cannot read canary of tauri://localhost/assets/canary.js:9:9',
  'second line of the canary message',
  '    at canaryRender (http://tauri.localhost/assets/index-Bx3k9.js:1:48213)',
  '    at http://tauri.localhost/assets/vendor_react-D1.js:2:120',
  '    at async canaryHelper (https://canary.example/assets/index-Bx3k9.js:3:4)',
  '    at http://localhost:1420/src/canary.tsx:5:6',
].join('\n');

const APP_FRAMES = [
  { asset: 'index-Bx3k9.js', line: 1, column: 48213 },
  { asset: 'vendor_react-D1.js', line: 2, column: 120 },
];

describe('parseStack', () => {
  it.each([
    ['WebKit', WEBKIT_STACK, 2],
    ['Chromium', CHROMIUM_STACK, 2],
  ])('should keep only app frame positions from a %s stack', (_, stack, externalFrames) => {
    const parsed = parseStack(stack);
    expect(parsed).toEqual({ frames: APP_FRAMES, externalFrames });
    expect(JSON.stringify(parsed)).not.toContain('canary');
  });

  it('should keep at most 20 frames', () => {
    const stack = Array.from({ length: 25 }, (_, line) => `f@tauri://localhost/assets/index-A.js:${line + 1}:1`).join('\n');
    expect(parseStack(stack).frames).toHaveLength(20);
  });
});

describe('errorType', () => {
  class CanaryError extends Error {
    name = 'CanaryError';
  }

  it.each([
    [new TypeError('canary'), 'TypeError'],
    [new Error('canary'), 'Error'],
    [new RangeError('canary'), 'RangeError'],
    [new DOMException('canary', 'AbortError'), 'DOMException'],
    [new CanaryError('canary'), 'Other'],
    ['canary', 'NonError'],
    [{ name: 'TypeError' }, 'NonError'],
  ])('should name %o as %s', (value, expected) => {
    expect(errorType(value)).toBe(expected);
  });
});
