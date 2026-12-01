import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useViewStore } from '../../store/view-store';
import { setAnnouncer } from '../live-region/announce';
import { LinkFailureBanner } from './link-failure-banner';

describe('LinkFailureBanner', () => {
  const messages: string[] = [];

  beforeEach(() => {
    messages.length = 0;
    setAnnouncer((message) => messages.push(message));
    useViewStore.setState({ linkFailure: null });
  });

  afterEach(() => {
    setAnnouncer(null);
  });

  it('should show nothing without a link failure', () => {
    render(<LinkFailureBanner />);

    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });

  it('should show the link to copy, announce it, and leave focus where it was', async () => {
    const user = userEvent.setup();
    render(
      <>
        <button>Elsewhere</button>
        <LinkFailureBanner />
      </>
    );
    await user.click(screen.getByRole('button', { name: 'Elsewhere' }));

    useViewStore.getState().setLinkFailure({ address: 'https://github.com/acme/frontend/pull/42' });

    expect(await screen.findByRole('region', { name: "Couldn't open the link." })).toBeInTheDocument();
    expect(screen.getByTestId('fallback-link')).toHaveTextContent('https://github.com/acme/frontend/pull/42');
    expect(messages).toContain("Couldn't open the link. Copy this link and paste it into your browser.");
    expect(screen.getByRole('button', { name: 'Elsewhere' })).toHaveFocus();
  });

  it('should copy the link', async () => {
    const user = userEvent.setup();
    render(<LinkFailureBanner />);
    useViewStore.getState().setLinkFailure({ address: 'https://example.com/docs' });

    await user.click(await screen.findByRole('button', { name: 'Copy link' }));

    expect(await navigator.clipboard.readText()).toBe('https://example.com/docs');
  });

  it('should show only the title when the address is unknown', async () => {
    render(<LinkFailureBanner />);

    useViewStore.getState().setLinkFailure({ address: null });

    expect(await screen.findByRole('region', { name: "Couldn't open the link." })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy link' })).not.toBeInTheDocument();
    expect(messages).toContain("Couldn't open the link.");
  });

  it('should clear the failure when dismissed', async () => {
    const user = userEvent.setup();
    render(<LinkFailureBanner />);
    useViewStore.getState().setLinkFailure({ address: 'https://example.com/docs' });

    await user.click(await screen.findByRole('button', { name: 'Dismiss banner' }));

    expect(useViewStore.getState().linkFailure).toBeNull();
  });
});
