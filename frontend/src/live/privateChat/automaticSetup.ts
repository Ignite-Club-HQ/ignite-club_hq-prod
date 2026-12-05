import type { FeatureBackendContext } from "../featureRouter";
import type { IcpTargetConfig } from "../targetRegistry";
import { EncryptedScreenSession } from "./screenSession";
import { VetKeysDmTransport } from "./vetkeysDmTransport";
import { VetKeysDmSession } from "./vetkeysDmSession";
import { DmSignInKeys } from "./vetkeysDmRetrieval";
import { activeDelegationId, devNativeVetKeySlot } from "../devNativeVetKeyCache";
import { onPrivateProfileSessionRetired } from "../privateProfileSession";
import { clearEncryptedPreview, clearEncryptedPreviews, clearEncryptedThread, encryptedDmMailbox, rememberEncryptedPreview } from "./encryptedPreviewMemory";
import { lastConfirmedEncryptedPreview } from "./latestInboxPreview";

const baseDevPii = "ekzhk-jaaaa-aaac5-aadya-cai";
const devPiiByMessaging: Readonly<Record<string, string>> = {
  "gzgek-byaaa-aaac5-aadwq-cai": baseDevPii,
  "f4s7b-4qaaa-aaac5-aad5a-cai": "fjvom-5yaaa-aaac5-aad6q-cai",
};

export function isAutomaticDevTarget(target: IcpTargetConfig): boolean {
  const { messaging_domain, pii_access_control, identity_access } = target.canisterIds;
  return target.provider === "icp" && target.networkKind === "cloud_engine" && target.status === "active" &&
    target.host === "https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net" &&
    identity_access === "h5lly-yyaaa-aaac5-aadqq-cai" && !!messaging_domain && !!pii_access_control &&
    devPiiByMessaging[messaging_domain] === pii_access_control;
}

const prodPiiByMessaging: Readonly<Record<string, string>> = {
  "e4jpf-qqaaa-aaac5-aaegq-cai": "gpwmf-yiaaa-aaac5-aaeia-cai",
  "hz5uo-nyaaa-aaac5-aaena-cai": "hm2fd-mqaaa-aaac5-aaeoq-cai",
};

export function isAutomaticProdTarget(target: IcpTargetConfig): boolean {
  const { messaging_domain, pii_access_control, identity_access } = target.canisterIds;
  return target.provider === "icp" && target.networkKind === "cloud_engine" && target.status === "active" &&
    target.host === "https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net" &&
    identity_access === "fyeax-jqaaa-aaac5-aaeaq-cai" && !!messaging_domain && !!pii_access_control &&
    prodPiiByMessaging[messaging_domain] === pii_access_control;
}

export function isNativeDmTarget(target: IcpTargetConfig): boolean {
  return isAutomaticDevTarget(target) || isAutomaticProdTarget(target);
}

let principal: string | undefined;
let generation = 0;
let signInKeys: DmSignInKeys | undefined;
let signInDelegation: string | undefined;
const keySessions = new Map<string, VetKeysDmSession>();
type Thread = { session: EncryptedScreenSession; views: number; idle?: ReturnType<typeof setTimeout>; expiresAt?: number };
const active = new Map<string, Thread>();
const idleThreads = new Set<string>();
const pendingConnections = new Map<string, ReturnType<typeof routeDm>>();
const warmedActivity = new Map<string, string>();
const warming = new Map<string, object>();
const idleLifetimeMs = 60_000;
const idleLimit = 3;
let stopIdleAccessUpdates: (() => void) | undefined;

function dropThread(key: string, thread: Thread): void {
  if (active.get(key) !== thread) return;
  clearTimeout(thread.idle);
  idleThreads.delete(key);
  active.delete(key);
  thread.session.close();
}

export function clearDmSession(): void {
  generation++;
  principal = undefined;
  releaseDmSessions();
}

function releaseDmSessions(): void {
  for (const [key, thread] of active) dropThread(key, thread);
  pendingConnections.clear();
  warmedActivity.clear();
  warming.clear();
  stopIdleAccessUpdates?.();
  stopIdleAccessUpdates = undefined;
  for (const session of keySessions.values()) session.close();
  keySessions.clear();
  signInKeys?.close();
  signInKeys = undefined;
  signInDelegation = undefined;
  clearEncryptedPreviews();
}

onPrivateProfileSessionRetired(clearDmSession);

export function retireDmAccount(account: string | null): void {
  if (account && principal === account) clearDmSession();
}

