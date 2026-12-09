/** A bounded session-local cache. Invalidated in-flight material is discarded. */
export class DmKeyCache<T> {
  private readonly entries = new Map<string, Promise<T>>();
  private readonly pending = new Map<string, Promise<T>>();

  clear(): void {
    this.entries.clear();
    this.pending.clear();
  }
  invalidate(conversation: string): void {
    this.entries.delete(conversation);
    this.pending.delete(conversation);
  }
  current(conversation: string, promise: Promise<T>): boolean {
    return this.peek(conversation) === promise;
  }

  peek(conversation: string): Promise<T> | undefined {
    return this.entries.get(conversation) ?? this.pending.get(conversation);
  }

  get(conversation: string, load: () => Promise<T>): Promise<T> {
    const existing = this.entries.get(conversation);
    if (existing) {
      this.entries.delete(conversation);
      this.entries.set(conversation, existing);
      return existing;
    }
    const running = this.pending.get(conversation);
    if (running) return running;
    const pending = Promise.resolve().then(async () => {
      if (this.pending.get(conversation) !== pending) throw new Error("DM key session ended");
      const key = await load();
      if (this.pending.get(conversation) !== pending) throw new Error("DM key session ended");
      this.pending.delete(conversation);
      if (this.entries.size >= 64) {
        const oldest = this.entries.keys().next().value;
        if (oldest !== undefined) this.entries.delete(oldest);
      }
      this.entries.set(conversation, pending);
      return key;
    });
    this.pending.set(conversation, pending);
    void pending.catch(() => {
      if (this.pending.get(conversation) === pending) this.pending.delete(conversation);
    });
    return pending;
  }
}
