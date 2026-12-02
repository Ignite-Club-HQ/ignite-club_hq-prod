import { DerivedPublicKey, EncryptedVetKey, TransportSecretKey } from "@icp-sdk/vetkeys";
import type { Principal } from "@icp-sdk/core/principal";
import type { _SERVICE } from "@/lab/bindings/pii_access_control/declarations/pii_access_control.did.js";
import type { ActorCalls } from "../features/candid";

export type DmKeyService = Pick<_SERVICE, "get_dm_vetkey_public_key" | "get_dm_vetkey">;

function bytes(reply: { Ok: Uint8Array | number[] } | { Err: string }): Uint8Array {
  if ("Err" in reply) throw new Error("DM key retrieval rejected");
  return Uint8Array.from(reply.Ok);
}

export async function dmVerificationKey(service: DmKeyService) {
  return DerivedPublicKey.deserialize(bytes(await service.get_dm_vetkey_public_key()));
}

export async function retrieveDmKeyMaterial(
  service: DmKeyService, verification: DerivedPublicKey, authority: Principal, conversation: string,
) {
  if (!conversation || [...conversation].length > 128 || conversation.includes("\u001f")) {
    throw new Error("Invalid DM conversation scope");
  }
  const input = new TextEncoder().encode(authority.toText() + "\u001f" + conversation);
  const transport = TransportSecretKey.random();
  const encrypted = bytes(await service.get_dm_vetkey(authority, conversation, transport.publicKeyBytes()));
  const verified = EncryptedVetKey.deserialize(encrypted).decryptAndVerify(transport, verification, input);
  return await verified.asDerivedKeyMaterial();
}

export type DmSignInRelay = ActorCalls<_SERVICE, "get_dm_sign_in_public_key" | "get_dm_sign_in_vetkey">;

/** Shared by all open DMs in one authenticated session. No device state or
 * persistent storage is involved, and the paid request is lazy. */
export class DmSignInKeys {
  private publicRequest?: Promise<DerivedPublicKey>;
  private keyRequest?: Promise<ReturnType<EncryptedVetKey["decryptAndVerify"]>>;
  private closed = false;

  constructor(private readonly service: DmSignInRelay, private readonly principal: Principal) {}

  private assertActive(): void {
    if (this.closed) throw new Error("DM sign-in session ended");
  }

  publicKey(): Promise<DerivedPublicKey> {
    this.assertActive();
    if (!this.publicRequest) {
      const pending = this.service.get_dm_sign_in_public_key().then(reply => {
        this.assertActive();
        return DerivedPublicKey.deserialize(bytes(reply));
      });
      this.publicRequest = pending;
      void pending.catch(() => { if (this.publicRequest === pending) this.publicRequest = undefined; });
    }
    return this.publicRequest;
  }

  unlock() {
    this.assertActive();
    if (!this.keyRequest) {
      const transport = TransportSecretKey.random();
      const pending = Promise.all([this.publicKey(), this.service.get_dm_sign_in_vetkey(transport.publicKeyBytes())])
        .then(([verification, reply]) => {
          this.assertActive();
          const input = new TextEncoder().encode(this.principal.toText() + "\u001f1");
          return EncryptedVetKey.deserialize(bytes(reply)).decryptAndVerify(transport, verification, input);
        });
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
