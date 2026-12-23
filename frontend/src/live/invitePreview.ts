import type { FeatureBackendContext, FeatureBackendProviders } from "./featureRouter";
import { readFreshPublicTargets } from "./publicGroupReads";
import { getActiveIcpTarget } from "./targetRegistry";
import { isIcpInviteToken } from "./icpInviteToken";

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
 * Public bearer previews are independent of the visitor's sign-in. Keep
 * club_domain's reserved invitation namespaces on ICP, including when the
 * invitation is revoked or the lookup fails. Unmarked older links keep the
 * existing dual lookup, with ownership decided by the responding backend.
 */
export async function readInvitePreview<T>(token: string, providers: FeatureBackendProviders<T>): Promise<T | null> {
  if (isIcpInviteToken(token)) return readIcpPreview(providers);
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
