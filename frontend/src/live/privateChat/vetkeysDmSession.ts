import { Principal } from "@icp-sdk/core/principal";
import { DmKeyCache } from "./vetkeysDmCache";
import { retrieveDmKeyMaterial, type DmKeyService } from "./vetkeysDmRetrieval";
import { encryptDmMessage, decryptDmMessage, type DmCipherEnvelope } from "./vetkeysMessageCipher";

export class VetKeysDmSession {
  private readonly cache = new DmKeyCache();
  constructor(private readonly host: string, private readonly keyAuthority: string,
    private readonly account: string, private readonly service: DmKeyService) {}
  clear(): void { this.cache.clear(); }
  private key(authority: Principal, conversation: string): Promise<CryptoKey> {
    return this.cache.get([this.host, this.keyAuthority, this.account, authority.toText(), conversation], async () => {
      const material = await retrieveDmKeyMaterial(this.service, authority, conversation);
      return material.deriveKey({ name: "HKDF", hash: "SHA-256",
        salt: new TextEncoder().encode("ignite-dm-vetkeys-v1"),
        info: new TextEncoder().encode("message-aes-256-gcm") },
        { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    });
  }
  async encrypt(authority: Principal, conversation: string, message: string, plaintext: Uint8Array) {
    return encryptDmMessage(await this.key(authority, conversation),
      { authority: authority.toText(), conversation, message, sender: this.account }, plaintext);
  }
  async decrypt(authority: Principal, conversation: string, message: string, sender: string, envelope: DmCipherEnvelope) {
    return decryptDmMessage(await this.key(authority, conversation),
      { authority: authority.toText(), conversation, message, sender }, envelope);
  }
}
