import { platform } from '@tauri-apps/plugin-os';
import { useEffect } from 'react';
import { isEditableElement } from './is-editable-element';
import { OWN_KEYS_SELECTOR } from './use-keyboard-shortcuts';

export function backShortcut(): string {
  return platform() === 'macos' ? 'Meta+ArrowLeft' : 'Alt+ArrowLeft';
}

export function useBackShortcut(onBack: (() => void) | undefined) {
  useEffect(() => {
    if (!onBack) {
      return undefined;
    }
    const back = onBack;

    function handleKeyDown(event: KeyboardEvent) {
      const isMac = platform() === 'macos';
      const modifier = isMac ? event.metaKey && !event.altKey : event.altKey && !event.metaKey;
      const target = event.target instanceof Element ? event.target : null;
      if (event.defaultPrevented || event.key !== 'ArrowLeft' || !modifier || event.ctrlKey || event.shiftKey || event.isComposing || isEditableElement(target) || target?.closest(OWN_KEYS_SELECTOR)) {
        return;
      }
      event.preventDefault();
      back();
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onBack]);
}
