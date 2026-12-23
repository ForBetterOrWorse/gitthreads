import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../../ipc/bindings/Session';
import type { SyncStatus } from '../../ipc/bindings/SyncStatus';
import { setAnnouncer } from '../live-region/announce';
import type { QueueFailing } from '../../ipc/bindings/QueueFailing';
import { useQueueFailingStore } from '../../store/queue-failing-store';
import { useSessionStore } from '../../store/session-store';
import { useGithubStatusStore } from '../../store/github-status-store';
import { useViewStore } from '../../store/view-store';
import { useSyncStore } from '../../store/sync-store';
import type { GithubStatus } from '../../ipc/bindings/GithubStatus';
import type { Incident } from '../../ipc/bindings/Incident';
import { NO_EXPIRY_DISMISSED_KEY } from '../../store/storage-keys';
import { AppBanners } from './app-banners';
import { SyncControl } from './sync-control';
import { formatTime } from './format-time';
import { setReportedOnline } from '../../test/reported-connection';
import { RECONNECT_WAIT_MS } from '../../hooks/use-offline-cause';

const NOW = new Date('2026-06-01T12:00:00Z');
const inDays = (days: number) => new Date(NOW.getTime() + days * 24 * 60 * 60 * 1000).toISOString();

const session: Session = { status: 'signedIn', account: null, authMethod: 'pat', tokenExpiresAt: inDays(60), mockMode: false };
const sync = (state: 'idle' | 'offline'): SyncStatus => ({ state, lastUpdatedAt: null, firstSyncLeft: null });

const OFFLINE = /You're offline/;
const RATE_LIMITED = /rate limit was reached/;
const EXPIRING = /Your GitHub token expires on/;
const EXPIRED = /Your GitHub token expired on/;
const NO_EXPIRY = /Your GitHub token never expires/;

