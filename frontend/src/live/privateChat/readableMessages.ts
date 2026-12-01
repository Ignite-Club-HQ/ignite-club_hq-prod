/** Only confirmed live history can advance the server's read marker. */
export function encryptedReadableMessages(messages: readonly { id: string; author: string; body: string; sentAtMs: number; delivery: "confirmed" | "unconfirmed" }[]) {
  return messages.filter(message => message.delivery === 'confirmed')
    .map(message => ({ id: message.id, author_id: message.author }));
}