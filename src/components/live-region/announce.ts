let publish: ((message: string) => void) | null = null;

/** Sends a message to screen readers. Repeating a message announces it again. */
export function announce(message: string): void {
  publish?.(message);
}

export function setAnnouncer(next: ((message: string) => void) | null): void {
  publish = next;
}
