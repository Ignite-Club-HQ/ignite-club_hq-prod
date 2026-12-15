import { DM_PAGE_SIZE, DmAccessError, type EncryptedDmMessage, type EncryptedDmReaction, type VetKeysDmTransport } from "./vetkeysDmTransport";
import { trackEncryptedSend } from "./sendLogout";

export type ScreenSnapshot = Readonly<{
  phase: "locked" | "loading" | "ready" | "error" | "closed";
  messages: readonly EncryptedDmMessage[];
  reactions: ReadonlyMap<string, readonly EncryptedDmReaction[]>;
  pendingReactions: ReadonlyMap<string, string | null>;
  hasOlder: boolean;
  loadingOlder: boolean;
  hasDeviceProtectedHistory?: boolean;
}>;

export const EMPTY_DM_SNAPSHOT: ScreenSnapshot = {
  phase: "locked", messages: [], reactions: new Map(), pendingReactions: new Map(), hasOlder: false, loadingOlder: false,
};

/** Display the current member's pending intent without changing confirmed revisions. */
export function encryptedReactionRows(snapshot: ScreenSnapshot, id: string, principal: string) {
  const pending = snapshot.pendingReactions.get(id);
  const rows = (snapshot.reactions.get(id) ?? []).flatMap(row =>
    row.emoji && (pending === undefined || row.author !== principal)
      ? [{ id: row.author, user_id: row.author, reaction_type: row.emoji }] : []);
  if (pending) rows.push({ id: principal, user_id: principal, reaction_type: pending });
  return rows;
}

