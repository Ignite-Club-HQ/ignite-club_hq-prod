/** Queue dedup keys are not encrypted-message IDs. Strip only the exact DM prefix. */
export function encryptedNotificationMessageId(conversationId: string | undefined, value: string | null): string | null {
  if (!value || !conversationId) return value;
  const prefix = `encrypted-${conversationId}-`;
  return value.startsWith(prefix) ? value.slice(prefix.length) || null : value;
}

/** The jump poller must observe the same history that the encrypted screen renders. */
export function dmJumpMessages(
  encrypted: boolean,
  decrypted: readonly { id: string }[],
  ordinary: readonly { id: string }[] | undefined,
): { id: string }[] {
  return [...(encrypted ? decrypted : ordinary ?? [])];
}