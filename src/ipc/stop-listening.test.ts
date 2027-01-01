import { expect, it, vi } from 'vitest';
import { stopListening } from './stop-listening';

it('should stop a listener that finishes starting after it was told to stop', async () => {
  const stop = vi.fn();
  let finishStarting = (_stop: () => void) => {};
  const starting = new Promise<() => void>((resolve) => {
    finishStarting = resolve;
  });
  stopListening(starting);
  expect(stop).not.toHaveBeenCalled();
  finishStarting(stop);
  await starting;
  expect(stop).toHaveBeenCalledOnce();
});
