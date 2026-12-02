/** `localStorage` key set when the user dismisses the "Token never expires" banner. It belongs to the current token. */
export const NO_EXPIRY_DISMISSED_KEY = 'gitthreads:no-expiry-dismissed';

/** A replaced token has not been dismissed yet, so its banner shows again. */
export function clearNoExpiryDismissal(): void {
  try {
    localStorage.removeItem(NO_EXPIRY_DISMISSED_KEY);
  } catch {
    // Storage is unavailable, so there is nothing to clear.
  }
}

/** Removes the dismissal and returns its value, or `null` when it was not set or storage is unavailable. */
export function takeNoExpiryDismissal(): string | null {
  try {
    const value = localStorage.getItem(NO_EXPIRY_DISMISSED_KEY);
    localStorage.removeItem(NO_EXPIRY_DISMISSED_KEY);
    return value;
  } catch {
    return null;
  }
}

export function restoreNoExpiryDismissal(value: string | null): void {
  if (value === null) {
    return;
  }
  try {
    localStorage.setItem(NO_EXPIRY_DISMISSED_KEY, value);
  } catch {
    // Storage is unavailable, so the banner shows again.
  }
}
