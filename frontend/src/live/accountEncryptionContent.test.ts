import { webcrypto } from 'node:crypto';
import { Principal } from '@icp-sdk/core/principal';
import { DerivedPublicKey, VetKey } from '@icp-sdk/vetkeys';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEncryptedAudience, openEncryptedAudience } from './accountEncryptionContent';

// Synthetic BLS vectors for the two fixture account identities with generation 1.
const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, 'hex'));
const verification = DerivedPublicKey.deserialize(bytes('b34d64abaf772f82ec083b3fec45e9f8f951dd4d7b98042a8efb05d156dd19bea4d0207e8990602cf2d632c31b9296590dda5a8cfb56576b80a1f9e80905c3003270475e6308f88ddd5fba6c2b42bbff12b135ef9e2dd656470b6986ccb93340'));
const aliceKey = VetKey.deserialize(bytes('a1c7a51337dfe8e847989f26d41f6991c7f5b31aed4e5e7a99e22f3cdc441ac6c951921cd3a6379287b1d224d63fdce8'));
const bobKey = VetKey.deserialize(bytes('86414a28d3053a72ba3a83f1547489559b09fd7240b8c8a2d666a0313395f727d50b9e7773735fdff883a2994bb840d0'));
const alice = { account: 'fixture-alice', generation: 1n };
const bob = { account: 'fixture-bob', generation: 1n };
const audience = { authority: Principal.fromUint8Array(Uint8Array.of(1, 2)), kind: 'team' as const, id: 'team-id', epoch: 1n };
const record = { purpose: 'message' as const, id: 'message-id', author: Principal.fromUint8Array(Uint8Array.of(5, 6)), revision: 1n };
const payload = new TextEncoder().encode('synthetic encrypted content');

beforeEach(() => vi.stubGlobal('crypto', webcrypto));
afterEach(() => vi.unstubAllGlobals());

describe('account-wrapped audience content', () => {
  it('creates one audience key for independently decrypting offline recipients', async () => {
    const { cipher, sealed } = await createEncryptedAudience(audience, [alice, bob], verification);
    const ciphertext = await cipher.encrypt(record, payload);
    expect(await cipher.encrypt(record, payload)).not.toEqual(ciphertext);
    for (const [recipient, wrap, key] of [[alice, sealed[0], aliceKey], [bob, sealed[1], bobKey]] as const) {
      const recipientCipher = await openEncryptedAudience(audience, recipient, wrap.ciphertext, key);
      expect(Array.from(await recipientCipher.decrypt(record, ciphertext))).toEqual(Array.from(payload));
    }
    await expect(openEncryptedAudience(audience, bob, sealed[0].ciphertext, bobKey)).rejects.toThrow();
    await expect(openEncryptedAudience({ ...audience, epoch: 2n }, alice, sealed[0].ciphertext, aliceKey)).rejects.toThrow('scope changed');
  });

  it('authenticates the sender, record, purpose, revision and bytes', async () => {
    const { cipher } = await createEncryptedAudience(audience, [alice], verification);
    const ciphertext = await cipher.encrypt(record, payload);
    await expect(cipher.decrypt({ ...record, author: audience.authority }, ciphertext)).rejects.toThrow();
    await expect(cipher.decrypt({ ...record, id: 'foreign' }, ciphertext)).rejects.toThrow();
    await expect(cipher.decrypt({ ...record, purpose: 'attachment' }, ciphertext)).rejects.toThrow();
    await expect(cipher.decrypt({ ...record, revision: 2n }, ciphertext)).rejects.toThrow();
    ciphertext[ciphertext.length - 1] ^= 1;
    await expect(cipher.decrypt(record, ciphertext)).rejects.toThrow();
  });

  it('separates club names from photos and leaves an old member key unable to open new content after rotation', async () => {
    const names = { ...audience, kind: 'names' as const };
    const photos = { ...audience, kind: 'photos' as const };
    const old = await createEncryptedAudience(names, [alice, bob], verification);
    const removed = await openEncryptedAudience(names, bob, old.sealed[1].ciphertext, bobKey);
    await expect(openEncryptedAudience(photos, alice, old.sealed[0].ciphertext, aliceKey)).rejects.toThrow('scope changed');
    const rotated = await createEncryptedAudience({ ...names, epoch: 2n }, [alice], verification);
    const name = { ...record, purpose: 'name' as const, revision: 2n };
    const ciphertext = await rotated.cipher.encrypt(name, payload);
    await expect(removed.decrypt(name, ciphertext)).rejects.toThrow();
    expect(Array.from(await rotated.cipher.decrypt(name, ciphertext))).toEqual(Array.from(payload));
  });
});
