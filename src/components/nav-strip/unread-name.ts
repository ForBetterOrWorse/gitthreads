/** The name a sidebar list goes by, with its unread count when it has one. */
export function unreadName(label: string, count: number): string {
  return count > 0 ? `${label}, ${count} unread` : label;
}
