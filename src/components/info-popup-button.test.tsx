import { InfoIcon } from '@primer/octicons-react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { InfoPopupButton } from './info-popup-button';

describe('InfoPopupButton', () => {
  it('should move focus into the popup, then close on Escape and return focus to the button', async () => {
    render(<InfoPopupButton icon={InfoIcon} label="About" popupLabel="About Done" paragraphs={['Kept for 30 days.']} />);
    const button = screen.getByRole('button', { name: 'About' });
    await userEvent.click(button);
    const popup = await screen.findByRole('dialog', { name: 'About Done' });
    // eslint-disable-next-line testing-library/no-node-access -- the focused element is plain text, which no query finds by its focus.
    await waitFor(() => expect(popup).toContainElement(document.activeElement as HTMLElement | null));

    await userEvent.keyboard('{Escape}');

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(button).toHaveFocus();
  });
});
