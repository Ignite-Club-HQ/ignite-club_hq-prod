import type { DevEncryptedChat, PrivateChatViewMessage } from './devEncryptedChat';
import { PrivateChatError, scopeKey, type PrivateChatScope } from './scope';
import { readDmDeletionCutoff } from './deletionCutoffs';
import { trackEncryptedSend } from './sendLogout';

export type ScreenSnapshot = Readonly<{
  phase: 'locked' | 'loading' | 'ready' | 'sending' | 'unconfirmed' | 'error' | 'closed';
  messages: readonly PrivateChatViewMessage[];
  error?: string;
  confirmedSendId?: string;
}>;

// An isolated acceptance-screen adapter, NOT an application registry or release
// switch. Only an already-enrolled, initialized coordinator can be supplied.
export class EncryptedScreenSession {
  private snapshot: ScreenSnapshot = Object.freeze({ phase: 'locked', messages: [] });
  private readonly listeners = new Set<() => void>();
  private closed = false;
  private running = false;
  private refreshQueued = false;
  private readonly idleListeners = new Set<() => void>();
  private attemptId: string | undefined;

  constructor(readonly scope: PrivateChatScope, private readonly chat: DevEncryptedChat) {
    if (scopeKey(scope) !== scopeKey(chat.binding())) throw new PrivateChatError('scope');
    this.scope = Object.freeze({ ...scope });
  }

  getSnapshot = (): ScreenSnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(snapshot: ScreenSnapshot): void {
    if (this.closed) return;
    this.snapshot = Object.freeze(snapshot);
    for (const listener of this.listeners) listener();
  }

  private check(): void { if (this.closed) throw new PrivateChatError('session'); }

  private fail(error: unknown): void {
    // Never present raw backend errors or keep decrypted rows visible after an
    // authorization/storage failure. No React Query/plaintext disk cache.
    this.publish({ phase: 'error', messages: [], error: error instanceof PrivateChatError
      ? error.message : new PrivateChatError('delivery').message });
  }

  private async visibleView(): Promise<readonly PrivateChatViewMessage[]> {
    const cutoff = readDmDeletionCutoff(this.scope.principal, this.scope.conversationId);
    return (await this.chat.view()).filter(message => cutoff === undefined || message.sentAtMs > cutoff);
  }

  pruneHistory(beforeMs: number): Promise<void> {
    this.check();
    return this.chat.pruneHistory(beforeMs).then(async () => {
      this.check();
      this.publish({ phase: 'ready', messages: await this.visibleView() });
    });
  }

  private async read(): Promise<void> {
    // At most the service's 256 retained records, 32 at a time; no endless poll.
    for (let page = 0; page < 8; page++) {
      this.check();
      if (await this.chat.sync() < 32) break;
    }
    this.check();
    const before = await this.visibleView();
    let reconciled = false;
    for (const message of before) {
      this.check();
      if (message.delivery === 'unconfirmed') { await this.chat.reconcile(message.id); reconciled = true; }
    }
    this.check();
    const messages = reconciled ? await this.visibleView() : before;
    this.check();
    this.publish({ phase: messages.some(message => message.delivery === 'unconfirmed') ? 'unconfirmed' : 'ready', messages,
      confirmedSendId: messages.find(message => message.id === this.attemptId && message.delivery === 'confirmed')?.id });
  }

  async loadSavedHistory(): Promise<void> {
    this.check();
    // A send/refresh already in flight has published the current view; the
    // reopened screen is usable now and must not wait for that delivery.
    if (this.running) return;
    this.running = true;
    try {
      // Reads the existing AES-GCM sealed history, without starting WASM or
      // waiting for the ciphertext page. view() still checks current authority.
      const messages = await this.visibleView();
      this.check();
      this.publish({ phase: 'loading', messages });
    } catch (error) { this.fail(error); throw error; }
    finally { this.running = false; this.drainRefresh(); }
  }

  private drainRefresh(): void {
    for (const listener of this.idleListeners) listener();
    this.idleListeners.clear();
    if (this.refreshQueued && !this.closed) {
      this.refreshQueued = false;
      void this.refresh().catch(() => undefined);
    }
  }

  async refresh(): Promise<void> {
    this.check();
    if (this.running) { this.refreshQueued = true; return; }
    this.running = true;
    try {
      // Refresh authorization before retaining visible history. Refusals erase
      // it; success reveals saved rows before network delivery/decryption.
      const messages = await this.visibleView(); this.check();
      this.publish({ phase: 'loading', messages });
      await this.read();
    }
    catch (error) { this.fail(error); }
    finally { this.running = false; this.drainRefresh(); }
  }

  send(body: string): Promise<boolean> {
    return trackEncryptedSend(this.scope.principal, () => this.sendNow(body));
  }

  private async sendNow(body: string): Promise<boolean> {
    this.check();
    if (!body.trim() || new TextEncoder().encode(body).length > 16_384) return false;
    // Wait for an in-flight refresh instead of refusing the send.
    while (this.running) { await new Promise<void>(resolve => this.idleListeners.add(resolve)); this.check(); }
    // Never auto-retry after an error/unknown delivery (no replay).
    if (this.snapshot.phase === 'locked') { await this.refresh(); this.check(); }
    if (this.running) return this.sendNow(body);
    if (this.snapshot.phase !== 'ready') return false;
    this.running = true;
    this.publish({ phase: 'sending', messages: this.snapshot.messages });
    let acknowledged = false;
    try {
      this.attemptId = crypto.randomUUID();
      await this.chat.send(body, this.attemptId, Date.now());
      acknowledged = true;
      this.check();
      await this.read();
      return !this.closed;
    } catch (error) {
      this.fail(error);
      return !this.closed && acknowledged; // unknown sends retain draft until exact readback
    } finally { this.running = false; this.drainRefresh(); }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.chat.close();
    for (const listener of this.idleListeners) listener();
    this.idleListeners.clear();
    this.snapshot = Object.freeze({ phase: 'closed', messages: [], ...(this.snapshot.error ? { error: this.snapshot.error } : {}) });
    for (const listener of this.listeners) listener();
    this.listeners.clear();
  }
}