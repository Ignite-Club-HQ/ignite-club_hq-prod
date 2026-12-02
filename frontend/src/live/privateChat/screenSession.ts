import { DM_PAGE_SIZE, DmAccessError, type EncryptedDmMessage, type EncryptedDmReaction, type VetKeysDmTransport } from "./vetkeysDmTransport";
import { trackEncryptedSend } from "./sendLogout";

export type ScreenSnapshot = Readonly<{
  phase: "locked" | "loading" | "ready" | "error" | "closed";
  messages: readonly EncryptedDmMessage[];
  reactions: ReadonlyMap<string, readonly EncryptedDmReaction[]>;
  hasOlder: boolean;
  loadingOlder: boolean;
  hasDeviceProtectedHistory?: boolean;
}>;

export const EMPTY_DM_SNAPSHOT: ScreenSnapshot = { phase: "locked", messages: [], reactions: new Map(), hasOlder: false, loadingOlder: false };

export class EncryptedScreenSession {
  private snapshot = EMPTY_DM_SNAPSHOT;
  private readonly listeners = new Set<() => void>();
  private closed = false;
  private revision = 0;
  private forward?: bigint;
  private backward?: bigint;
  private pagedOlder = false;
  private lastReadAt?: number;
  private refreshing?: Promise<void>;
  private needsRefresh = false;
  private sends = 0;
  private readonly reactionWrites = new Set<string>();

  constructor(
    readonly scope: Readonly<{ principal: string; conversationId: string; mailbox: string }>,
    private readonly transport: VetKeysDmTransport,
    private readonly onRefusal: () => void,
    private readonly onSendIdle?: () => void,
  ) {}

  get sending(): boolean { return this.sends > 0; }
  firstPageReadTime(): number | undefined {
    if (this.snapshot.phase === "ready" && !this.pagedOlder &&
        this.snapshot.messages.length <= DM_PAGE_SIZE && !this.transport.usedTrustedDeviceHistory?.()) return this.lastReadAt;
  }
  canScheduleAccountDm(): boolean { return !this.closed && this.transport.canScheduleAccountDm(); }

  async scheduleAccountDm(id: string, body: string, when: bigint, replyTo?: string) {
    if (!this.canScheduleAccountDm() || !body.trim()) throw new Error('An encrypted chat and a message are required.');
    return this.transport.schedule(id, body, when, replyTo);
  }

  async listAccountDmSchedules(after?: string) {
    if (!this.canScheduleAccountDm()) throw new Error('Encrypted scheduling is unavailable for this DM.');
    return this.transport.scheduled(after);
  }

