/** A bounded session-local cache. Invalidated in-flight material is discarded. */
export class DmKeyCache<T> {
  private readonly entries = new Map<string, Promise<T>>();

  clear(): void { this.entries.clear(); }
  invalidate(conversation: string): void { this.entries.delete(conversation); }
  current(conversation: string, promise: Promise<T>): boolean {
    return this.entries.get(conversation) === promise;
  }

  peek(conversation: string): Promise<T> | undefined { return this.entries.get(conversation); }

  get(conversation: string, load: () => Promise<T>): Promise<T> {
    const existing = this.entries.get(conversation);
    if (existing) {
      this.entries.delete(conversation);
      this.entries.set(conversation, existing);
      return existing;
    }
    if (this.entries.size >= 64) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    const pending = Promise.resolve().then(load).then(key => {
      if (!this.current(conversation, pending)) throw new Error("DM key session ended");
      return key;
    });
    this.entries.set(conversation, pending);
    void pending.catch(() => { if (this.current(conversation, pending)) this.invalidate(conversation); });
    return pending;
  }
}
