import { createMockState, isScenario } from './mock-state';

describe('createMockState', () => {
  it('should bump version and lastModified on touch', () => {
    let time = Date.parse('2026-11-16T07:00:00Z');
    const state = createMockState({ threadCount: 40, now: () => new Date(time) });
    const before = state.accounts.mainuser.version;

    time += 1000;
    state.touch('mainuser');

    expect(state.accounts.mainuser.version).toBe(before + 1);
    expect(state.accounts.mainuser.lastModified.toISOString()).toBe('2026-11-16T07:00:01.000Z');
  });

  it('should leave the other account alone on touch', () => {
    const state = createMockState({ threadCount: 40 });
    const before = state.accounts.otheruser.version;

    state.touch('mainuser');

    expect(state.accounts.otheruser.version).toBe(before);
  });

  it('should restore both inboxes and the scenario on reset and change both versions', () => {
    const state = createMockState({ seed: 3, threadCount: 40 });
    const original = structuredClone({ mainuser: state.accounts.mainuser.inbox, otheruser: state.accounts.otheruser.inbox });
    state.accounts.mainuser.inbox.threads.pop();
    state.accounts.otheruser.inbox.threads.pop();
    state.scenario = 'slow';
    const before = { mainuser: state.accounts.mainuser.version, otheruser: state.accounts.otheruser.version };

    state.reset();

    expect(state.accounts.mainuser.inbox).toEqual(original.mainuser);
    expect(state.accounts.otheruser.inbox).toEqual(original.otheruser);
    expect(state.scenario).toBe('none');
    expect(state.accounts.mainuser.version).toBeGreaterThan(before.mainuser);
    expect(state.accounts.otheruser.version).toBeGreaterThan(before.otheruser);
  });
});

describe('isScenario', () => {
  it.each([
    ['forbidden-repo', true],
    ['none', true],
    ['unknown', false],
    [42, false],
  ])('should return %s -> %s', (value, expected) => {
    expect(isScenario(value)).toBe(expected);
  });
});
