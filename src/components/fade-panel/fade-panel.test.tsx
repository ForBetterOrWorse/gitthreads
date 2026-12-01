import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FadePanel, FadeStack } from './fade-panel';

function Panels({ active, unmountWhenHidden }: { active: boolean; unmountWhenHidden?: boolean }) {
  return (
    <FadeStack>
      <FadePanel active={active} unmountWhenHidden={unmountWhenHidden}>
        <button type="button">Inside</button>
      </FadePanel>
    </FadeStack>
  );
}

describe('FadePanel', () => {
  it('should hide an inactive panel from the accessibility tree and keep it mounted', () => {
    const { rerender } = render(<Panels active />);
    expect(screen.getByRole('button', { name: 'Inside' })).toBeInTheDocument();

    rerender(<Panels active={false} />);

    expect(screen.queryByRole('button', { name: 'Inside' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Inside', hidden: true })).toBeInTheDocument();
  });

  it('should unmount the children after the fade-out when asked to', async () => {
    const { rerender } = render(<Panels active unmountWhenHidden />);

    rerender(<Panels active={false} unmountWhenHidden />);
    expect(screen.getByRole('button', { name: 'Inside', hidden: true })).toBeInTheDocument();

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Inside', hidden: true })).not.toBeInTheDocument());
  });

  it('should not mount the children until the panel first becomes active when unmounting', () => {
    const { rerender } = render(<Panels active={false} unmountWhenHidden />);
    expect(screen.queryByRole('button', { name: 'Inside', hidden: true })).not.toBeInTheDocument();

    rerender(<Panels active unmountWhenHidden />);

    expect(screen.getByRole('button', { name: 'Inside' })).toBeInTheDocument();
  });
});
