import type { AlertScope } from '../ipc/bindings/AlertScope';

/** Owner and repo keys compare case-insensitively, as they do in the database. */
export function ruleId(scope: AlertScope, key: string): string {
  return `${scope}:${key.toLowerCase()}`;
}
