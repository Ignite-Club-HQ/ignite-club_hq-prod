import { timeChatOperation } from "@/lib/chatOpenTrace";
import { DerivedPublicKey, EncryptedVetKey, TransportSecretKey } from "@icp-sdk/vetkeys";
import type { Principal } from "@icp-sdk/core/principal";
import type { _SERVICE } from "@/lab/bindings/pii_access_control/declarations/pii_access_control.did.js";
import type { ActorCalls } from "../features/candid";
import { type NativeVetKeySlot } from "../devNativeVetKeyCache";
import type { nativeChatKeyCache } from "../nativeChatKeyCache";
import { AccountWrappingKey } from "../accountWrappingKey";

export type DmKeyService = ActorCalls<_SERVICE, "get_dm_vetkey_public_key" | "get_dm_vetkey">;

function bytes(reply: { Ok: Uint8Array | number[] } | { Err: string }): Uint8Array {
  if ("Err" in reply) throw new Error("DM key retrieval rejected");
  return Uint8Array.from(reply.Ok);
}

export async function dmVerificationKey(service: DmKeyService) {
  return timeChatOperation("chat_dm_verification_key", "dm", async () =>
    DerivedPublicKey.deserialize(bytes(await service.get_dm_vetkey_public_key())));
}

export type DmKeyRecovery = {
  cache: NonNullable<ReturnType<typeof nativeChatKeyCache>>;
  authorize: (conversation: string) => Promise<void>;
};

export async function retrieveDmKeyMaterial(
  service: DmKeyService, verification: () => Promise<DerivedPublicKey>, authority: Principal, conversation: string, recovery?: DmKeyRecovery, active = () => {},
) {
  if (!conversation || [...conversation].length > 128 || conversation.includes("\u001f")) {
    throw new Error("Invalid DM conversation scope");
  }
  const input = new TextEncoder().encode(authority.toText() + "\u001f" + conversation);
  const retained = recovery && await timeChatOperation('chat_key_device_lookup', 'dm', () =>
    recovery.cache.restore('dm', input, verification, () => recovery.authorize(conversation)));
  active();
  if (retained) return await retained.asDerivedKeyMaterial();
  const transport = TransportSecretKey.random();
  const [publicKey, encrypted] = await Promise.all([
    verification(),
    timeChatOperation("chat_key_derive", "dm", async () =>
      bytes(await service.get_dm_vetkey(authority, conversation, transport.publicKeyBytes()))),
  ]);
  active();
  const verified = EncryptedVetKey.deserialize(encrypted).decryptAndVerify(transport, publicKey, input);
  active();
  if (recovery) void recovery.cache.save('dm', input, verified, publicKey);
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
