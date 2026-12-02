const encoder = new TextEncoder();
const messageId = /^[a-zA-Z0-9_-]{1,128}$/;

export class DmAccessError extends Error {}

export class DmTrustedDeviceRequired extends Error {
  constructor() { super('Unlock a trusted device to read this older message.'); }
}

export function encodeDmContent(body: string, replyTo?: string): Uint8Array {
  if (replyTo !== undefined && !messageId.test(replyTo)) throw new Error("Invalid encrypted reply target");
  return encoder.encode(replyTo === undefined ? body : JSON.stringify({ body, replyTo }));
}

export function decodeDmContent(plaintext: string, version: bigint): { body: string; replyTo?: string } {
  if (version === 1n) return { body: plaintext };
  const value: unknown = JSON.parse(plaintext);
  if (version >= 3n && value && typeof value === 'object' && 'body' in value && typeof value.body === 'string' && !('replyTo' in value)) {
    return { body: value.body };
  }
  if (!value || typeof value !== "object" || !("body" in value) || typeof value.body !== "string" ||
    !("replyTo" in value) || typeof value.replyTo !== "string" || !messageId.test(value.replyTo)) {
    throw new Error("Invalid encrypted reply");
  }
  return { body: value.body, replyTo: value.replyTo };
}

export function encodeAccountDmContent(body: string, replyTo?: string): Uint8Array {
  if (replyTo !== undefined && !messageId.test(replyTo)) throw new Error('Invalid encrypted reply target');
  return encoder.encode(JSON.stringify({ body, replyTo }));
}

// Delimiters here are excluded from message IDs. The cipher authenticates this
// identifier together with the conversation, original sender, and authority.
export const replyCipherId = (id: string) => `reply-v2:${id}`;
export const reactionCipherId = (id: string, revision: bigint) => `reaction-v1:${id}:${revision}`;

export function encodeDmReaction(emoji: string | null): Uint8Array {
  const bytes = encoder.encode(JSON.stringify(emoji));
  if (bytes.length > 256 || emoji === "") throw new Error("Invalid encrypted reaction");
  return bytes;
}

export function decodeDmReaction(plaintext: string): string | null {
  const emoji: unknown = JSON.parse(plaintext);
  if (emoji === null) return null;
  if (typeof emoji !== "string" || !emoji || encoder.encode(plaintext).length > 256) {
    throw new Error("Invalid encrypted reaction");
  }
  return emoji;
}
