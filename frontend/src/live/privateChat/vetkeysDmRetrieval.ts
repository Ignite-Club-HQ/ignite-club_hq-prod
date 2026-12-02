import { DerivedPublicKey, EncryptedVetKey, TransportSecretKey } from "@icp-sdk/vetkeys";
import type { Principal } from "@icp-sdk/core/principal";
import type { _SERVICE } from "@/lab/bindings/pii_access_control/declarations/pii_access_control.did.js";
import type { ActorCalls } from "../features/candid";
import { type NativeVetKeySlot } from "../devNativeVetKeyCache";
import { AccountWrappingKey } from "../accountWrappingKey";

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

/** One account-level wrapping key across authorised DMs. */
export class DmSignInKeys extends AccountWrappingKey {
  constructor(service: DmSignInRelay, principal: Principal, nativeSlot?: NativeVetKeySlot) {
    super({
      publicKey: () => service.get_dm_sign_in_public_key(),
      derive: transport => service.get_dm_sign_in_vetkey(transport),
    }, principal, "DM", nativeSlot);
  }
}
