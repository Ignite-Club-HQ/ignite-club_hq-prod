import { DerivedPublicKey, EncryptedVetKey, TransportSecretKey, type VetKey } from '@icp-sdk/vetkeys';
import type { Principal } from '@icp-sdk/core/principal';
import { readVerifiedNativeVetKey, type NativeVetKeySlot } from './devNativeVetKeyCache';
import { unwrapCandid, type CandidResult } from './features/candid';

type Relay = {
  publicKey: () => Promise<CandidResult<Uint8Array | number[]>>;
  derive: (transport: Uint8Array) => Promise<CandidResult<Uint8Array | number[]>>;
};

/** Authenticated relay for one purpose and account. The backend chooses the
 * key context and binds the input to the authenticated caller. */
export class AccountWrappingKey {
  private publicRequest?: Promise<DerivedPublicKey>;
  private keyRequest?: Promise<VetKey>;
  private closed = false;
  private readonly input: Uint8Array;

  constructor(private readonly relay: Relay, principal: Principal, private readonly label: string,
    private readonly nativeSlot?: NativeVetKeySlot) {
    this.input = new TextEncoder().encode(principal.toText() + '\u001f1');
  }

  private assertActive(): void {
    if (this.closed) throw new Error(`${this.label} session ended`);
  }

  publicKey(): Promise<DerivedPublicKey> {
    this.assertActive();
    if (!this.publicRequest) {
      const pending = (async () => {
        const bytes = await unwrapCandid(this.relay.publicKey(), `${this.label} verification key`);
        this.assertActive();
        return DerivedPublicKey.deserialize(Uint8Array.from(bytes));
      })();
      this.publicRequest = pending;
      void pending.catch(() => { if (this.publicRequest === pending) this.publicRequest = undefined; });
    }
    return this.publicRequest;
  }

  private async verificationKeyForStoredCopy(): Promise<DerivedPublicKey> {
    try {
      return await this.publicKey();
    } catch {
      // A failed public read gives no evidence that the saved key is invalid.
      // Retry the free read once while the same native session is active.
      this.assertActive();
      await this.nativeSlot?.assertActive?.();
      return this.publicKey();
    }
  }

  unlock(): Promise<VetKey> {
    this.assertActive();
    if (!this.keyRequest) {
      const pending = (async () => {
        if (this.nativeSlot) {
          await this.nativeSlot.assertActive?.();
          const stored = await readVerifiedNativeVetKey(
            this.nativeSlot, () => this.verificationKeyForStoredCopy(), this.input, { propagateVerificationReadError: true },
          );
          this.assertActive();
          if (stored) return stored;
          await this.nativeSlot.assertActive?.();
          this.assertActive();
        }
        const transport = TransportSecretKey.random();
        const [verification, reply] = await Promise.all([
          this.publicKey(),
          this.relay.derive(transport.publicKeyBytes()),
        ]);
        this.assertActive();
        await this.nativeSlot?.assertActive?.();
        this.assertActive();
        if ('Err' in reply) throw new Error(`${this.label} key retrieval rejected`);
        const key = EncryptedVetKey.deserialize(Uint8Array.from(reply.Ok)).decryptAndVerify(transport, verification, this.input);
        void this.nativeSlot?.save(key);
        return key;
      })();
      this.keyRequest = pending;
      void pending.catch(() => { if (this.keyRequest === pending) this.keyRequest = undefined; });
    }
    return this.keyRequest;
  }

  close(): void {
    this.closed = true;
    this.publicRequest = undefined;
    this.keyRequest = undefined;
  }
}
