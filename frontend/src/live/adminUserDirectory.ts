import type { FeatureBackendContext } from "./featureRouter";
import { connectLiveIdentityAccessClientWithIdentity } from "./identityAccess";
import { unwrapCandid } from "./features/candid";
import { withReadDeadline } from "./readDeadline";
import { FriendlyQueryError } from "@/lib/friendlyQueryError";

/** Bounds the entire read, including session restoration and actor creation. */
export async function readAdminDirectoryPage<T>(read: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  try { return await withReadDeadline(read(), "User directory", 20_000, signal); }
  catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    console.warn("[admin-directory] read failed", error);
    const raw = error instanceof Error ? error.message : String(error);
    const message = /timed out|deadline/i.test(raw)
      ? "The user list took too long to load. Refresh to try again."
      : /authenticated|app admin required|session|delegation|forbidden/i.test(raw)
      ? "Your admin access couldn't be confirmed. Sign in again and retry."
      : /decode|candid|method.*not.*found|no.*method/i.test(raw)
      ? "The account service and this page don't match yet. Refresh shortly and try again."
      : "We couldn't load the user list. Refresh to try again.";
    throw new FriendlyQueryError(message, raw, error);
  }
}

export async function readAdminUserDirectory(ctx: FeatureBackendContext, query: string, after: string | null) {
  const { createLiveActor } = await import("./icpAgent");
  const { idlFactory } = await import("../lab/bindings/identity_access/declarations/identity_access.did.js");
  const { actor } = await createLiveActor<import("../lab/bindings/identity_access/declarations/identity_access.did.js")._SERVICE>(ctx.target, ctx.identity, "identity_access", "Identity", idlFactory);
  const page = await unwrapCandid(actor.list_admin_accounts(query.trim(), after ? [after] : [], 100), "Read admin user directory");
  // Candid opt is additive; legacy replies/cached rows have no deletion marker.
  // Keep every account/profile/reference intact instead of filtering old rows.
  return { ...page, items: page.items.map(row => ({ ...row, deleted: row.deleted ?? [] })) };
}

export async function updateAdminAccountStatus(ctx: FeatureBackendContext, account: string, status: "Active" | "Suspended") {
  const { client } = await connectLiveIdentityAccessClientWithIdentity(ctx.target, ctx.identity);
  try { return await client.setAccountStatus(account, status); }
  finally { client.dispose(); }
}