describe('AppBanners', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    localStorage.clear();
    useSessionStore.setState({ signOutError: null });
    useSyncStore.setState({ rateLimitResumeAt: null, syncStatus: null, lastFailure: null });
    useQueueFailingStore.setState({ failing: null, dismissed: false });
    useGithubStatusStore.setState({ check: null });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each([
    { name: 'a healthy session', session, sync: sync('idle'), shown: [] },
    { name: 'offline', session, sync: sync('offline'), shown: [OFFLINE] },
    { name: 'rate limited', session, sync: sync('idle'), hold: inDays(0.01), shown: [RATE_LIMITED] },
    { name: 'a rate limit that has passed', session, sync: sync('idle'), hold: inDays(-0.01), shown: [] },
    { name: 'offline while rate limited', session, sync: sync('offline'), hold: inDays(0.01), shown: [OFFLINE] },
    { name: 'a token expiring in 6 days', session: { ...session, tokenExpiresAt: inDays(6) }, sync: sync('idle'), shown: [EXPIRING] },
    { name: 'a token that expired yesterday', session: { ...session, tokenExpiresAt: inDays(-1) }, sync: sync('idle'), shown: [EXPIRED] },
    { name: 'a token expiring in 8 days', session: { ...session, tokenExpiresAt: inDays(8) }, sync: sync('idle'), shown: [] },
    { name: 'a token without an expiration', session: { ...session, tokenExpiresAt: null }, sync: sync('idle'), shown: [NO_EXPIRY] },
    { name: 'a signed-out session without an expiration', session: { ...session, status: 'signedOut' as const, tokenExpiresAt: null }, sync: sync('idle'), shown: [] },
    { name: 'a GitHub sign-in, which has no token expiry', session: { ...session, authMethod: 'oauth' as const, tokenExpiresAt: null }, sync: sync('idle'), shown: [] },
    { name: 'a GitHub sign-in with a stale expiry value', session: { ...session, authMethod: 'oauth' as const, tokenExpiresAt: inDays(1) }, sync: sync('idle'), shown: [] },
    { name: 'offline with an expiring token', session: { ...session, tokenExpiresAt: inDays(3) }, sync: sync('offline'), shown: [OFFLINE, EXPIRING] },
  ])('should show only the matching banners for $name', ({ session: current, sync: status, hold, shown }) => {
    setReportedOnline(false);
    useSyncStore.setState({ rateLimitResumeAt: hold ?? null });
    useSyncStore.setState({ syncStatus: status });
    render(<AppBanners session={current} onBannerDismissed={() => {}} />);

    const visible = [OFFLINE, RATE_LIMITED, EXPIRING, EXPIRED, NO_EXPIRY].filter((text) => screen.queryByText(text) !== null);

    expect(visible).toEqual(shown);
  });

  describe("the computer's report of its connection", () => {
    const announcer = vi.fn();
    const UNREACHABLE = "Can't reach GitHub. GitThreads will keep trying. If this continues, check your VPN, firewall, or Wi-Fi sign-in page.";
    const NO_INTERNET = "You're offline. Check your internet connection. GitThreads will update your inbox when you're back online.";
    const reports = {
      online: { online: true, banner: UNREACHABLE, reason: "Can't reach GitHub", exit: 'Connected to GitHub.' },
      offline: { online: false, banner: NO_INTERNET, reason: 'Unavailable offline', exit: 'Back online.' },
    };

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      vi.setSystemTime(NOW);
    });

    function showWithRefresh() {
      setAnnouncer(announcer);
      announcer.mockClear();
      useSyncStore.setState({ syncStatus: sync('idle') });
      render(
        <>
          <AppBanners session={session} onBannerDismissed={() => {}} />
          <SyncControl refreshRef={createRef()} />
        </>
      );
      return screen.getByRole('button', { name: 'Refresh' });
    }

    function changeReport(online: boolean) {
      setReportedOnline(online);
      act(() => {
        window.dispatchEvent(new Event(online ? 'online' : 'offline'));
      });
    }

    it.each([
      { from: reports.offline, to: reports.online },
      { from: reports.online, to: reports.offline },
    ])('should change the banner and the button reason together, announcing the outage once, when the report turns to online=$to.online', ({ from, to }) => {
      setReportedOnline(from.online);
      const refresh = showWithRefresh();
      act(() => useSyncStore.setState({ syncStatus: sync('offline') }));
      expect(screen.getByText(from.banner)).toBeInTheDocument();
      expect(refresh).toHaveAccessibleDescription(from.reason);
      expect(refresh).toHaveAttribute('aria-disabled', 'true');

      changeReport(to.online);
      act(() => vi.advanceTimersByTime(RECONNECT_WAIT_MS));

      expect(screen.getByText(to.banner)).toBeInTheDocument();
      expect(screen.queryByText(from.banner)).toBeNull();
      expect(refresh).toHaveAccessibleDescription(to.reason);
      expect(refresh).toHaveAttribute('aria-disabled', 'true');
      expect(announcer).toHaveBeenCalledExactlyOnceWith(from.banner);

      act(() => useSyncStore.setState({ syncStatus: sync('idle') }));

      expect(announcer).toHaveBeenLastCalledWith(to.exit);
      expect(announcer).toHaveBeenCalledTimes(2);
    });

    it('should keep the offline text while the sync that follows a reconnect runs', () => {
      setReportedOnline(false);
      showWithRefresh();
      act(() => useSyncStore.setState({ syncStatus: sync('offline') }));

      changeReport(true);
      act(() => vi.advanceTimersByTime(RECONNECT_WAIT_MS - 1));

      expect(screen.getByText(NO_INTERNET)).toBeInTheDocument();

      act(() => useSyncStore.setState({ syncStatus: sync('idle') }));

      expect(announcer.mock.calls).toEqual([[NO_INTERNET], ['Back online.']]);
    });

    it('should show no banner and block nothing on the report alone', () => {
      const refresh = showWithRefresh();

      changeReport(false);

      expect(screen.queryByText(NO_INTERNET)).toBeNull();
      expect(refresh).toHaveAttribute('aria-disabled', 'false');
      expect(announcer).not.toHaveBeenCalled();
    });
  });

  describe('first sync', () => {
    const FIRST_SYNC = /Loading your inbox from GitHub/;
    const announcer = vi.fn();
    const props = { session, onBannerDismissed: () => {} };
    const syncing = (lastUpdatedAt: string | null): SyncStatus => ({ state: 'syncing', lastUpdatedAt, firstSyncLeft: null });
    const loading = (state: 'syncing' | 'idle', firstSyncLeft: number): SyncStatus => ({ state, lastUpdatedAt: null, firstSyncLeft });
    const loaded: SyncStatus = { state: 'idle', lastUpdatedAt: '2026-06-01T12:00:00Z', firstSyncLeft: null };

    const showAfterDelay = () => act(() => vi.advanceTimersByTime(1000));

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      vi.setSystemTime(NOW);
      announcer.mockClear();
      setAnnouncer(announcer);
    });

    afterEach(() => {
      setAnnouncer(null);
    });

    it('should show the banner and announce its text during the first sync', () => {
      useSyncStore.setState({ syncStatus: loading('syncing', 0) });
      render(<AppBanners {...props} />);
      showAfterDelay();

      expect(screen.getByText(FIRST_SYNC)).toBeInTheDocument();
      expect(announcer).toHaveBeenCalledExactlyOnceWith('Loading your inbox from GitHub. This can take a few minutes.');
    });

    it('should keep the banner between checks and update its count without announcing it again', () => {
      useSyncStore.setState({ syncStatus: loading('idle', 1601) });
      render(<AppBanners {...props} />);
      showAfterDelay();
      expect(announcer).toHaveBeenCalledExactlyOnceWith('Loading your inbox from GitHub. Notifications left: 1,601.');

      act(() => useSyncStore.setState({ syncStatus: loading('syncing', 1200) }));

      expect(screen.getByText('Loading your inbox from GitHub. Notifications left: 1,200.')).toBeInTheDocument();
      expect(announcer).toHaveBeenCalledOnce();
    });

    it('should announce Inbox loaded when the first sync ends', () => {
      useSyncStore.setState({ syncStatus: loading('idle', 1601) });
      render(<AppBanners {...props} />);
      showAfterDelay();
      announcer.mockClear();

      act(() => useSyncStore.setState({ syncStatus: loaded }));

      expect(announcer).toHaveBeenCalledExactlyOnceWith('Inbox loaded');
    });

    it('should show no banner and announce nothing when the first sync ends within a second', () => {
      useSyncStore.setState({ syncStatus: loading('syncing', 0) });
      render(<AppBanners {...props} />);
      act(() => vi.advanceTimersByTime(500));
      act(() => useSyncStore.setState({ syncStatus: loaded }));
      showAfterDelay();

      expect(screen.queryByText(FIRST_SYNC)).not.toBeInTheDocument();
      expect(announcer).not.toHaveBeenCalled();
    });

    it('should show no banner and announce nothing during a regular sync', () => {
      useSyncStore.setState({ syncStatus: sync('idle') });
      render(<AppBanners {...props} />);
      announcer.mockClear();
      act(() => useSyncStore.setState({ syncStatus: syncing('2026-06-01T12:00:00Z') }));
      act(() => useSyncStore.setState({ syncStatus: { state: 'idle', lastUpdatedAt: '2026-06-01T12:01:00Z', firstSyncLeft: null } }));

      expect(screen.queryByText(FIRST_SYNC)).not.toBeInTheDocument();
      expect(announcer).not.toHaveBeenCalled();
    });

    it('should announce nothing when the app launches after a sync completed', () => {
      useSyncStore.setState({ syncStatus: { state: 'idle', lastUpdatedAt: '2026-06-01T12:00:00Z', firstSyncLeft: null } });
      render(<AppBanners {...props} />);

      expect(announcer).not.toHaveBeenCalled();
    });

    it('should leave the offline banner to announce when the first sync ends offline', () => {
      setReportedOnline(false);
      useSyncStore.setState({ syncStatus: loading('syncing', 1601) });
      render(<AppBanners {...props} />);
      showAfterDelay();
      announcer.mockClear();

      act(() => useSyncStore.setState({ syncStatus: { state: 'offline', lastUpdatedAt: null, firstSyncLeft: 1601 } }));

      expect(announcer).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(OFFLINE));
    });
  });

  describe('sync failures', () => {
    const props = { session, onBannerDismissed: () => {} };
    const LAST_UPDATED = '2026-06-01T11:00:00Z';
    const status = (state: SyncStatus['state'], lastUpdatedAt: string | null = LAST_UPDATED): SyncStatus => {
      if (state === 'failing') {
        return { state, retryAt: '2026-06-01T15:42:00Z', lastUpdatedAt, firstSyncLeft: null };
      }
      return { state, lastUpdatedAt, firstSyncLeft: null } as SyncStatus;
    };
    const setStatus = (next: SyncStatus) => act(() => useSyncStore.getState().setSyncStatus(next));

    it('should say when GitThreads will try again in the failing banner', () => {
      useSyncStore.getState().setSyncStatus(status('failing'));
      render(<AppBanners {...props} />);

      expect(screen.getByText(`Couldn't update your inbox. You don't need to do anything. GitThreads will try again at ${formatTime('2026-06-01T15:42:00Z')}.`)).toBeInTheDocument();
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
    });

    it.each([
      ['an inbox on screen', LAST_UPDATED, 'warning'],
      ['no inbox yet', null, 'critical'],
    ])('should color the sign-in banner by what is on screen: %s', (_name, lastUpdatedAt, variant) => {
      useSyncStore.getState().setSyncStatus(status('signInUnreadable', lastUpdatedAt));
      render(<AppBanners {...props} />);

      expect(screen.getByRole('region', { name: "Couldn't read your GitHub sign-in" })).toHaveAttribute('data-variant', variant);
    });

    it.each([
      ['failing', /GitThreads will try again at/],
      ['signInUnreadable', /Press Try again/],
    ] as const)('should keep the %s banner while a retry runs and clear it on a good sync', (state, text) => {
      useSyncStore.getState().setSyncStatus(status('idle'));
      render(<AppBanners {...props} />);
      setStatus(status(state));
      expect(screen.getByText(text)).toBeInTheDocument();

      setStatus(status('syncing'));
      expect(screen.getByText(text)).toBeInTheDocument();

      // The slot keeps a leaving banner mounted until its exit animation ends. jsdom plays none, and React there listens for the prefixed event name.
      // eslint-disable-next-line testing-library/no-node-access -- the slot has no role, and its animation end is the only way out
      const slot = screen.getByText(text).closest('[data-component="Banner"]')?.parentElement?.parentElement as HTMLElement;
      setStatus(status('idle'));
      fireEvent(slot, new Event('webkitAnimationEnd', { bubbles: true }));
      expect(screen.queryByText(text)).not.toBeInTheDocument();
    });

    it('should announce a failure once when it appears and not when only the time changes', () => {
      const announcer = vi.fn();
      setAnnouncer(announcer);
      useSyncStore.getState().setSyncStatus(status('idle'));
      render(<AppBanners {...props} />);

      setStatus(status('failing'));
      setStatus({ state: 'failing', retryAt: '2026-06-01T16:00:00Z', lastUpdatedAt: LAST_UPDATED, firstSyncLeft: null });
      setAnnouncer(null);

      expect(announcer).toHaveBeenCalledExactlyOnceWith(`Couldn't update your inbox. You don't need to do anything. GitThreads will try again at ${formatTime('2026-06-01T15:42:00Z')}.`);
    });
  });

  describe('GitHub outage', () => {
    const props = { session, onBannerDismissed: () => {} };
    const RETRY_AT = '2026-06-01T15:42:00Z';
    const OUTAGE = /GitHub reports an outage in/;
    const INCIDENT = /Couldn't update your inbox because GitHub has an incident\./;
    const incident: Incident = { id: 'abc', name: 'Elevated errors', stage: 'investigating', impact: 'partialOutage', updates: [] };
    const setStatus = (appOutage: string[], incidents: Incident[] = []) => {
      const status: GithubStatus = { overall: 'partialOutage', services: [], incidents, appOutage };
      act(() => useGithubStatusStore.setState({ check: { status, checkedAt: NOW.toISOString(), stale: false } }));
    };
    const setSync = (next: SyncStatus) => act(() => useSyncStore.getState().setSyncStatus(next));
    const failing: SyncStatus = { state: 'failing', retryAt: RETRY_AT, lastUpdatedAt: '2026-06-01T11:00:00Z', firstSyncLeft: null };

    it('should show one banner with the retry time when the sync fails during an outage', () => {
      setStatus(['Pull Requests'], [incident]);
      setSync(failing);
      render(<AppBanners {...props} />);

      expect(screen.getAllByRole('region')).toHaveLength(1);
      expect(screen.getByText(`Couldn't update your inbox because GitHub has an outage in Pull Requests. GitThreads will try again at ${formatTime(RETRY_AT)}.`)).toBeInTheDocument();
    });

    it('should name the incident in the failing banner when no app service is down', async () => {
      setStatus([], [incident]);
      setSync(failing);
      render(<AppBanners {...props} />);

      expect(screen.getByText(INCIDENT)).toBeInTheDocument();
      expect(screen.queryByText(OUTAGE)).not.toBeInTheDocument();
      await userEvent.click(screen.getAllByRole('button', { name: 'View GitHub status' })[0]);
      expect(useViewStore.getState().screen).toBe('status');
    });

    it('should show no outage banner while offline', () => {
      setStatus(['Pull Requests']);
      setSync({ state: 'offline', lastUpdatedAt: null, firstSyncLeft: null });
      render(<AppBanners {...props} />);

      expect(screen.queryByText(OUTAGE)).not.toBeInTheDocument();
    });

    it('should bring back a dismissed outage banner when another service joins the outage', async () => {
      setStatus(['Pull Requests']);
      setSync(sync('idle'));
      render(<AppBanners {...props} />);

      await userEvent.click(screen.getByRole('button', { name: 'Dismiss banner' }));
      // The slot keeps a leaving banner mounted until its exit animation ends, which jsdom never plays.
      // eslint-disable-next-line testing-library/no-node-access -- the slot has no role, and its animation end is the only way out
      const slot = screen.getByText(OUTAGE).closest('[data-component="Banner"]')?.parentElement?.parentElement as HTMLElement;
      fireEvent(slot, new Event('webkitAnimationEnd', { bubbles: true }));
      setStatus(['Pull Requests']);
      expect(screen.queryByText(OUTAGE)).not.toBeInTheDocument();

      setStatus(['Pull Requests', 'Issues']);
      expect(screen.getByText(/GitHub reports an outage in Pull Requests and Issues/)).toBeInTheDocument();
    });
  });

  it('should show the formatted resume time in the rate limited banner', () => {
    useSyncStore.setState({ rateLimitResumeAt: '2026-06-01T15:30:00Z' });
    useSyncStore.setState({ syncStatus: sync('idle') });
    render(<AppBanners session={session} onBannerDismissed={() => {}} />);

    expect(screen.getByText(`GitHub's rate limit was reached. You don't need to do anything. GitThreads will try again at ${formatTime('2026-06-01T15:30:00Z')}.`)).toBeInTheDocument();
  });

  it('should only offer Replace token when a handler is given', () => {
    const expiring = { ...session, tokenExpiresAt: inDays(3) };
    useSyncStore.setState({ syncStatus: sync('idle') });
    const { rerender } = render(<AppBanners session={expiring} onBannerDismissed={() => {}} />);
    expect(screen.queryAllByRole('button', { name: 'Replace token' })).toHaveLength(0);

    rerender(<AppBanners session={expiring} onReplaceToken={() => {}} onBannerDismissed={() => {}} />);

    expect(screen.getAllByRole('button', { name: 'Replace token' })[0]).toBeInTheDocument();
  });

  it('should keep the no-expiration banner hidden after it is dismissed, including after a remount', async () => {
    const user = userEvent.setup();
    const onDismissed = vi.fn();
    const noExpiry = { ...session, tokenExpiresAt: null };
    useSyncStore.setState({ syncStatus: sync('idle') });
    const view = render(<AppBanners session={noExpiry} onBannerDismissed={onDismissed} />);

    await user.click(screen.getByRole('button', { name: 'Dismiss banner' }));
    view.unmount();
    useSyncStore.setState({ syncStatus: sync('idle') });
    render(<AppBanners session={noExpiry} onBannerDismissed={onDismissed} />);

    expect(onDismissed).toHaveBeenCalledOnce();
    expect(screen.queryByText(NO_EXPIRY)).not.toBeInTheDocument();
  });

  it('should show the no-expiration banner again after the token is replaced', async () => {
    const user = userEvent.setup();
    const noExpiry = { ...session, tokenExpiresAt: null };
    useSyncStore.setState({ syncStatus: sync('idle') });
    const { rerender } = render(<AppBanners session={noExpiry} onBannerDismissed={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'Dismiss banner' }));

    localStorage.removeItem(NO_EXPIRY_DISMISSED_KEY);
    rerender(<AppBanners session={{ ...noExpiry }} onBannerDismissed={() => {}} />);

    expect(screen.getByText(NO_EXPIRY)).toBeInTheDocument();
  });

  it('should show the no-expiration banner when storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });

    useSyncStore.setState({ syncStatus: sync('idle') });
    render(<AppBanners session={{ ...session, tokenExpiresAt: null }} onBannerDismissed={() => {}} />);

    expect(screen.getByText(NO_EXPIRY)).toBeInTheDocument();
  });

  describe('queued changes that keep failing', () => {
    const FIRST = '2026-06-01T15:42:00Z';
    const SECOND = '2026-06-01T15:47:00Z';
    const failing = (retryAt: string): QueueFailing => ({ kinds: ['done'], autoDone: false, retryAt });
    const NOTHING: QueueFailing = { kinds: [], autoDone: false, retryAt: SECOND };
    const text = (retryAt: string) => `Couldn't mark threads as done. You don't need to do anything. GitThreads will try again at ${formatTime(retryAt)}.`;
    const announcer = vi.fn();
    const props = { session, onBannerDismissed: () => {} };

    beforeEach(() => {
      announcer.mockClear();
      setAnnouncer(announcer);
      useSyncStore.setState({ syncStatus: sync('idle') });
    });

    afterEach(() => {
      setAnnouncer(null);
    });

    it('should show the notice with the next sync time', () => {
      useQueueFailingStore.setState({ failing: failing(FIRST) });
      render(<AppBanners {...props} />);

      expect(screen.getByText(text(FIRST))).toBeInTheDocument();
    });

    it.each<[string, SyncStatus, string | null]>([
      ['offline', sync('offline'), null],
      ['rate limited', sync('idle'), inDays(0.01)],
      ['a failing sync', { state: 'failing', retryAt: SECOND, lastUpdatedAt: null, firstSyncLeft: null }, null],
      ['an unreadable sign-in', { state: 'signInUnreadable', lastUpdatedAt: null, firstSyncLeft: null }, null],
    ])('should stay hidden while %s', (_name, status, hold) => {
      useSyncStore.setState({ syncStatus: status, rateLimitResumeAt: hold });
      useQueueFailingStore.setState({ failing: failing(FIRST) });
      const { rerender } = render(<AppBanners {...props} />);

      expect(screen.queryByText(text(FIRST))).not.toBeInTheDocument();

      act(() => useSyncStore.setState({ syncStatus: sync('idle'), rateLimitResumeAt: null }));
      rerender(<AppBanners {...props} />);
      expect(screen.getByText(text(FIRST))).toBeInTheDocument();
    });

    it('should go when nothing is failing', () => {
      useQueueFailingStore.setState({ failing: failing(FIRST) });
      const { container } = render(<AppBanners {...props} />);

      act(() => useQueueFailingStore.getState().setFailing(NOTHING));

      // The slot keeps the banner mounted while it animates out, and marks it as leaving.
      // eslint-disable-next-line testing-library/no-node-access
      const slot = Array.from(container.children).find((child) => child.textContent?.includes(text(FIRST)));
      expect(slot?.className).toContain('exit');
    });

    it('should stay dismissed across a new retry time and show again after it clears and fails again', async () => {
      vi.useRealTimers();
      const user = userEvent.setup();
      useQueueFailingStore.setState({ failing: failing(FIRST) });
      render(<AppBanners {...props} />);
      await user.click(screen.getByRole('button', { name: 'Dismiss banner' }));

      act(() => useQueueFailingStore.getState().setFailing(failing(SECOND)));
      expect(screen.queryByText(text(SECOND))).not.toBeInTheDocument();

      act(() => useQueueFailingStore.getState().setFailing(NOTHING));
      act(() => useQueueFailingStore.getState().setFailing(failing(SECOND)));
      expect(screen.getByText(text(SECOND))).toBeInTheDocument();
    });

    it('should announce the notice once, and not again when the retry time moves', () => {
      render(<AppBanners {...props} />);

      act(() => useQueueFailingStore.getState().setFailing(failing(FIRST)));
      act(() => useQueueFailingStore.getState().setFailing(failing(SECOND)));

      expect(announcer).toHaveBeenCalledTimes(1);
      expect(announcer).toHaveBeenCalledWith(text(FIRST));
    });
  });
});
