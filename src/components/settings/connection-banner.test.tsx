import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useSyncStore } from '../../store/sync-store';
import { ConnectionBanner } from './connection-banner';
import { setReportedOnline } from '../../test/reported-connection';

describe('ConnectionBanner', () => {
  beforeEach(() => {
    useSyncStore.setState({ syncStatus: null });
  });

  it('should say the app is offline and which settings wait', () => {
    setReportedOnline(false);
    useSyncStore.setState({ syncStatus: { state: 'offline', lastUpdatedAt: null, firstSyncLeft: null } });
    render(<ConnectionBanner />);

    expect(screen.getByText(/You're offline\. Check your internet connection\. Some actions on this page need GitHub/)).toBeInTheDocument();
  });

  it('should show nothing while GitHub is reachable', () => {
    useSyncStore.setState({ syncStatus: { state: 'idle', lastUpdatedAt: null, firstSyncLeft: null } });
    const { container } = render(<ConnectionBanner />);

    expect(container).toBeEmptyDOMElement();
  });
});
