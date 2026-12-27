import { beforeEach, describe, expect, it } from 'vitest';
import { useWhatsNewStore } from './whats-new-store';

const announcedVersion = () => useWhatsNewStore.getState().announcement?.version ?? null;

describe('useWhatsNewStore', () => {
  beforeEach(() => {
    localStorage.clear();
    useWhatsNewStore.setState({ announcement: null });
  });

  it.each([
    { launch: 'the first launch', versions: ['0.6.0'], announced: null },
    { launch: 'a launch of the same version', versions: ['0.6.0', '0.6.0'], announced: null },
    { launch: 'the first launch after an update', versions: ['0.5.1', '0.6.0'], announced: '0.6.0' },
  ])('should announce $announced on $launch', ({ versions, announced }) => {
    versions.forEach((version) => {
      useWhatsNewStore.setState({ announcement: null });
      useWhatsNewStore.getState().recordLaunch(version);
    });

    expect(announcedVersion()).toBe(announced);
  });

  it('should keep the announcement when the same launch is recorded twice', () => {
    useWhatsNewStore.getState().recordLaunch('0.5.1');
    useWhatsNewStore.getState().recordLaunch('0.6.0');
    useWhatsNewStore.getState().recordLaunch('0.6.0');

    expect(announcedVersion()).toBe('0.6.0');
  });
});
