import type { FeatureBackendContext } from "../featureRouter";
import type { IcpTargetConfig } from "../targetRegistry";
import { EncryptedScreenSession } from "./screenSession";
import { DmAccessError, VetKeysDmTransport } from "./vetkeysDmTransport";
import { VetKeysDmSession } from "./vetkeysDmSession";
import { clearEncryptedPreview, clearEncryptedPreviews, clearEncryptedThread, encryptedDmMailbox } from "./encryptedPreviewMemory";

const devPiiByMessaging: Readonly<Record<string, string>> = {
  "gzgek-byaaa-aaac5-aadwq-cai": "ekzhk-jaaaa-aaac5-aadya-cai",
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
let previewAuthorization = 0;
const keySessions = new Map<string, VetKeysDmSession>();
const active = new Map<string, { session: EncryptedScreenSession; views: number }>();

export function clearDmSession(): void {
  generation++;
  principal = undefined;
  for (const { session } of active.values()) session.close();
  active.clear();
  for (const session of keySessions.values()) session.close();
  keySessions.clear();
  clearEncryptedPreviews();
}

export function retireDmAccount(account: string | null): void {
  if (account && principal === account) clearDmSession();
}

export function invalidateDmConversation(account: string, conversationId: string): void {
  if (principal !== account) return;
  previewAuthorization++;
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
  const [messaging, pii] = await Promise.all([
    connectLiveMessagingDomain(target, identity),
    connectLivePiiAccessControl(target, identity),
  ]);
  if (request !== generation || principal !== userId) throw new Error("Encrypted DM session ended");
  const authority = messaging.canisterId;
  const key = JSON.stringify([target.host, target.canisterIds.identity_access, pii.canisterId.toText(), authority.toText(), userId]);
  let keys = keySessions.get(key);
  if (!keys) {
    keys = new VetKeysDmSession(authority, userId, pii.actor);
    keySessions.set(key, keys);
  }
  return { mailbox: encryptedDmMailbox(target, userId), keys, transport: new VetKeysDmTransport(messaging.actor, keys, conversationId) };
}

async function connection(userId: string, conversationId: string, ctx?: FeatureBackendContext) {
  if (principal !== userId) {
    if (principal !== undefined) throw new Error("Encrypted DM session ended");
    principal = userId;
  }
  const request = generation;
  if (ctx) return connectDm(ctx, userId, conversationId, request);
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

export async function readEncryptedDmPreview(ctx: FeatureBackendContext, userId: string, conversationId: string) {
  const authorizedAt = previewAuthorization;
  const request = generation;
  const { mailbox, keys, transport } = await connection(userId, conversationId, ctx);
  keys.warmVerificationKey();
  try {
    const page = await transport.readPage({ latest: null }, 1);
    if (request !== generation || authorizedAt !== previewAuthorization) return undefined;
    return page.messages[0];
  } catch (error) {
    if (request === generation && authorizedAt === previewAuthorization && error instanceof DmAccessError) {
      transport.invalidate();
      clearEncryptedPreview(mailbox, conversationId);
    }
    throw error;
  }
}
