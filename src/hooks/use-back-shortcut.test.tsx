import { platform } from '@tauri-apps/plugin-os';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useBackShortcut } from './use-back-shortcut';

function Harness({ onBack }: { onBack?: () => void }) {
  useBackShortcut(onBack);
  return (
    <>
      <button type="button">Page</button>
      <input aria-label="Text" />
      <div role="dialog" aria-label="Dialog">
        <button type="button">Dialog action</button>
      </div>
    </>
  );
}

describe('useBackShortcut', () => {
  it.each([
    ['macos', { metaKey: true }],
    ['windows', { altKey: true }],
    ['linux', { altKey: true }],
  ] as const)('should go back with the browser shortcut on %s', (os, modifiers) => {
    vi.mocked(platform).mockReturnValue(os);
    const onBack = vi.fn();
    render(<Harness onBack={onBack} />);

    expect(fireEvent.keyDown(screen.getByRole('button', { name: 'Page' }), { key: 'ArrowLeft', ...modifiers })).toBe(false);
    expect(onBack).toHaveBeenCalledOnce();
  });

  it('should leave text editing, dialogs, and other key combinations alone', () => {
    vi.mocked(platform).mockReturnValue('macos');
    const onBack = vi.fn();
    render(<Harness onBack={onBack} />);

    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Text' }), { key: 'ArrowLeft', metaKey: true });
    fireEvent.keyDown(screen.getByRole('button', { name: 'Dialog action' }), { key: 'ArrowLeft', metaKey: true });
    fireEvent.keyDown(screen.getByRole('button', { name: 'Page' }), { key: 'ArrowLeft', altKey: true });
    fireEvent.keyDown(screen.getByRole('button', { name: 'Page' }), { key: 'ArrowLeft', metaKey: true, shiftKey: true });

    expect(onBack).not.toHaveBeenCalled();
  });
});
