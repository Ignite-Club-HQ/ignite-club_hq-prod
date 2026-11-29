import { boundedId, canonicalPrincipal, decimal, PrivateChatError, scopeKey, type PrivateChatScope } from './scope';

// Proposed client-side validation boundary only. No released Candid equivalent
// exists yet; do not encode this as legacy Message.body or call send_message.
export type CiphertextEnvelope = Readonly<{
  version: 1;
  protocol: 'MLS10';
  scope: string;
  membershipRevision: string;
  generation: string;
  senderPrincipal: string;
  senderDeviceId: string;
  messageId: string;
  kind: 'application' | 'control';
  ciphertext: Uint8Array;
}>;

export function validateEnvelope(input: CiphertextEnvelope, expected: {
  scope: PrivateChatScope; membershipRevision: string; generation: string;
  senderPrincipal: string; senderDeviceId: string;
}): CiphertextEnvelope {
  if (!input || Object.keys(input).sort().join(',') !==
      'ciphertext,generation,kind,membershipRevision,messageId,protocol,scope,senderDeviceId,senderPrincipal,version' ||
      input.version !== 1 || input.protocol !== 'MLS10' ||
      !['application', 'control'].includes(input.kind) ||
      input.scope !== scopeKey(expected.scope) ||
      decimal(input.membershipRevision) !== decimal(expected.membershipRevision) ||
      decimal(input.generation) !== decimal(expected.generation) ||
      canonicalPrincipal(input.senderPrincipal) !== canonicalPrincipal(expected.senderPrincipal) ||
      boundedId(input.senderDeviceId) !== boundedId(expected.senderDeviceId) ||
      !(input.ciphertext instanceof Uint8Array) || input.ciphertext.length < 16 || input.ciphertext.length > 64 * 1024) {
    throw new PrivateChatError('scope');
  }
  boundedId(input.messageId);
  // This validates framing, not MLS authenticity. Only a verified MLS worker
  // with authenticated current roster may decrypt or commit its protocol state.
  return Object.freeze({ ...input, ciphertext: input.ciphertext.slice() });
}

export function requireCiphertextSafeFeature(feature: string): never {
  // No partial pilot implementation of old server text processing is released.
  // Do not call old search/AI/forward/schedule/media/poll APIs with pilot content.
  void feature;
  throw new PrivateChatError('held');
}