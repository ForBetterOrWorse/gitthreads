import { parseCommand } from './control-client';

describe('parseCommand', () => {
  it.each([
    [[], '/__mock/tick', { kind: 'new' }],
    [['mention'], '/__mock/tick', { kind: 'mention' }],
    [['mention', 'otheruser'], '/__mock/tick', { kind: 'mention', account: 'otheruser' }],
    [['offline'], '/__mock/offline', { on: true }],
    [['online'], '/__mock/offline', { on: false }],
    [['scenario', 'slow'], '/__mock/scenario', { name: 'slow' }],
    [['device-flow', 'deny'], '/__mock/device-flow', { outcome: 'deny' }],
    [['device-flow', 'approve', 'mainuser'], '/__mock/device-flow', { outcome: 'approve', account: 'mainuser' }],
    [['oauth-lifetime', '120'], '/__mock/oauth-lifetime', { seconds: 120 }],
    [['oauth-expire'], '/__mock/oauth-expire', undefined],
    [['reset'], '/__mock/reset', undefined],
  ])('should parse %j', (args, path, body) => {
    expect(parseCommand(args)).toEqual({ path, body });
  });

  it.each([[['bogus']], [['offline', 'extra']], [['scenario']], [['device-flow']], [['device-flow', 'deny', 'mainuser', 'extra']], [['mention', 'nobody']], [['mention', 'mainuser', 'extra']], [['oauth-lifetime']], [['oauth-expire', 'now']]])(
    'should reject %j',
    (args) => {
      expect(parseCommand(args)).toBeNull();
    }
  );
});
