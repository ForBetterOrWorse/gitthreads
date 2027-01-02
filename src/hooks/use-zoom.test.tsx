import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { platform } from '@tauri-apps/plugin-os';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { usePreferencesStore, type ZoomLevel } from '../store/preferences-store';
import { installTauriMocks } from '../test/tauri-mocks';
import { MessageToast } from '../components/toast/message-toast';
import { useToastStore } from '../components/toast/toast-store';
import { useViewStore } from '../store/view-store';
import { useKeyboardShortcuts } from './use-keyboard-shortcuts';
import { useZoom } from './use-zoom';

const zoom = () => usePreferencesStore.getState().zoom;

describe('useZoom', () => {
  const applied: number[] = [];

  beforeEach(() => {
    applied.length = 0;
    vi.mocked(platform).mockReturnValue('macos');
    installTauriMocks({ set_zoom: ({ percent }) => void applied.push(percent) });
    usePreferencesStore.setState({ zoom: 100, singleKeyShortcuts: true, shortcutKeys: {} });
  });

  it.each<[string, ZoomLevel, KeyboardEventInit, ZoomLevel]>([
    ['Cmd and +', 110, { key: '+', metaKey: true, shiftKey: true }, 125],
    ['Cmd and =', 110, { key: '=', metaKey: true }, 125],
    ['Cmd and -', 110, { key: '-', metaKey: true }, 100],
    ['Cmd and 0', 150, { key: '0', metaKey: true }, 100],
    ['Cmd and + at the highest level', 150, { key: '=', metaKey: true }, 150],
    ['Cmd and - at the lowest level', 80, { key: '-', metaKey: true }, 80],
    ['- alone', 110, { key: '-' }, 110],
  ])('should handle %s', (_name, from, init, expected) => {
    usePreferencesStore.setState({ zoom: from });
    renderHook(() => useZoom());

    fireEvent.keyDown(document.body, init);

    expect(zoom()).toBe(expected);
  });

  it('should follow the keys the user chose', () => {
    usePreferencesStore.setState({ shortcutKeys: { zoomIn: 'Mod+J', resetZoom: null } });
    renderHook(() => useZoom());

    fireEvent.keyDown(document.body, { key: '=', metaKey: true });
    expect(zoom()).toBe(100);

    fireEvent.keyDown(document.body, { key: 'j', metaKey: true });
    expect(zoom()).toBe(110);

    fireEvent.keyDown(document.body, { key: '0', metaKey: true });
    expect(zoom()).toBe(110);
  });

  it('should zoom once per press in Settings for keys with and without Cmd, and leave typing alone', () => {
    useViewStore.setState({ screen: 'settings' });
    usePreferencesStore.setState({ shortcutKeys: { zoomIn: 'z', zoomOut: 'g z' } });
    render(<input />);
    renderHook(() => {
      useZoom();
      useKeyboardShortcuts({ onShowShortcuts: () => undefined, onOpenSettings: () => undefined });
    });

    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'z' });
    expect(zoom()).toBe(100);

    fireEvent.keyDown(document.body, { key: 'z' });
    expect(zoom()).toBe(110);

    fireEvent.keyDown(document.body, { key: 'g' });
    fireEvent.keyDown(document.body, { key: 'z' });
    expect(zoom()).toBe(100);

    usePreferencesStore.setState({ shortcutKeys: {} });
    fireEvent.keyDown(document.body, { key: '=', metaKey: true });
    expect(zoom()).toBe(110);
  });

  it('should do nothing with keyboard shortcuts off', () => {
    usePreferencesStore.setState({ singleKeyShortcuts: false });
    renderHook(() => useZoom());

    fireEvent.keyDown(document.body, { key: '=', metaKey: true });

    expect(zoom()).toBe(100);
  });

  it('should zoom the page to the saved level and to each new one', async () => {
    usePreferencesStore.setState({ zoom: 125 });
    renderHook(() => useZoom());
    await waitFor(() => expect(applied).toEqual([125]));

    fireEvent.keyDown(document.body, { key: '=', metaKey: true });

    await waitFor(() => expect(applied).toEqual([125, 150]));
  });

  it('should show the level after each zoom key, also when it cannot go further', () => {
    usePreferencesStore.setState({ zoom: 125 });
    render(<MessageToast />);
    renderHook(() => useZoom());

    fireEvent.keyDown(document.body, { key: '=', metaKey: true });
    expect(screen.getByText('Zoom 150%')).toBeInTheDocument();

    act(() => useToastStore.setState({ message: null }));
    fireEvent.keyDown(document.body, { key: '=', metaKey: true });
    expect(screen.getByText('Zoom 150%')).toBeInTheDocument();
  });

  it('should work in a dialog, and leave a field that records a shortcut alone', () => {
    render(
      <>
        <div role="dialog">
          <button type="button">Done</button>
        </div>
        <input data-records-keys />
      </>
    );
    renderHook(() => useZoom());

    fireEvent.keyDown(screen.getByRole('textbox'), { key: '=', metaKey: true });
    expect(zoom()).toBe(100);

    fireEvent.keyDown(screen.getByRole('button'), { key: '=', metaKey: true });
    expect(zoom()).toBe(110);
  });
});