export function invalidateDmConversation(account: string, conversationId: string): void {
  if (principal !== account) return;
  for (const session of keySessions.values()) session.invalidate(conversationId);
  for (const [key, thread] of active) {
    if (thread.session.scope.conversationId !== conversationId) continue;
    thread.session.invalidate();
    if (!thread.views && !thread.session.sending) dropThread(key, thread);
  }
  clearEncryptedThread(account, conversationId);
}

async function connectDm(ctx: FeatureBackendContext, userId: string, conversationId: string, request: number) {
  const { target, identity } = ctx;
  const prod = isAutomaticProdTarget(target);
  if ((!prod && !isAutomaticDevTarget(target)) || identity.getPrincipal().toText() !== userId) {
    throw new Error("Encrypted DM authority unavailable");
  }
  const { connectLiveMessagingDomain, connectLivePiiAccessControl } = await import("../domains");
  const [messaging, pii] = await Promise.all([
    connectLiveMessagingDomain(target, identity), connectLivePiiAccessControl(target, identity),
  ]);
  if (request !== generation || principal !== userId) throw new Error("Encrypted DM session ended");
  if (messaging.canisterId.toText() !== target.canisterIds.messaging_domain ||
    pii.canisterId.toText() !== target.canisterIds.pii_access_control) throw new Error("Encrypted DM authority changed");
  const delegation = activeDelegationId(identity);
  if (signInKeys && signInDelegation !== delegation) {
    const { getCurrentInternetIdentity } = await import('../internetIdentityAuth');
    const current = await getCurrentInternetIdentity();
    const isCurrent = delegation ? activeDelegationId(current) === delegation : current === identity;
    if (request !== generation || !isCurrent) throw new Error("Encrypted DM session ended");
    if (signInKeys && signInDelegation !== delegation) releaseDmSessions();
  }
  const authority = messaging.canisterId;
  const key = JSON.stringify([target.host, target.canisterIds.identity_access, pii.canisterId.toText(), authority.toText(), userId]);
  let keys = keySessions.get(key);
  if (!keys) {
    keys = new VetKeysDmSession(authority, userId, pii.actor);
    keySessions.set(key, keys);
  }
  const mailbox = encryptedDmMailbox(target, userId);
  if (prod) return { mailbox, transport: new VetKeysDmTransport(messaging.actor, keys, conversationId) };
  const [wrappingRelay, { DmAccountCrypto }] = await Promise.all([
    target.canisterIds.pii_access_control === baseDevPii ? pii :
      connectLivePiiAccessControl({ ...target, canisterIds: { ...target.canisterIds, pii_access_control: baseDevPii } }, identity),
    import('./dmAccountCrypto'),
  ]);
  if (request !== generation || principal !== userId) throw new Error("Encrypted DM session ended");
  signInKeys ??= new DmSignInKeys(wrappingRelay.actor, identity.getPrincipal(),
    devNativeVetKeySlot(identity, target, wrappingRelay.canisterId.toText(), { kind: 'dm-sign-in' }));
  signInDelegation = delegation;
  const accountCrypto = new DmAccountCrypto(authority, identity.getPrincipal(), messaging.actor, conversationId, signInKeys);
  return { mailbox, transport: new VetKeysDmTransport(messaging.actor, keys, conversationId, accountCrypto) };
}

async function routeDm(userId: string, conversationId: string, request: number) {
  const { withFeatureBackend } = await import("../featureRouter");
  return withFeatureBackend("messaging", {
    supabase: async () => { throw new Error("Encrypted DM requires Internet Identity"); },
    icp: scoped => connectDm(scoped, userId, conversationId, request),
  }, { shared: "person", attempts: 1 });
}

function connection(userId: string, conversationId: string) {
  if (principal !== userId) {
    if (principal !== undefined) throw new Error("Encrypted DM session ended");
    principal = userId;
  }
  const key = JSON.stringify([userId, conversationId]);
  let pending = pendingConnections.get(key);
  if (!pending) {
    const request = routeDm(userId, conversationId, generation);
    pending = request.finally(() => {
      if (pendingConnections.get(key) === pending) pendingConnections.delete(key);
    });
    pendingConnections.set(key, pending);
  }
  return pending;
}

