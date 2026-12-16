let publish: ((message: string) => void) | null = null;

/** Sends a message to screen readers. Repeating a message announces it again. */
export function announce(message: string): void {
  publish?.(message);
}

export function setAnnouncer(next: ((message: string) => void) | null): void {
  publish = next;
}

/** What a selection change announces: the count in view, or that the selection is cleared. */
export function selectionMessage(count: number): string {
  return count === 0 ? 'Selection cleared' : `${count} selected`;
}
