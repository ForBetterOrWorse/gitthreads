/** What a sidebar list's count counts. */
export type CountNoun = 'unread' | 'due';

/** The name a sidebar list goes by, with its count when it has one. */
export function countName(label: string, count: number, noun: CountNoun = 'unread'): string {
  return count > 0 ? `${label}, ${count} ${noun}` : label;
}