  async cancelAccountDmSchedule(id: string) {
    if (!this.canScheduleAccountDm()) throw new Error('Encrypted scheduling is unavailable for this DM.');
    return this.transport.cancelScheduled(id);
  }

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
    this.pagedOlder = false;
    this.lastReadAt = undefined;
    this.transport.invalidate();
    this.onRefusal();
    this.publish(EMPTY_DM_SNAPSHOT);
  }

  private merge(messages: readonly EncryptedDmMessage[], replace = false) {
    if (!messages.length && !replace) return;
    const rows = new Map(replace ? [] : this.snapshot.messages.map(row => [row.id, row]));
    for (const row of messages) rows.set(row.id, row);
    this.publish({
      messages: [...rows.values()].sort((a, b) => a.sequence < b.sequence ? -1 : a.sequence > b.sequence ? 1 : 0),
      ...(replace ? { reactions: new Map() } : {}),
    });
  }

  private mergeReactions(updates: readonly EncryptedDmReaction[] = []) {
    if (!updates.length) return;
    const reactions = new Map(this.snapshot.reactions);
    let changed = false;
    for (const row of updates) {
      const previous = reactions.get(row.messageId) ?? [];
      if (previous.some(item => item.author === row.author && item.revision >= row.revision)) continue;
      reactions.set(row.messageId, [...previous.filter(item => item.author !== row.author), row]);
      changed = true;
    }
    if (changed) this.publish({ reactions });
  }

  private fail(error: unknown) {
    if (error instanceof DmAccessError) this.invalidate();
    this.publish({ phase: "error" });
  }

  /** Entering a thread can join its inbox load or refresh its cached page. */
  refreshOnOpen(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    // Replace the retained page on re-entry, including a deletion cutoff
    // advanced on another device while the socket was disconnected.
    this.forward = undefined;
    return this.refresh();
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
          const previousMessages = first ? this.snapshot.messages : undefined;
          const page = await this.transport.readPage(first ? { latest: null } : { after: this.forward! });
          if (!current()) return;
          this.lastReadAt = Date.now();
          this.forward = page.lastSequence ?? this.forward ?? 0n;
          if (first) this.backward = page.next;
          const deliveredDuringRead = previousMessages && previousMessages !== this.snapshot.messages
            ? this.snapshot.messages.filter(row => row.author === this.scope.principal &&
                row.sequence > (page.lastSequence ?? 0n) && !previousMessages.some(prior => prior.id === row.id))
            : [];
          this.merge([...page.messages, ...deliveredDuringRead], first);
          this.mergeReactions(page.reactions);
          this.publish({ phase: "ready", hasOlder: this.backward !== undefined,
            hasDeviceProtectedHistory: page.hasDeviceProtectedHistory || (!first && this.snapshot.hasDeviceProtectedHistory) });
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
    this.pagedOlder = true;
    this.publish({ loadingOlder: true });
    try {
      const page = await this.transport.readPage({ before: cursor });
      if (this.closed || revision !== this.revision) return;
      this.backward = page.next;
      this.merge(page.messages);
      this.mergeReactions(page.reactions);
      this.publish({ hasOlder: page.next !== undefined,
        hasDeviceProtectedHistory: page.hasDeviceProtectedHistory || this.snapshot.hasDeviceProtectedHistory });
    } catch (error) {
      if (!this.closed && revision === this.revision) this.fail(error);
    } finally {
      if (!this.closed && revision === this.revision) this.publish({ loadingOlder: false });
    }
  };

  /** A poke on an already-loaded message refreshes just its reactions. */
  refreshReaction(sequence: bigint): boolean {
    const message = this.snapshot.messages.find(row => row.sequence === sequence);
    if (this.closed || !message) return false;
    void this.readReactions(message.id);
    return true;
  }

  private async readReactions(id: string): Promise<void> {
    const revision = this.revision;
    try {
      const reactions = await this.transport.readReactions(id);
      if (!this.closed && revision === this.revision) this.mergeReactions(reactions);
    } catch (error) {
      if (!this.closed && revision === this.revision && error instanceof DmAccessError) this.fail(error);
    }
  }

  async toggleReaction(id: string, emoji: string): Promise<boolean> {
    if (this.closed || this.snapshot.phase !== "ready" || this.reactionWrites.has(id) ||
      !this.snapshot.messages.some(message => message.id === id)) return false;
    this.reactionWrites.add(id);
    const revision = this.revision;
    const current = () => !this.closed && revision === this.revision;
    const previous = this.snapshot.reactions.get(id)?.find(row => row.author === this.scope.principal);
    try {
      const reaction = await this.transport.setReaction(id, (previous?.revision ?? 0n) + 1n, previous?.emoji === emoji ? null : emoji);
      if (!current()) return false;
      if (reaction) {
        this.mergeReactions([reaction]);
        return true;
      }
      await this.readReactions(id);
      return false;
    } catch (error) {
      if (current()) {
        if (error instanceof DmAccessError) this.fail(error);
        else await this.readReactions(id);
      }
      return false;
    } finally {
      this.reactionWrites.delete(id);
    }
  }

  send(id: string, text: string, retry = false, onConfirmed?: (message: EncryptedDmMessage) => void, replyTo?: string): Promise<boolean> {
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
            if (saved.author !== this.scope.principal || saved.body !== text || saved.replyTo !== replyTo) return false;
            this.merge([saved]);
            onConfirmed?.(saved);
            return true;
          }
        }
        const envelope = await this.transport.prepare(id, text, replyTo);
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
            if (!saved || saved.author !== this.scope.principal || saved.body !== text || saved.replyTo !== replyTo) throw retryError;
            confirmed = saved;
          }
        }
        if (!current()) return false;
        this.merge([confirmed]);
        onConfirmed?.(confirmed);
        return true;
      } catch (error) {
        if (current() && (error instanceof DmAccessError)) this.fail(error);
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
    this.transport.closeAccountState?.();
    this.publish({ ...EMPTY_DM_SNAPSHOT, phase: "closed" });
    this.listeners.clear();
  }
}
