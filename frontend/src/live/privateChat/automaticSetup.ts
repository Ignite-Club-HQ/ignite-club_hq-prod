import { timeChatOperation } from "@/lib/chatOpenTrace";
import type { FeatureBackendContext } from "../featureRouter";
import { EncryptedScreenSession } from "./screenSession";
import { readDmPage, VetKeysDmTransport } from "./vetkeysDmTransport";
import { VetKeysDmSession } from "./vetkeysDmSession";
import { DmSignInKeys } from "./vetkeysDmRetrieval";
import { activeDelegationId, devNativeVetKeySlot } from "../devNativeVetKeyCache";
import { onPrivateProfileSessionRetired } from "../privateProfileSession";
import { clearEncryptedPreview, clearEncryptedPreviews, clearEncryptedThread, encryptedDmMailbox } from "./encryptedPreviewMemory";
import { baseDevPii, isAutomaticDevTarget, isAutomaticProdTarget } from '../chatAuthorities';
import { nativeChatKeyCache } from '../nativeChatKeyCache';
import { clearDmInboxName, clearDmInboxNames, dmInboxHasMessages } from './dmInboxNameHandoff';
import { DmAccessError } from './encryptedDmContent';

export { isAutomaticDevTarget, isAutomaticProdTarget, isNativeDmTarget } from '../chatAuthorities';

let principal: string | undefined;
let generation = 0;
let connectionEpoch = 0;
let signInKeys: DmSignInKeys | undefined;
let signInDelegation: string | undefined;
const keySessions = new Map<string, VetKeysDmSession>();
type Thread = { session: EncryptedScreenSession; views: number; idle?: ReturnType<typeof setTimeout>; expiresAt?: number };
const active = new Map<string, Thread>();
const idleThreads = new Set<string>();
const pendingTransports = new Map<string, Promise<VetKeysDmTransport>>();
const pendingConnections = new Map<string, ReturnType<typeof routeDm>>();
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
  connectionEpoch++;
  pendingConnections.clear();
  pendingTransports.clear();
  stopIdleAccessUpdates?.();
  stopIdleAccessUpdates = undefined;
  for (const session of keySessions.values()) session.close();
  keySessions.clear();
  signInKeys?.close();
  signInKeys = undefined;
  signInDelegation = undefined;
  clearEncryptedPreviews();
  clearDmInboxNames();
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
    clearDmInboxName(thread.session.scope.mailbox, conversationId);
    thread.session.invalidate();
    if (!thread.views && !thread.session.sending) dropThread(key, thread);
  }
  clearEncryptedThread(account, conversationId);
}

async function connectDm(ctx: FeatureBackendContext, userId: string, request: number) {
  const { target, identity } = ctx;
  const prod = isAutomaticProdTarget(target);
  if ((!prod && !isAutomaticDevTarget(target)) || identity.getPrincipal().toText() !== userId) {
    throw new Error("Encrypted DM authority unavailable");
  }
  const delegation = activeDelegationId(identity);
  if (keySessions.size && signInDelegation !== delegation) {
    const { getCurrentInternetIdentity } = await import('../internetIdentityAuth');
    const current = await getCurrentInternetIdentity();
    const isCurrent = delegation ? activeDelegationId(current) === delegation : current === identity;
    if (request !== generation || !isCurrent) throw new Error("Encrypted DM session ended");
    if (keySessions.size && signInDelegation !== delegation) releaseDmSessions();
  }
  const mailbox = encryptedDmMailbox(target, userId);
  const epoch = connectionEpoch;
  const current = () => request === generation && principal === userId && epoch === connectionEpoch;
  return {
    mailbox,
    current,
    async warm() {
      const { keys, accountSignIn } = await prepareDmTransport(ctx, userId, current);
      if (accountSignIn) await accountSignIn.publicKey();
      else await keys.warmVerificationKey();
    },
    getTransport(conversationId: string, loadOpeningPage: boolean) {
      const key = JSON.stringify([mailbox, conversationId]);
      let pending = pendingTransports.get(key);
      if (!pending) {
        pending = buildTransport(ctx, userId, mailbox, conversationId, current, loadOpeningPage).finally(() => {
          if (pendingTransports.get(key) === pending) pendingTransports.delete(key);
        });
        pendingTransports.set(key, pending);
      }
      return pending;
    },
  };
}

