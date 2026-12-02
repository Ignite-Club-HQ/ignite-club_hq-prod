import { IbeCiphertext, IbeIdentity, IbeSeed, type DerivedPublicKey, type VetKey } from '@icp-sdk/vetkeys';
import type { Principal } from '@icp-sdk/core/principal';
import { accountUnlockInput } from './accountEncryptionPilot';

const encoder = new TextEncoder();
const nonceBytes = 12;
const keyBytes = 32;
const headerBytes = 32;

export type EncryptionAudience = {
  authority: Principal;
  kind: 'dm' | 'dm-sign-in' | 'club' | 'team' | 'group' | 'committee' | 'announcement' | 'names' | 'photos' | 'private-file';
  id: string;
  epoch: bigint;
};
export type AccountKeyRecipient = { account: string; generation: bigint };
export type EncryptedContentRecord = {
  purpose: 'message' | 'reaction' | 'attachment' | 'name' | 'photo' | 'private-file' | 'scheduled-message';
  id: string;
  author: Principal;
  revision: bigint;
};
export type SealedAudienceKey = AccountKeyRecipient & { ciphertext: Uint8Array };

function audienceFields(audience: EncryptionAudience) {
  if (!audience.id || audience.id.length > 512 || audience.epoch < 1n || audience.authority.isAnonymous()) {
    throw new Error('Invalid encrypted audience');
  }
  return ['opencloud-dev', audience.authority.toText(), audience.kind, audience.id, audience.epoch.toString()];
}

function recordAad(fields: string[], record: EncryptedContentRecord) {
  if (!record.id || record.id.length > 512 || record.revision < 1n || record.author.isAnonymous()) throw new Error('Invalid encrypted content record');
  return encoder.encode(JSON.stringify(['ignite-content-v1', ...fields, record.purpose, record.id, record.author.toText(), record.revision.toString()]));
}

async function wrapHeader(fields: string[], recipient: AccountKeyRecipient) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(
    JSON.stringify(['ignite-audience-key-v1', ...fields, recipient.account, recipient.generation.toString()]),
  )));
}

/** Uses one non-exportable AES-GCM key for an exact audience epoch. The
 * caller supplies the authoritative record id, author and revision. */
class AudienceCipher {
  constructor(private readonly fields: string[], private readonly key: CryptoKey) {}

  async encrypt(record: EncryptedContentRecord, plaintext: Uint8Array): Promise<Uint8Array> {
    const nonce = crypto.getRandomValues(new Uint8Array(nonceBytes));
    const result = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: recordAad(this.fields, record) }, this.key, Uint8Array.from(plaintext)));
    const out = new Uint8Array(nonceBytes + result.length);
    out.set(nonce);
    out.set(result, nonceBytes);
    return out;
  }

  async decrypt(record: EncryptedContentRecord, ciphertext: Uint8Array): Promise<Uint8Array> {
    if (ciphertext.length < nonceBytes + 16) throw new Error('Invalid encrypted content');
    const bytes = Uint8Array.from(ciphertext);
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, nonceBytes), additionalData: recordAad(this.fields, record) }, this.key, bytes.subarray(nonceBytes)));
  }
}

/** Wrap an audience key once per verified recipient. The recipient may be
 * offline. Payloads use the audience key without another paid derivation. */
export async function createEncryptedAudience(audience: EncryptionAudience, recipients: readonly AccountKeyRecipient[], verification: DerivedPublicKey) {
  const fields = audienceFields(audience);
  if (!recipients.length || new Set(recipients.map(recipient => recipient.account)).size !== recipients.length) {
    throw new Error('Verified, distinct encrypted audience accounts required');
  }
  const snapshot = recipients.map(recipient => ({ ...recipient }));
  const raw = crypto.getRandomValues(new Uint8Array(keyBytes));
  const sealed: SealedAudienceKey[] = [];
  try {
    const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
    for (const recipient of snapshot) {
      const identity = IbeIdentity.fromBytes(accountUnlockInput(recipient.account, recipient.generation));
      const wrap = new Uint8Array(headerBytes + keyBytes);
      wrap.set(await wrapHeader(fields, recipient));
      wrap.set(raw, headerBytes);
      try {
        sealed.push({ ...recipient, ciphertext: IbeCiphertext.encrypt(verification, identity, wrap, IbeSeed.random()).serialize() });
      } finally {
        wrap.fill(0);
      }
    }
    return { cipher: new AudienceCipher(fields, key), sealed };
  } finally {
    raw.fill(0);
  }
}

export async function openEncryptedAudience(audience: EncryptionAudience, recipient: AccountKeyRecipient, wrapped: Uint8Array, verifiedKey: VetKey) {
  const fields = audienceFields(audience);
  if (wrapped.length !== IbeCiphertext.ciphertextSize(headerBytes + keyBytes)) throw new Error('Invalid encrypted audience key');
  const expected = await wrapHeader(fields, recipient);
  const opened = IbeCiphertext.deserialize(wrapped).decrypt(verifiedKey);
  try {
    if (opened.length !== headerBytes + keyBytes || !expected.every((byte, at) => byte === opened[at])) {
      throw new Error('Encrypted audience key scope changed');
    }
    const raw = Uint8Array.from(opened.subarray(headerBytes));
    try {
      const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
      return new AudienceCipher(fields, key);
    } finally {
      raw.fill(0);
    }
  } finally {
    opened.fill(0);
  }
}
