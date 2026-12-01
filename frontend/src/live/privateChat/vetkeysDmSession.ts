import { Principal } from "@icp-sdk/core/principal";
import { retrieveDmKeyMaterial, type DmKeyService } from "./vetkeysDmRetrieval";
type Material = Awaited<ReturnType<typeof retrieveDmKeyMaterial>>;
const encoder = new TextEncoder();
const domain = "ignite-dm-message-v1";
export class VetKeysDmSession {
  private generation = 0;
  private readonly cache = new Map<string, Promise<Material>>();
  constructor(private readonly host: string, private readonly keyAuthority: string,
    private readonly account: string, private readonly service: DmKeyService) {}
  clear(): void { this.generation++; this.cache.clear(); }
  private key(authority: Principal, conversation: string): Promise<Material> {
    const id = JSON.stringify([this.host, this.keyAuthority, this.account, authority.toText(), conversation]);
    const existing = this.cache.get(id);
    if (existing) return existing;
    const generation = this.generation;
    const pending = retrieveDmKeyMaterial(this.service, authority, conversation).then(material => {
      if (generation !== this.generation) throw new Error("DM session ended");
      return material;
    });
    this.cache.set(id, pending);
    void pending.catch(() => { if (this.cache.get(id) === pending) this.cache.delete(id); });
    return pending;
  }
  private aad(authority: Principal, conversation: string, message: string, sender: string) {
    return encoder.encode(JSON.stringify([domain, authority.toText(), conversation, message, sender]));
  }
  async encrypt(authority: Principal, conversation: string, message: string, plaintext: Uint8Array) {
    if (plaintext.byteLength > 16384) throw new Error("DM message too large");
    const generation = this.generation;
    const result = await (await this.key(authority, conversation)).encryptMessage(plaintext, domain, this.aad(authority, conversation, message, this.account));
    if (generation !== this.generation) throw new Error("DM session ended");
    return result;
  }
  async decrypt(authority: Principal, conversation: string, message: string, sender: string, ciphertext: Uint8Array) {
    const generation = this.generation;
    const result = await (await this.key(authority, conversation)).decryptMessage(ciphertext, domain, this.aad(authority, conversation, message, sender));
    if (generation !== this.generation) throw new Error("DM session ended");
    return result;
  }
}
