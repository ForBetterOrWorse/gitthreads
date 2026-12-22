import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@primer/primitives/dist/css/base/size/size.css';
import '@primer/primitives/dist/css/base/size/z-index.css';
import '@primer/primitives/dist/css/base/typography/typography.css';
import '@primer/primitives/dist/css/base/motion/motion.css';
import '@primer/primitives/dist/css/functional/themes/light.css';
import '@primer/primitives/dist/css/functional/themes/dark.css';
import '@primer/primitives/dist/css/functional/themes/dark-dimmed.css';
import '@primer/primitives/dist/css/functional/size/size.css';
import '@primer/primitives/dist/css/functional/size/size-fine.css';
import '@primer/primitives/dist/css/functional/size/size-coarse.css';
import '@primer/primitives/dist/css/functional/size/border.css';
import '@primer/primitives/dist/css/functional/size/radius.css';
import '@primer/primitives/dist/css/functional/size/viewport.css';
import '@primer/primitives/dist/css/functional/typography/typography.css';
import '@primer/primitives/dist/css/functional/motion/motion.css';
import './global.css';
import { App } from './app';
import { reportError } from './diagnostics/report-error';
import { showFocusRingAfterKeys } from './hooks/focus-pane';

window.addEventListener('error', (event) => reportError('uncaught', event.error));
window.addEventListener('unhandledrejection', (event) => reportError('rejection', event.reason));

showFocusRingAfterKeys();

// These replace React's defaults, which log the error to the console, so they log it too. The
// uncaught default also raises a window `error` event; this one does not, so a render error is
// reported once.
function onRenderError(error: unknown) {
  console.error(error);
  reportError('render', error);
}

createRoot(document.getElementById('root')!, { onUncaughtError: onRenderError, onCaughtError: onRenderError }).render(
  <StrictMode>
    <App />
  </StrictMode>
);
