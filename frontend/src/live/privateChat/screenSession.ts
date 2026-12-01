import { DmAccessError, type EncryptedDmMessage, type VetKeysDmTransport } from "./vetkeysDmTransport";
import { trackEncryptedSend } from "./sendLogout";

export type ScreenSnapshot = Readonly<{
  phase: "locked" | "loading" | "ready" | "error" | "closed";
  messages: readonly EncryptedDmMessage[];
  hasOlder: boolean;
  loadingOlder: boolean;
}>;

export const EMPTY_DM_SNAPSHOT: ScreenSnapshot = { phase: "locked", messages: [], hasOlder: false, loadingOlder: false };

export class EncryptedScreenSession {
  private snapshot = EMPTY_DM_SNAPSHOT;
  private readonly listeners = new Set<() => void>();
  private closed = false;
  private revision = 0;
  private forward?: bigint;
  private backward?: bigint;
  private refreshing?: Promise<void>;
  private needsRefresh = false;
  private sends = 0;

  constructor(
    readonly scope: Readonly<{ principal: string; conversationId: string; mailbox: string }>,
    private readonly transport: VetKeysDmTransport,
    private readonly onRefusal: () => void,
    private readonly onSendIdle?: () => void,
  ) {}

  get sending(): boolean { return this.sends > 0; }

  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(changes: Partial<ScreenSnapshot>) {
    this.snapshot = { ...this.snapshot, ...changes };
    for (const listener of this.listeners) listener();
  }

  invalidate(): void {
    if (this.closed) return;
    this.revision++;
    this.forward = undefined;
    this.backward = undefined;
    this.transport.invalidate();
    this.onRefusal();
    this.publish(EMPTY_DM_SNAPSHOT);
  }

  private merge(messages: readonly EncryptedDmMessage[]) {
    if (!messages.length) return;
    const rows = new Map(this.snapshot.messages.map(row => [row.id, row]));
    for (const row of messages) rows.set(row.id, row);
    this.publish({ messages: [...rows.values()].sort((a, b) => a.sequence < b.sequence ? -1 : a.sequence > b.sequence ? 1 : 0) });
  }

  private fail(error: unknown) {
    if (error instanceof DmAccessError) this.invalidate();
    this.publish({ phase: "error" });
  }

  refresh(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.refreshing) {
      this.needsRefresh = true;
      return this.refreshing;
    }
    const revision = this.revision;
    const current = () => !this.closed && revision === this.revision;
    const work = async () => {
      if (this.snapshot.phase === "locked") this.publish({ phase: "loading" });
      try {
        do {
          this.needsRefresh = false;
          const first = this.forward === undefined;
          const page = await this.transport.readPage(first ? { latest: null } : { after: this.forward! });
          if (!current()) return;
          this.forward = page.messages.at(-1)?.sequence ?? this.forward ?? 0n;
          if (first) {
            this.backward = page.next;
            this.publish({ messages: [] });
          }
          this.merge(page.messages);
          this.publish({ phase: "ready", hasOlder: this.backward !== undefined });
          // A fixed number of catch-up pages per wake keeps reads bounded
          // after a long disconnect. Older rows remain available by scroll.
          if (!first && page.next !== undefined) {
            this.forward = undefined;
            this.needsRefresh = true;
          }
        } while (this.needsRefresh && current());
      } catch (error) { if (current()) this.fail(error); }
    };
    this.refreshing = work().finally(() => {
      this.refreshing = undefined;
      if (this.needsRefresh && !this.closed) void this.refresh();
    });
    return this.refreshing;
  }

  loadOlder = async (): Promise<void> => {
    const cursor = this.backward;
    if (this.closed || cursor === undefined || this.snapshot.loadingOlder) return;
    const revision = this.revision;
    this.publish({ loadingOlder: true });
    try {
      const page = await this.transport.readPage({ before: cursor });
      if (this.closed || revision !== this.revision) return;
      this.backward = page.next;
      this.merge(page.messages);
      this.publish({ hasOlder: page.next !== undefined });
    } catch (error) {
      if (!this.closed && revision === this.revision) this.fail(error);
    } finally {
      if (!this.closed && revision === this.revision) this.publish({ loadingOlder: false });
    }
  };

  send(id: string, text: string, retry = false, onConfirmed?: (message: EncryptedDmMessage) => void): Promise<boolean> {
    this.sends++;
    return trackEncryptedSend(this.scope.principal, async () => {
      const revision = this.revision;
      const current = () => !this.closed && revision === this.revision;
      if (!current() || !text.trim()) return false;
      try {
        if (retry) {
          const saved = await this.transport.find(id);
          if (!current()) return false;
          if (saved) {
            if (saved.author !== this.scope.principal || saved.body !== text) return false;
            this.merge([saved]);
            onConfirmed?.(saved);
            return true;
          }
        }
        const envelope = await this.transport.prepare(id, text);
        if (!current()) return false;
        let confirmed: EncryptedDmMessage;
        try {
          confirmed = await this.transport.send(envelope);
        } catch (error) {
          if (!current() || error instanceof DmAccessError) throw error;
          // A lost response is safe to retry with the exact same envelope.
          try { confirmed = await this.transport.send(envelope); }
          catch (retryError) {
            if (!current() || retryError instanceof DmAccessError) throw retryError;
            const saved = await this.transport.find(id);
            if (!saved || saved.author !== this.scope.principal || saved.body !== text) throw retryError;
            confirmed = saved;
          }
        }
        if (!current()) return false;
        this.merge([confirmed]);
        onConfirmed?.(confirmed);
        return true;
      } catch (error) {
        if (current() && error instanceof DmAccessError) this.fail(error);
        return false;
      }
    }).finally(() => {
      this.sends--;
      if (!this.sending) this.onSendIdle?.();
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.publish({ ...EMPTY_DM_SNAPSHOT, phase: "closed" });
    this.listeners.clear();
  }
}
