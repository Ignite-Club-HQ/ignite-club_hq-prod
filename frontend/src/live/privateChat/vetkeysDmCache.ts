export class DmKeyCache {
  private generation = 0;
  private entries = new Map<string, Promise<CryptoKey>>();
  clear(): void {
    this.generation++;
    this.entries.clear();
  }
  get(scope: readonly [string, string, string, string, string], load: () => Promise<CryptoKey>): Promise<CryptoKey> {
    const id = JSON.stringify(scope);
    const existing = this.entries.get(id);
    if (existing) return existing;
    const generation = this.generation;
    const pending = Promise.resolve().then(load).then(key => {
      if (generation !== this.generation) throw new Error("DM key session ended");
      const algorithm = key.algorithm as AesKeyAlgorithm;
      if (key.type !== "secret" || key.extractable || algorithm.name !== "AES-GCM" || algorithm.length !== 256)
        throw new Error("Invalid DM encryption key");
      return key;
    });
    this.entries.set(id, pending);
    void pending.catch(() => {
      if (this.entries.get(id) === pending) this.entries.delete(id);
    });
    return pending;
  }
}
