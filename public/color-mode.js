// Applies a saved theme before first paint. A separate file because the CSP allows only 'self' scripts.
// Keep the key and values in sync with src/store/preferences-store.ts and the <html> mirroring in src/app.tsx.
try {
  const mode = localStorage.getItem('gitthreads:color-mode');
  if (mode === 'light' || mode === 'dark') {
    document.documentElement.dataset.colorMode = mode;
  } else if (mode === 'dark_dimmed') {
    // Primer scopes Dark dimmed tokens to a dark color mode plus a dark theme name.
    document.documentElement.dataset.colorMode = 'dark';
    document.documentElement.dataset.darkTheme = 'dark_dimmed';
  }
} catch {
  // Storage is unavailable, so the app starts in System mode.
}
