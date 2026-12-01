import { DerivedPublicKey, EncryptedVetKey, TransportSecretKey } from "@icp-sdk/vetkeys";
import { Principal } from "@icp-sdk/core/principal";

type Reply = { Ok: Uint8Array | number[] } | { Err: string };
export interface DmKeyService {
  get_dm_vetkey_public_key(): Promise<Reply>;
  get_dm_vetkey(authority: Principal, conversation: string, transport: Uint8Array): Promise<Reply>;
}
function bytes(reply: Reply): Uint8Array {
  if ("Err" in reply) throw new Error("DM key retrieval rejected");
  return Uint8Array.from(reply.Ok);
}
export async function retrieveDmKeyMaterial(service: DmKeyService, authority: Principal, conversation: string) {
  if (!conversation || [...conversation].length > 128 || conversation.includes("\u001f"))
    throw new Error("Invalid DM conversation scope");
  const input = new TextEncoder().encode(authority.toText() + "\u001f" + conversation);
  const transport = TransportSecretKey.random();
  const verification = DerivedPublicKey.deserialize(bytes(await service.get_dm_vetkey_public_key()));
  const encrypted = bytes(await service.get_dm_vetkey(authority, conversation, transport.publicKeyBytes()));
  const verified = EncryptedVetKey.deserialize(encrypted).decryptAndVerify(transport, verification, input);
  return await verified.asDerivedKeyMaterial();
}
