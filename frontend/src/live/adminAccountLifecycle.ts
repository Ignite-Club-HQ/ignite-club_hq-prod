import type { FeatureBackendContext } from "./featureRouter";
import { connectLiveIdentityAccessClientWithIdentity } from "./identityAccess";

export type AdminAccountState = "active" | "suspended" | "deleted";

/** Deleted wins over the held Suspended status a soft deletion applies. */
export function adminAccountState(row: { status: { Active?: null } | { Suspended?: null }; deleted?: [] | [unknown] }): AdminAccountState {
  if (row.deleted && row.deleted.length > 0) return "deleted";
  return "Active" in row.status ? "active" : "suspended";
}

export async function softDeleteAdminAccount(ctx: FeatureBackendContext, account: string) {
  const { client } = await connectLiveIdentityAccessClientWithIdentity(ctx.target, ctx.identity);
  try { return await client.softDeleteAccount(account); } finally { client.dispose(); }
}

export async function restoreAdminAccount(ctx: FeatureBackendContext, account: string) {
  const { client } = await connectLiveIdentityAccessClientWithIdentity(ctx.target, ctx.identity);
  try { return await client.restoreDeletedAccount(account); } finally { client.dispose(); }
}

/** Plain-English outcome of a refused account action; raw text is logged by the caller. */
export function adminAccountActionError(raw: unknown): string {
  const text = (raw instanceof Error ? raw.message : String(raw ?? "")).toLowerCase();
  if (text.includes("governor account") || text.includes("infrastructure service")) return "This is a system account and can't be deleted.";
  if (text.includes("your own administrator")) return "You can't delete your own admin account.";
  if (text.includes("already deleted")) return "This account is already deleted. Refresh to see it.";
  if (text.includes("is not deleted")) return "This account isn't deleted, so there's nothing to restore.";
  if (text.includes("restore it instead")) return "This account is deleted. Use Restore to bring it back.";
  if (text.includes("soft delete the account before")) return "Delete the account first; it can be removed permanently after that.";
  if (text.includes("permanently deleted")) return "This account was permanently deleted and can't be restored.";
  if (text.includes("bound deletion") || text.includes("deletion registry not pinned") || text.includes("global account erasure and recovery are deferred")) return "Permanent deletion isn't switched on for this environment yet. The account stays deleted and can still be restored.";
  if (text.includes("deletion reservation pending") || text.includes("permanent deletion in progress") || text.includes("removal already in progress")) return "A permanent deletion is already in progress for this account. Try again shortly.";
  if (text.includes("recovery pending")) return "This account is finishing an earlier change. Try again shortly.";
  if (text.includes("app admin required") || text.includes("forbidden")) return "Your admin access couldn't be confirmed. Sign in again and retry.";
  if (text.includes("unknown account")) return "This account no longer exists. Refresh the list.";
  return "That didn't work. Refresh and try again.";
}
