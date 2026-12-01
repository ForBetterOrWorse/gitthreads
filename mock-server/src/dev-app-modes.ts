/** How the mock launcher starts the app, and the output line after which the app is running. */
export type AppMode = { script: string; started: RegExp };

const APP_MODES: Record<string, AppMode> = {
  // Cargo prints this once the Rust build is done and the dev app starts.
  dev: { script: 'dev:mock-app', started: /Running `.*target\/debug\// },
  // The Tauri bundler prints this once the debug `.app` is built, just before the script starts it.
  debug: { script: 'debug:mock-app', started: /Finished.*bundle/ },
};

/** The app mode named on the launcher's command line, `dev` when none is given. */
export function appModeFor(name: string | undefined): AppMode {
  const mode = APP_MODES[name ?? 'dev'];
  if (mode === undefined) {
    throw new Error(`Unknown app mode "${name}". Use one of: ${Object.keys(APP_MODES).join(', ')}.`);
  }
  return mode;
}