type ReactionWrite = { emoji: string | null; visible: boolean };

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
  private readonly reactionWrites = new Map<string, ReactionWrite>();

  constructor(
    readonly scope: Readonly<{ principal: string; conversationId: string; mailbox: string }>,
    private readonly transport: VetKeysDmTransport,
    private readonly onRefusal: () => void,
    private readonly onWriteIdle?: () => void,
  ) {}

  get reacting(): boolean { return this.reactionWrites.size > 0; }
  private get hasPendingWrites(): boolean { return this.sending || this.reacting; }

  get sending(): boolean { return this.sends > 0; }
  firstPageReadTime(): number | undefined {
    if (this.snapshot.phase === "ready" && !this.pagedOlder &&
        this.snapshot.messages.length <= DM_PAGE_SIZE && !this.transport.usedTrustedDeviceHistory?.()) return this.lastReadAt;
  }
  async readAlertPreview(id: string) {
    if (this.closed || this.snapshot.phase !== "ready") return undefined;
    const revision = this.revision;
    try {
      const message = await this.transport.findPreview(id);
      if (!this.closed && revision === this.revision) return message;
    } catch (error) {
      if (!this.closed && revision === this.revision && error instanceof DmAccessError) this.fail(error);
      throw error;
    }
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
    this.reactionWrites.clear();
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
          const publishReactionsLater = first;
          const previousMessages = first ? this.snapshot.messages : undefined;
          const page = await this.transport.readPage(first ? { latest: null } : { after: this.forward! });
          const readyReactions = publishReactionsLater ? undefined : await page.reactions;
          if (!current()) return;
          this.lastReadAt = Date.now();
          this.forward = page.lastSequence ?? this.forward ?? 0n;
          if (first) this.backward = page.next;
          const deliveredDuringRead = previousMessages && previousMessages !== this.snapshot.messages
            ? this.snapshot.messages.filter(row => row.author === this.scope.principal &&
                row.sequence > (page.lastSequence ?? 0n) && !previousMessages.some(prior => prior.id === row.id))
            : [];
          this.merge([...page.messages, ...deliveredDuringRead], first);
          this.mergeReactions(readyReactions);
          this.publish({ phase: "ready", hasOlder: this.backward !== undefined,
            hasDeviceProtectedHistory: page.hasDeviceProtectedHistory || (!first && this.snapshot.hasDeviceProtectedHistory) });
          // Apply authorized history (including removals) before reactions finish.
          if (publishReactionsLater && page.reactions) {
            const reactions = await page.reactions;
            if (!current()) return;
            this.mergeReactions(reactions);
          }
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
      const reactions = await page.reactions;
      if (this.closed || revision !== this.revision) return;
      this.backward = page.next;
      this.merge(page.messages);
      this.mergeReactions(reactions);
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

  private async readReactions(id: string): Promise<boolean> {
    const revision = this.revision;
    try {
      const reactions = await this.transport.readReactions(id);
      if (this.closed || revision !== this.revision) return false;
      this.mergeReactions(reactions);
      return true;
    } catch (error) {
      if (!this.closed && revision === this.revision && error instanceof DmAccessError) this.fail(error);
      return false;
    }
  }

  private ownReaction(id: string) {
    return this.snapshot.reactions.get(id)?.find(row => row.author === this.scope.principal);
  }

  private publishPendingReactions() {
    const pendingReactions = new Map<string, string | null>();
    for (const [id, intent] of this.reactionWrites) if (intent.visible) pendingReactions.set(id, intent.emoji);
    this.publish({ pendingReactions });
  }

  async toggleReaction(id: string, emoji: string): Promise<boolean> {
    if (this.closed || this.snapshot.phase !== "ready" ||
      !this.snapshot.messages.some(message => message.id === id)) return false;
    const queued = this.reactionWrites.get(id);
    const displayed = queued?.visible ? queued.emoji : this.ownReaction(id)?.emoji;
    const desired = displayed === emoji ? null : emoji;
    if (queued) {
      queued.emoji = desired;
      queued.visible = true;
      this.publishPendingReactions();
      return true;
    }

    const write = { emoji: desired, visible: true };
    const revision = this.revision;
    const current = () => !this.closed && revision === this.revision;
    this.reactionWrites.set(id, write);
    this.publishPendingReactions();
    try {
      while (current()) {
        const requested = write.emoji;
        const previous = this.ownReaction(id);
        if ((previous?.emoji ?? null) === requested) return true;
        let saved: EncryptedDmReaction | undefined;
        try {
          saved = await this.transport.setReaction(id, (previous?.revision ?? 0n) + 1n, requested);
        } catch (error) {
          if (!current()) return false;
          if (error instanceof DmAccessError) { this.fail(error); return false; }
        }
        if (!current()) return false;
        if (saved) {
          this.mergeReactions([saved]);
          if (write.emoji === requested) return true;
          continue;
        }

        // Roll back the refused intent while retaining other members' live updates.
        // A newer tap can still be applied after this targeted reconciliation.
        if (write.emoji === requested) {
          write.visible = false;
          this.publishPendingReactions();
        }
        if (!await this.readReactions(id) || !current()) return false;
        if (!write.visible) return (this.ownReaction(id)?.emoji ?? null) === requested;
      }
      return false;
    } finally {
      if (this.reactionWrites.get(id) === write) {
        this.reactionWrites.delete(id);
        if (write.visible) this.publishPendingReactions();
      }
      if (!this.hasPendingWrites) this.onWriteIdle?.();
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
        const commitEnvelope = () => replyTo === undefined ? this.transport.send(envelope) : this.transport.send(envelope, replyTo);
        let confirmed: EncryptedDmMessage;
        try {
          confirmed = await commitEnvelope();
        } catch (error) {
          if (!current() || error instanceof DmAccessError) throw error;
          // A lost response is safe to retry with the exact same envelope.
          try { confirmed = await commitEnvelope(); }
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
      if (!this.hasPendingWrites) this.onWriteIdle?.();
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.reactionWrites.clear();
    this.transport.closeAccountState?.();
    this.publish({ ...EMPTY_DM_SNAPSHOT, phase: "closed" });
    this.listeners.clear();
  }
}
