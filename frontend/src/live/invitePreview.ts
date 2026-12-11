import type { FeatureBackendContext, FeatureBackendProviders } from "./featureRouter";
import { readFreshPublicTargets } from "./publicGroupReads";
import { getActiveIcpTarget } from "./targetRegistry";

async function readIcpPreview<T>(providers: FeatureBackendProviders<T>): Promise<T | null> {
  const { AnonymousIdentity } = await import("@icp-sdk/core/agent");
  const identity = new AnonymousIdentity();
  const targets = [...new Map((await readFreshPublicTargets(getActiveIcpTarget())).map(t => [t.canisterIds.club_domain, t])).values()];
  const rows = await Promise.all(targets.map(async target => {
    try { return await providers.icp({ identity, target } as FeatureBackendContext); }
    catch (error) {
      if (error instanceof Error && /failed: (Invite not found|Invite link not found|Join link not found)$/.test(error.message)) return null;
      throw error;
    }
  }));
  const found = rows.filter(r => r != null);
  if (found.length > 1) throw new Error("Invitation has multiple owners");
  return found[0] ?? null;
}

/**
 * Public bearer previews are independent of sign-in. An invitation link does
 * not say which sign-in system it belongs to, and the visitor's device default
 * says nothing about the link either, so every token is looked up in BOTH
 * places and whichever one owns it answers. The only exception is `pinv-`,
 * the secure-sign-in pending invitation's own id, which exists nowhere else.
 *
 * The token's shape never routes a lookup: real team join tokens are short
 * alphanumeric strings and were refused when routed by prefix and length.
 */
export async function readInvitePreview<T>(token: string, providers: FeatureBackendProviders<T>): Promise<T | null> {
  if (token.startsWith("pinv-")) return readIcpPreview(providers);
  const [email, icp] = await Promise.allSettled([providers.supabase(), readIcpPreview(providers)]);
  const found = [email, icp].flatMap(result => result.status === "fulfilled" && result.value != null ? [result.value] : []);
  if (found.length > 1) throw new Error("Invitation has multiple owners");
  if (found.length === 1) return found[0];
  // Nobody owns the token. If one place could not be asked, that is an
  // unverified invitation, not a missing one.
  const failure = [email, icp].find(result => result.status === "rejected") as PromiseRejectedResult | undefined;
  if (failure) throw failure.reason;
  return null;
}
