import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installTauriMocks } from '../../test/tauri-mocks';
import { ScrollContent } from './scroll-content';

// jsdom does no layout, so the test reports each height itself. Like the real observer, a new one reports the current height first.
let height = 0;
let report: (() => void) | null = null;

class FakeResizeObserver {
  constructor(callback: ResizeObserverCallback) {
    report = () => callback([{ contentRect: { height } } as ResizeObserverEntry], this as unknown as ResizeObserver);
  }
  observe() {
    report?.();
  }
  unobserve() {}
  disconnect() {
    report = null;
  }
}

function resizeTo(next: number) {
  height = next;
  report?.();
}

describe('ScrollContent', () => {
  const recorded = vi.fn();

  beforeEach(() => {
    recorded.mockClear();
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    installTauriMocks({ record_height_crossing: recorded });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    { name: 'growth across the limit', heights: [2000, 2100], crossings: 1 },
    { name: 'shrinking back again', heights: [2000, 2100, 2000], crossings: 2 },
    { name: 'growth that stops at the limit', heights: [1000, 2048], crossings: 0 },
    { name: 'changes above the limit', heights: [2100, 5000, 2049], crossings: 0 },
  ])('should count $name', ({ heights, crossings }) => {
    height = heights[0];
    render(<ScrollContent>text</ScrollContent>);

    heights.slice(1).forEach(resizeTo);

    expect(recorded).toHaveBeenCalledTimes(crossings);
  });

  it('should not count a placeholder giving way to content, or one thread replacing another', () => {
    height = 100;
    const { rerender } = render(<ScrollContent contentKey={null}>loading</ScrollContent>);
    resizeTo(3000);
    rerender(<ScrollContent contentKey="a">long thread</ScrollContent>);
    height = 500;
    rerender(<ScrollContent contentKey="b">short thread</ScrollContent>);

    expect(recorded).not.toHaveBeenCalled();
  });
});
