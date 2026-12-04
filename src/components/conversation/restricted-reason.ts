export function restrictedReason(org: string | null): string {
  return `${org ?? 'This organization'} hasn't approved GitThreads. Ask an owner of the organization to approve it.`;
}
