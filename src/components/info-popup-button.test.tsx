import { InfoIcon } from '@primer/octicons-react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { InfoPopupButton } from './info-popup-button';
import { LiveRegion } from './live-region/live-region';

const TEXT = 'Kept for 30 days.';

function renderPopupButton() {
  render(
    <>
      <InfoPopupButton icon={InfoIcon} label="About Done" paragraphs={[TEXT]} />
      <button type="button">Next</button>
      <LiveRegion />
    </>
  );
}

const infoButton = () => screen.getByRole('button', { name: 'About Done' });

/** The popup's own text, not the copy in the live region. */
const popupText = () => screen.queryByText(TEXT, { selector: 'p' });

describe('InfoPopupButton', () => {
  it.each(['{Enter}', ' '])('should keep focus on the button and announce the text when opened with "%s"', async (key) => {
    renderPopupButton();
    const button = infoButton();
    await userEvent.tab();

    await userEvent.keyboard(key);

    expect(popupText()).toBeInTheDocument();
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(button).toHaveAccessibleName('About Done');
    expect(await screen.findByText(TEXT, { selector: '[aria-live]' })).toBeInTheDocument();
  });

  it('should close on Tab and move focus to the next control', async () => {
    renderPopupButton();
    const button = infoButton();
    await userEvent.click(button);

    await userEvent.tab();

    expect(popupText()).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next' })).toHaveFocus();
  });

  it('should close on Escape and return focus to the button after a click on the text', async () => {
    renderPopupButton();
    const button = infoButton();
    await userEvent.click(button);
    await userEvent.click(popupText()!);
    expect(popupText()).toBeInTheDocument();

    await userEvent.keyboard('{Escape}');

    expect(popupText()).not.toBeInTheDocument();
    expect(button).toHaveFocus();
  });
});