async function prepareDmTransport(ctx: FeatureBackendContext, userId: string, current: () => boolean, openingConversation?: string) {
  const { target, identity } = ctx;
  const prod = isAutomaticProdTarget(target);
  const delegation = activeDelegationId(identity);
  const cache = nativeChatKeyCache(ctx);
  const active = () => {
    if (!current()) throw new Error("Encrypted DM session ended");
  };
  const { connectLiveMessagingDomain, connectLivePiiAccessControl } = await import("../domains");
  const opening = connectLiveMessagingDomain(target, identity).then(messaging => {
    active();
    if (messaging.canisterId.toText() !== target.canisterIds.messaging_domain) throw new Error("Encrypted DM authority changed");
    const openingPage = openingConversation ? readDmPage(messaging.actor, openingConversation, { latest: null }) : undefined;
    void openingPage?.catch(() => undefined);
    return { messaging, openingPage };
  });
  const piiConnection = connectLivePiiAccessControl(target, identity);
  const wrappingConnection = prod ? undefined : target.canisterIds.pii_access_control === baseDevPii ? piiConnection :
    connectLivePiiAccessControl({ ...target, canisterIds: { ...target.canisterIds, pii_access_control: baseDevPii } }, identity);
  const [{ messaging, openingPage }, pii, wrappingRelay, accountModule] = await Promise.all([
    opening, piiConnection, wrappingConnection, prod ? undefined : import('./dmAccountCrypto'),
  ]);
  active();
  if (pii.canisterId.toText() !== target.canisterIds.pii_access_control) throw new Error("Encrypted DM authority changed");
  const authority = messaging.canisterId;
  const key = JSON.stringify([target.host, target.canisterIds.identity_access, pii.canisterId.toText(), authority.toText(), userId]);
  let keys = keySessions.get(key);
  if (!keys) {
    keys = new VetKeysDmSession(authority, userId, pii.actor, cache && {
      cache,
      async authorize(conversation) {
        if (!await messaging.actor.read_dm_vetkey_access(conversation)) throw new DmAccessError('Encrypted DM access denied');
      },
    });
    keySessions.set(key, keys);
    signInDelegation = delegation;
  }
  if (!wrappingRelay || !accountModule) {
    return { messaging, keys, openingPage, accountModule: undefined, accountSignIn: undefined, cache };
  }
  if (wrappingRelay.canisterId.toText() !== baseDevPii) throw new Error("Encrypted DM authority changed");
  signInKeys ??= new DmSignInKeys(wrappingRelay.actor, identity.getPrincipal(),
    devNativeVetKeySlot(identity, target, wrappingRelay.canisterId.toText(), { kind: 'dm-sign-in' }));
  signInDelegation = delegation;
  return { messaging, keys, openingPage, accountModule, accountSignIn: signInKeys, cache };
}

async function buildTransport(ctx: FeatureBackendContext, userId: string, mailbox: string, conversationId: string,
  current: () => boolean, loadOpeningPage: boolean) {
  const { messaging, keys, openingPage, accountModule, accountSignIn, cache } = await prepareDmTransport(
    ctx, userId, current, loadOpeningPage ? conversationId : undefined,
  );
  if (!current()) throw new Error("Encrypted DM session ended");
  const accountCrypto = accountModule && accountSignIn
    ? new accountModule.DmAccountCrypto(messaging.canisterId, ctx.identity.getPrincipal(), messaging.actor, conversationId, accountSignIn)
    : undefined;
  // Start a paid lookup only on a visible open of a known nonempty
  // conversation using the conversation-key format. DEV may use account wraps.
  const openingKey = openingPage && !accountCrypto && dmInboxHasMessages(mailbox, conversationId)
    ? keys.prepareOpeningKey(conversationId) : undefined;
  void openingKey?.catch(() => undefined);
  if (openingPage && !accountCrypto && !cache && !openingKey) void keys.warmVerificationKey().catch(() => undefined);
  return new VetKeysDmTransport(messaging.actor, keys, conversationId, accountCrypto, userId, openingPage, openingKey);
}

async function routeDm(userId: string, request: number) {
  const { withFeatureBackend } = await import("../featureRouter");
  return withFeatureBackend("messaging", {
    supabase: async () => { throw new Error("Encrypted DM requires Internet Identity"); },
    icp: scoped => connectDm(scoped, userId, request),
  }, { shared: "person", attempts: 1 });
}

function connection(userId: string) {
  if (principal !== userId) {
    if (principal !== undefined) throw new Error("Encrypted DM session ended");
    principal = userId;
  }
  let pending = pendingConnections.get(userId);
  if (!pending) {
    const request = routeDm(userId, generation);
    pending = request.finally(() => {
      if (pendingConnections.get(userId) === pending) pendingConnections.delete(userId);
    });
    pendingConnections.set(userId, pending);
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
  if (principal !== userId || active.size === 0) return undefined;
  const request = generation;
  const { mailbox, current } = await connection(userId);
  if (!current()) return undefined;
  const key = JSON.stringify([mailbox, conversationId]);
  const thread = active.get(key);
  if (!thread?.views) return undefined;
  const message = await thread.session.readAlertPreview(messageId);
  if (request !== generation || principal !== userId || active.get(key) !== thread || !thread.views) return undefined;
  return message;
}

/** Sign-in warm-up uses only authenticated connections and public verification keys. */
export async function warmEncryptedDmSignIn(userId: string): Promise<void> {
  const { current, warm } = await connection(userId);
  if (current()) await warm();
}

export async function openEncryptedDm(userId: string, conversationId: string, loadOpeningPage = false) {
  const request = generation;
  const { mailbox, getTransport, current } = await timeChatOperation("chat_dm_route", "dm", () => connection(userId));
  if (request !== generation || !current()) throw new Error("Encrypted DM session ended");
  const key = JSON.stringify([mailbox, conversationId]);
  const existing = active.get(key);
  if (existing?.expiresAt !== undefined && existing.expiresAt <= Date.now()) dropThread(key, existing);
  const transport = active.has(key) ? undefined : await timeChatOperation("chat_dm_transport", "dm", () => getTransport(conversationId, loadOpeningPage));
  if (request !== generation || !current()) throw new Error("Encrypted DM session ended");
  const releaseIfIdle = () => {
    if (!thread || thread.session.reacting) return;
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
  let thread = active.get(key);
  if (!thread) {
    if (!transport) throw new Error("Encrypted DM session ended");
    thread = {
      session: new EncryptedScreenSession({ principal: userId, conversationId, mailbox }, transport,
        () => {
          clearEncryptedPreview(mailbox, conversationId);
          clearDmInboxName(mailbox, conversationId);
        }, releaseIfIdle),
      views: 0,
    };
  }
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
