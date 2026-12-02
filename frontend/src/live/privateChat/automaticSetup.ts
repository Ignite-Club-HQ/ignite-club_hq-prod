import type { FeatureBackendContext } from "../featureRouter";
import type { IcpTargetConfig } from "../targetRegistry";
import { EncryptedScreenSession } from "./screenSession";
import { VetKeysDmTransport } from "./vetkeysDmTransport";
import { VetKeysDmSession } from "./vetkeysDmSession";
import { DmSignInKeys } from "./vetkeysDmRetrieval";
import { activeDelegationId, devNativeVetKeySlot } from "../devNativeVetKeyCache";
import { onPrivateProfileSessionRetired } from "../privateProfileSession";
import { clearEncryptedPreview, clearEncryptedPreviews, clearEncryptedThread, encryptedDmMailbox } from "./encryptedPreviewMemory";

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

let principal: string | undefined;
let generation = 0;
let signInKeys: DmSignInKeys | undefined;
let signInDelegation: string | undefined;
const keySessions = new Map<string, VetKeysDmSession>();
const active = new Map<string, { session: EncryptedScreenSession; views: number }>();

export function clearDmSession(): void {
  generation++;
  principal = undefined;
  releaseDmSessions();
}

function releaseDmSessions(): void {
  for (const { session } of active.values()) session.close();
  active.clear();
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
  for (const { session } of active.values()) {
    if (session.scope.conversationId === conversationId) session.invalidate();
  }
  clearEncryptedThread(account, conversationId);
}

async function connectDm(ctx: FeatureBackendContext, userId: string, conversationId: string, request: number) {
  const { target, identity } = ctx;
  if (!isAutomaticDevTarget(target) || identity.getPrincipal().toText() !== userId) throw new Error("Encrypted DM authority unavailable");
  const { connectLiveMessagingDomain, connectLivePiiAccessControl } = await import("../domains");
  const piiConnection = connectLivePiiAccessControl(target, identity);
  const signInRelay = target.canisterIds.pii_access_control === baseDevPii ? piiConnection :
    connectLivePiiAccessControl({ ...target, canisterIds: { ...target.canisterIds, pii_access_control: baseDevPii } }, identity);
  const [messaging, pii, wrappingRelay, { DmAccountCrypto }] = await Promise.all([
    connectLiveMessagingDomain(target, identity), piiConnection, signInRelay, import('./dmAccountCrypto'),
  ]);
  if (request !== generation || principal !== userId) throw new Error("Encrypted DM session ended");
  const delegation = activeDelegationId(identity);
  if (signInKeys && signInDelegation !== delegation) {
    const { getCurrentInternetIdentity } = await import('../internetIdentityAuth');
    const current = await getCurrentInternetIdentity();
    const isCurrent = delegation ? activeDelegationId(current) === delegation : current === identity;
    if (request !== generation || !isCurrent) {
      throw new Error("Encrypted DM session ended");
    }
    if (signInKeys && signInDelegation !== delegation) releaseDmSessions();
  }
  const authority = messaging.canisterId;
  const key = JSON.stringify([target.host, target.canisterIds.identity_access, pii.canisterId.toText(), authority.toText(), userId]);
  let keys = keySessions.get(key);
  if (!keys) {
    keys = new VetKeysDmSession(authority, userId, pii.actor);
    keySessions.set(key, keys);
  }
  signInKeys ??= new DmSignInKeys(wrappingRelay.actor, identity.getPrincipal(),
    devNativeVetKeySlot(identity, target, wrappingRelay.canisterId.toText(), { kind: 'dm-sign-in' }));
  signInDelegation = delegation;
  const accountCrypto = new DmAccountCrypto(authority, identity.getPrincipal(), messaging.actor, conversationId, signInKeys);
  return { mailbox: encryptedDmMailbox(target, userId), transport: new VetKeysDmTransport(messaging.actor, keys, conversationId, accountCrypto) };
}

async function connection(userId: string, conversationId: string) {
  if (principal !== userId) {
    if (principal !== undefined) throw new Error("Encrypted DM session ended");
    principal = userId;
  }
  const request = generation;
  const { withFeatureBackend } = await import("../featureRouter");
  return withFeatureBackend("messaging", {
    supabase: async () => { throw new Error("Encrypted DM requires Internet Identity"); },
    icp: scoped => connectDm(scoped, userId, conversationId, request),
  }, { shared: "person", attempts: 1 });
}

export async function openEncryptedDm(userId: string, conversationId: string) {
  const request = generation;
  const { mailbox, transport } = await connection(userId, conversationId);
  if (request !== generation || principal !== userId) throw new Error("Encrypted DM session ended");
  const key = JSON.stringify([mailbox, conversationId]);
  const releaseIfIdle = () => {
    if (thread.session.reacting) return;
    const entry = active.get(key);
    if (!entry || entry !== thread || entry.views || entry.session.sending) return;
    active.delete(key);
    entry.session.close();
  };
  const thread = active.get(key) ?? {
    session: new EncryptedScreenSession({ principal: userId, conversationId, mailbox }, transport,
      () => clearEncryptedPreview(mailbox, conversationId), releaseIfIdle),
    views: 0,
  };
  active.set(key, thread);
  thread.views++;
  let released = false;
  return { session: thread.session, close: () => {
    if (released) return;
    released = true;
    thread.views--;
    releaseIfIdle();
  } };
}