function watchIdleDmAccess(): void {
  if (stopIdleAccessUpdates) return;
  let stop: (() => void) | undefined;
  let retired = false;
  stopIdleAccessUpdates = () => { retired = true; stop?.(); };
  void import("../wsRealtime").then(({ subscribeChatPokes }) => {
    if (retired) return;
    stop = subscribeChatPokes(poke => {
      if (poke.sequence !== 0n || !principal) return;
      for (const key of idleThreads) {
        const thread = active.get(key);
        if (thread?.session.scope.conversationId === poke.conversation_id) {
          invalidateDmConversation(principal, poke.conversation_id);
          break;
        }
      }
    });
  }).catch(() => undefined);
}

export async function readEncryptedDmAlertMessage(userId: string, conversationId: string, messageId: string) {
  const request = generation;
  const { transport } = await connection(userId, conversationId);
  const message = await transport.find(messageId);
  if (request !== generation || principal !== userId) throw new Error("Encrypted DM session ended");
  return message;
}

export async function openEncryptedDm(userId: string, conversationId: string) {
  const request = generation;
  const { mailbox, transport } = await connection(userId, conversationId);
  if (request !== generation || principal !== userId) throw new Error("Encrypted DM session ended");
  const key = JSON.stringify([mailbox, conversationId]);
  const existing = active.get(key);
  if (existing?.expiresAt !== undefined && existing.expiresAt <= Date.now()) dropThread(key, existing);
  const releaseIfIdle = () => {
    if (thread.session.reacting) return;
    const entry = active.get(key);
    if (!entry || entry !== thread || entry.views || entry.session.sending) return;
    const readAt = entry.session.firstPageReadTime();
    const expiresAt = readAt === undefined ? 0 : readAt + idleLifetimeMs;
    const remaining = expiresAt - Date.now();
    if (remaining <= 0) { dropThread(key, entry); return; }
    entry.expiresAt = expiresAt;
    entry.idle = setTimeout(() => dropThread(key, entry), remaining);
    idleThreads.add(key);
    watchIdleDmAccess();
    for (const oldest of idleThreads) {
      if (idleThreads.size <= idleLimit) break;
      const idle = active.get(oldest);
      if (idle) dropThread(oldest, idle);
    }
  };
  const thread = active.get(key) ?? {
    session: new EncryptedScreenSession({ principal: userId, conversationId, mailbox }, transport,
      () => clearEncryptedPreview(mailbox, conversationId), releaseIfIdle),
    views: 0,
  };
  active.set(key, thread);
  clearTimeout(thread.idle);
  thread.expiresAt = undefined;
  idleThreads.delete(key);
  thread.views++;
  let released = false;
  return { session: thread.session, close: () => {
    if (released) return;
    released = true;
    thread.views--;
    releaseIfIdle();
  } };
}

export async function warmEncryptedDm(userId: string, id: string, mailbox: string): Promise<void> {
  if (document.visibilityState !== "visible" || (principal !== undefined && principal !== userId)) return;
  const key = JSON.stringify([mailbox, id]);
  if (warming.has(key) || warming.size >= 2) return;
  const request = {};
  warming.set(key, request);
  try {
    const { session, close } = await openEncryptedDm(userId, id);
    try {
      if (session.scope.mailbox !== mailbox || session.getSnapshot().phase === "ready") return;
      await session.refreshOnOpen();
      if (session.getSnapshot().phase !== "ready") return;
      const preview = lastConfirmedEncryptedPreview(session.getSnapshot().messages);
      if (preview) rememberEncryptedPreview(mailbox, id, preview);
    } finally { close(); }
  } catch { /* The selected thread can retry the read on open. */ }
  finally { if (warming.get(key) === request) warming.delete(key); }
}

/** Warm a bounded set of authorized inbox rows, once per observed activity. */
export function warmRecentEncryptedDms(userId: string, mailbox: string,
  threads: readonly { conversation_id: string; last_message_at_ms: bigint; message_count: bigint }[]): void {
  if (document.visibilityState !== "visible" || (principal !== undefined && principal !== userId)) return;
  for (const { conversation_id: id, last_message_at_ms, message_count } of threads.filter(row => row.message_count > 0n).slice(0, 2)) {
    if (warming.size >= 2) break;
    const key = JSON.stringify([mailbox, id]);
    const activity = `${last_message_at_ms}:${message_count}`;
    if (warming.has(key) || warmedActivity.get(key) === activity) continue;
    warmedActivity.delete(key);
    warmedActivity.set(key, activity);
    if (warmedActivity.size > 12) {
      const oldest = warmedActivity.keys().next().value;
      if (oldest !== undefined) warmedActivity.delete(oldest);
    }
    void warmEncryptedDm(userId, id, mailbox);
  }
}
