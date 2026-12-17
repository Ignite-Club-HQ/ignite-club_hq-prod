import type { Principal } from "@icp-sdk/core/principal";
import { dmVerificationKey, retrieveDmKeyMaterial, type DmKeyService, type DmKeyRecovery } from "./vetkeysDmRetrieval";
import { DmKeyCache } from "./vetkeysDmCache";

type Material = Awaited<ReturnType<typeof retrieveDmKeyMaterial>>;
const encoder = new TextEncoder();
const domain = "ignite-dm-message-v1";

export class VetKeysDmSession {
  private readonly cache = new DmKeyCache<Material>();
  private verification?: ReturnType<typeof dmVerificationKey>;
  private closed = false;

  constructor(
    readonly authority: Principal, readonly account: string, private readonly service: DmKeyService, private readonly recovery?: DmKeyRecovery,
  ) {}

  close(): void {
    this.closed = true;
    this.cache.clear();
    this.verification = undefined;
  }

  invalidate(conversation: string): void { this.cache.invalidate(conversation); }

  warmVerificationKey(): Promise<unknown> {
    return this.closed ? Promise.resolve() : this.publicKey();
  }

  private publicKey() {
    if (!this.verification) {
      const pending = dmVerificationKey(this.service);
      this.verification = pending;
      void pending.catch(() => { if (this.verification === pending) this.verification = undefined; });
    }
    return this.verification;
  }

  private key(conversation: string): Promise<Material> {
    if (this.closed) return Promise.reject(new Error("DM session ended"));
    const pending = this.cache.get(conversation, async () => {
      const active = () => {
        if (this.closed || !this.cache.current(conversation, pending)) throw new Error("DM session ended");
      };
      active();
      return retrieveDmKeyMaterial(this.service, () => this.publicKey(), this.authority, conversation, this.recovery, active);
    });
    return pending;
  }

  prepareOpeningKey(conversation: string): Promise<void> {
    return this.key(conversation).then(() => undefined);
  }

  private async useKey<T>(conversation: string, work: (key: Material) => Promise<T>): Promise<T> {
    const pending = this.key(conversation);
    const result = await work(await pending);
    if (!this.cache.current(conversation, pending)) throw new Error("DM session ended");
    return result;
  }

  private aad(conversation: string, message: string, sender: string) {
    return encoder.encode(JSON.stringify([domain, this.authority.toText(), conversation, message, sender]));
  }

  encrypt(conversation: string, message: string, plaintext: Uint8Array) {
    if (plaintext.length === 0 || plaintext.length > 16_384) throw new Error("Invalid DM message length");
    return this.useKey(conversation, key =>
      key.encryptMessage(plaintext, domain, this.aad(conversation, message, this.account)));
  }

  async decryptCached(conversation: string, message: string, sender: string, ciphertext: Uint8Array) {
    const pending = this.cache.peek(conversation);
    if (this.closed || !pending) return undefined;
    const key = await pending;
    const plaintext = await key.decryptMessage(ciphertext, domain, this.aad(conversation, message, sender));
    if (this.cache.current(conversation, pending)) return plaintext;
  }

  decrypt(conversation: string, message: string, sender: string, ciphertext: Uint8Array) {
    return this.useKey(conversation, key =>
      key.decryptMessage(ciphertext, domain, this.aad(conversation, message, sender)));
  }
}
