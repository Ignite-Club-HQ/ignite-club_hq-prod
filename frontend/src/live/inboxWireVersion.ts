/** A saved preview can only display while this exact latest record still exists. */
export function inboxWireVersion(message: { id: string; sequence: bigint; edited_at_ms?: [] | [bigint] }): string {
  return JSON.stringify([message.id, String(message.sequence), String(message.edited_at_ms?.[0] ?? 0n)]);
}
