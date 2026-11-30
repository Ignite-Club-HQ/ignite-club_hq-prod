import { PrivateChatError } from './scope';

type Closable = { close(): void };
type Entry<T> = { value: T; users: number };

// Memory-only, bounded and owned by one authenticated account lifetime. Keys
// supplied by the caller include the complete deployment/conversation scope.
export class RetainedConnections<T extends Closable> {
  private readonly entries = new Map<string, Entry<T>>();
  private closed = false;
  constructor(private readonly limit = 10) {}

  acquire(key: string, create: () => T): { value: T; release(): void; discard(): void } {
    if (this.closed) throw new PrivateChatError('session');
    let entry = this.entries.get(key);
    if (!entry) {
      if (this.entries.size >= this.limit) {
        const idle = [...this.entries].find(([, candidate]) => candidate.users === 0);
        if (!idle) throw new PrivateChatError('storage');
        this.entries.delete(idle[0]); idle[1].value.close();
      }
      entry = { value: create(), users: 0 };
    }
    // Map order is least-recently-acquired first; mounted chats are never evicted.
    this.entries.delete(key); this.entries.set(key, entry); entry.users++;
    const held = entry;
    let released = false;
    const release = () => { if (!released) { released = true; held.users--; } };
    return { value: held.value, release, discard: () => {
      release();
      if (this.entries.get(key) === held) { this.entries.delete(key); held.value.close(); }
    } };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const entry of this.entries.values()) entry.value.close();
    this.entries.clear();
  }
}