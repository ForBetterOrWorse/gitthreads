import type { WebviewErrorType } from '../ipc/bindings/WebviewErrorType';
import type { WebviewFrame } from '../ipc/bindings/WebviewFrame';
import type { WebviewSource } from '../ipc/bindings/WebviewSource';
import { recordWebviewError } from '../ipc/commands';

const MAX_FRAMES = 20;

// The bundled app is served from `tauri://localhost` on macOS and Linux and from
// `http://tauri.localhost` on Windows. Anything else, including the dev server, is external.
const APP_ASSET = /^(?:tauri:\/\/localhost|http:\/\/tauri\.localhost)\/assets\/([A-Za-z0-9_-]{1,64}\.js)$/;
// Chromium: `    at fn (url:line:col)` or `    at url:line:col`. The lines before the first frame
// hold the message, so only `at` lines are read.
const CHROMIUM_FRAME = /^\s+at (?:.*\()?(.+?):(\d+):(\d+)\)?$/;
// WebKit: `fn@url:line:col` or `url:line:col`. The stack holds no message.
const WEBKIT_FRAME = /^(?:.*@)?(.+?):(\d+):(\d+)$/;

// A record, so adding a type to `WebviewErrorType` fails the type check until it is sorted here.
const ERROR_NAME_RECORD: Record<WebviewErrorType, boolean> = {
  Error: true,
  TypeError: true,
  RangeError: true,
  ReferenceError: true,
  SyntaxError: true,
  EvalError: true,
  URIError: true,
  AggregateError: true,
  DOMException: false,
  Other: false,
  NonError: false,
};

export type ParsedStack = { frames: WebviewFrame[]; externalFrames: number };

/** The app's own frames from a stack, as file name, line, and column. Function names, URLs, and the message are dropped. */
export function parseStack(stack: string): ParsedStack {
  const lines = stack.split('\n');
  const isChromium = lines.some((line) => /^\s+at /.test(line));
  const frameLines = lines.filter((line) => (isChromium ? /^\s+at /.test(line) : line.trim() !== ''));
  const parsed: ParsedStack = { frames: [], externalFrames: 0 };
  for (const line of frameLines) {
    const match = (isChromium ? CHROMIUM_FRAME : WEBKIT_FRAME).exec(line.trimEnd());
    const asset = match ? APP_ASSET.exec(match[1]) : null;
    if (!match || !asset) {
      parsed.externalFrames += 1;
    } else if (parsed.frames.length < MAX_FRAMES) {
      parsed.frames.push({ asset: asset[1], line: Number(match[2]), column: Number(match[3]) });
    }
  }
  return parsed;
}

export function errorType(value: unknown): WebviewErrorType {
  if (value instanceof DOMException) {
    return 'DOMException';
  }
  if (!(value instanceof Error)) {
    return 'NonError';
  }
  const name = value.name as WebviewErrorType;
  return Object.prototype.hasOwnProperty.call(ERROR_NAME_RECORD, name) && ERROR_NAME_RECORD[name] ? name : 'Other';
}

/** Records an error's type and stack positions in the diagnostic log, never its message. */
export function reportError(source: WebviewSource, value: unknown): void {
  const stack = value instanceof Error && typeof value.stack === 'string' ? value.stack : '';
  const { frames, externalFrames } = parseStack(stack);
  // A failed send is dropped: reporting it would raise another error to report.
  recordWebviewError({ source, errorType: errorType(value), frames, externalFrames }).catch(() => undefined);
}
