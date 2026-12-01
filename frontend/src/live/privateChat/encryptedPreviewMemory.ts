import type { IcpTargetConfig } from "../targetRegistry";
import type { EncryptedDmMessage } from "./vetkeysDmTransport";

/**
 * Memory-only last-message previews for encrypted DMs, decrypted on this device.
 * Never written to disk (no plaintext cache); scoped to the signed-in account and
 * lost on reload or account change. Why: the server only holds ciphertext.
 */
export type EncryptedPreview = Readonly<{ text: string; sentAtMs: number; authorId: string; count?: number }>;
const listeners = new Set<() => void>();
const EMPTY_PREVIEWS: ReadonlyMap<string, EncryptedPreview> = new Map();
const previews = new Map<string, ReadonlyMap<string, EncryptedPreview>>();
const notifyPreviews = () => { for (const listener of listeners) { try { listener(); } catch { /* local */ } } };

export function subscribeEncryptedPreviews(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function readEncryptedInboxPreviews(mailbox?: string): ReadonlyMap<string, EncryptedPreview> {
  return (mailbox && previews.get(mailbox)) || EMPTY_PREVIEWS;
}

export function rememberEncryptedPreview(mailbox: string, conversationId: string, preview: EncryptedPreview): void {
  const current = readEncryptedInboxPreviews(mailbox);
  const prev = current.get(conversationId);
  if (prev && prev.sentAtMs > preview.sentAtMs) return;
  if (prev && prev.sentAtMs === preview.sentAtMs && prev.text === preview.text && prev.authorId === preview.authorId &&
      (prev.count === preview.count || preview.count === undefined)) return;
  previews.set(mailbox, new Map(current).set(conversationId, preview));
  notifyPreviews();
}

export function readEncryptedPreview(mailbox: string, conversationId: string): EncryptedPreview | undefined {
  return readEncryptedInboxPreviews(mailbox).get(conversationId);
}

export function clearEncryptedPreviews(): void {
  previews.clear();
  outgoingThreads.clear();
  notifyPreviews();
  pendingNotify();
}

export function clearEncryptedPreview(mailbox: string, conversationId: string): void {
  const current = previews.get(mailbox);
  if (!current?.has(conversationId)) return;
  const next = new Map(current);
  next.delete(conversationId);
  if (next.size) previews.set(mailbox, next);
  else previews.delete(mailbox);
  notifyPreviews();
}

export function clearEncryptedThread(userId: string, conversationId: string): void {
  for (const mailbox of previews.keys()) {
    if (mailbox.startsWith(`${userId}\u001f`)) clearEncryptedPreview(mailbox, conversationId);
  }
  for (const [mailbox, threads] of outgoingThreads) {
    if (mailbox.startsWith(`${userId}\u001f`) && threads.some(thread => thread.id === conversationId)) {
      updateOutgoingThread(mailbox, conversationId, () => undefined);
    }
  }
}

export type PendingEncryptedSend = Readonly<{ id: string; body: string; sentAtMs: number; replyTo?: string; status: 'sending' | 'failed' }>;
type OutgoingMessage = PendingEncryptedSend | (EncryptedDmMessage & { status: 'confirmed'; submittedAtMs: number });
export type EncryptedOutgoingThread = Readonly<{
  id: string;
  peer: { id: string; display_name: string | null; avatar_url: string | null };
  messages: readonly OutgoingMessage[];
}>;
const EMPTY_THREADS: readonly EncryptedOutgoingThread[] = Object.freeze([]);
const EMPTY_PENDING: readonly OutgoingMessage[] = Object.freeze([]);
const outgoingThreads = new Map<string, readonly EncryptedOutgoingThread[]>();
const pendingListeners = new Set<() => void>();
const pendingNotify = () => { for (const l of pendingListeners) { try { l(); } catch { /* local */ } } };

export function encryptedDmMailbox(target: IcpTargetConfig, principal: string): string {
  return [principal, target.host, target.canisterIds.identity_access, target.canisterIds.messaging_domain, target.canisterIds.pii_access_control].join("\u001f");
}

export function subscribePendingEncryptedSends(listener: () => void): () => void { pendingListeners.add(listener); return () => { pendingListeners.delete(listener); }; }
export function readEncryptedOutgoingThreads(mailbox?: string): readonly EncryptedOutgoingThread[] {
  return (mailbox && outgoingThreads.get(mailbox)) || EMPTY_THREADS;
}
export function readPendingEncryptedSends(mailbox: string | undefined, conversationId: string | undefined): readonly OutgoingMessage[] {
  return readEncryptedOutgoingThreads(mailbox).find(thread => thread.id === conversationId)?.messages ?? EMPTY_PENDING;
}

function updateOutgoingThread(mailbox: string, id: string, update: (thread?: EncryptedOutgoingThread) => EncryptedOutgoingThread | undefined): void {
  const threads = readEncryptedOutgoingThreads(mailbox);
  const current = threads.find(thread => thread.id === id);
  const next = update(current);
  if (next === current) return;
  const remaining = threads.filter(thread => thread.id !== id);
  if (next?.messages.length) remaining.push(next);
  if (remaining.length) outgoingThreads.set(mailbox, remaining);
  else outgoingThreads.delete(mailbox);
  pendingNotify();
}

export function addPendingEncryptedSend(mailbox: string, id: string, peer: EncryptedOutgoingThread["peer"], item: PendingEncryptedSend): void {
  updateOutgoingThread(mailbox, id, thread => ({ id, peer,
    messages: [...(thread?.messages ?? []).filter(message => message.id !== item.id), item] }));
}

export function confirmPendingEncryptedSend(mailbox: string, id: string, receipt: EncryptedDmMessage): void {
  updateOutgoingThread(mailbox, id, thread => {
    const submitted = thread?.messages.find(message => message.id === receipt.id && message.status !== "confirmed");
    if (!thread || !submitted) return thread;
    const lastReceipt = thread.messages.find(message => message.status === "confirmed");
    const newest = lastReceipt && lastReceipt.sequence > receipt.sequence ? lastReceipt : {
      ...receipt, status: "confirmed" as const, submittedAtMs: submitted.sentAtMs,
    };
    return { ...thread, messages: [...thread.messages.filter(message => message.id !== receipt.id && message.status !== "confirmed"), newest] };
  });
}

export function failPendingEncryptedSend(mailbox: string, id: string, messageId: string): void {
  updateOutgoingThread(mailbox, id, thread => thread?.messages.some(message => message.id === messageId && message.status === "sending")
    ? { ...thread, messages: thread.messages.map(message => message.id === messageId ? { ...message, status: "failed" } : message) }
    : thread);
}

export function dropPendingEncryptedSend(mailbox: string, id: string, messageId: string): void {
  updateOutgoingThread(mailbox, id, thread => thread && ({ ...thread, messages: thread.messages.filter(message => message.id !== messageId) }));
}

export function retireConfirmedEncryptedSends(mailbox: string, id: string, confirmedAt: number): void {
  updateOutgoingThread(mailbox, id, thread => thread?.messages.some(message => message.status === "confirmed" && message.sentAtMs <= confirmedAt)
    ? { ...thread, messages: thread.messages.filter(message => message.status !== "confirmed" || message.sentAtMs > confirmedAt) }
    : thread);
}
