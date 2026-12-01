import type { FeatureBackendContext } from "../featureRouter";
import type { IcpTargetConfig } from "../targetRegistry";
import { EncryptedScreenSession } from "./screenSession";
import { VetKeysDmTransport } from "./vetkeysDmTransport";
import { VetKeysDmSession } from "./vetkeysDmSession";
import { clearEncryptedPreview, clearEncryptedPreviews, clearEncryptedThread } from "./encryptedPreviewMemory";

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
const keySessions = new Map<string, VetKeysDmSession>();
const active = new Set<EncryptedScreenSession>();

export function clearDmSession(): void {
  generation++;
  principal = undefined;
  for (const screen of active) screen.close();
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
  for (const session of keySessions.values()) session.invalidate(conversationId);
  for (const screen of active) {
    if (screen.scope.conversationId === conversationId) screen.invalidate();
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
  return new VetKeysDmTransport(messaging.actor, keys, conversationId);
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
  const transport = await connection(userId, conversationId);
  if (request !== generation || principal !== userId) throw new Error("Encrypted DM session ended");
  const session = new EncryptedScreenSession({ principal: userId, conversationId }, transport,
    () => clearEncryptedPreview(userId, conversationId));
  active.add(session);
  return { session, close: () => { active.delete(session); session.close(); } };
}

export async function readEncryptedDmPreview(ctx: FeatureBackendContext, userId: string, conversationId: string) {
  const transport = await connection(userId, conversationId, ctx);
  try {
    return (await transport.readPage({ latest: null }, 1)).messages[0];
  } catch (error) {
    transport.invalidate();
    clearEncryptedPreview(userId, conversationId);
    throw error;
  }
}
