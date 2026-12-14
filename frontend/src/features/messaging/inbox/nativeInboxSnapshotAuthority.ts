import type { FeatureBackendContext } from "@/live/featureRouter";
import { capturePrivateProfileSession } from "@/live/privateProfileSession";
import { inboxWireVersion } from "@/live/inboxWireVersion";
import { nativeChatVaultScope } from "@/live/nativeChatKeyVault";
import type { SavedInboxRow } from "./nativeInboxSnapshot";

export function inboxSnapshotOwner({ identity, target }: FeatureBackendContext): string {
  return JSON.stringify([identity.getPrincipal().toText(), target.host, target.canisterIds.identity_access,
    target.canisterIds.shard_router]);
}

export async function currentInboxSnapshotContext(account: string): Promise<FeatureBackendContext | undefined> {
  if (!nativeChatVaultScope()) return;
  const session = capturePrivateProfileSession();
  const [{ getCurrentInternetIdentity }, { getActiveIcpTarget }, { strictIcpActive }] = await Promise.all([
    import("@/live/internetIdentityAuth"), import("@/live/targetRegistry"), import("@/live/strictIcpTransport"),
  ]);
  if (!strictIcpActive()) return;
  const identity = await getCurrentInternetIdentity();
  session();
  if (identity?.getPrincipal().toText() !== account) return;
  return { identity, target: getActiveIcpTarget() };
}

export async function authorizeInboxSnapshot(ctx: FeatureBackendContext, saved: SavedInboxRow[]): Promise<boolean> {
  const active = capturePrivateProfileSession();
  const [{ readContentInScope }, { connectLiveMessagingDomain }, { unwrapCandid }] = await Promise.all([
    import("@/live/contentRouting"), import("@/live/domains"), import("@/live/features/candid"),
  ]);
  const byClub = new Map<string, SavedInboxRow[]>();
  for (const row of saved) {
    const rows = byClub.get(row.clubId) ?? [];
    rows.push(row);
    byClub.set(row.clubId, rows);
  }
  const resolved = await Promise.all([...byClub].map(async ([clubId, rows]) => ({
    owner: await readContentInScope(ctx, "messaging", { clubId }, async scoped => scoped),
    rows,
  })));
  const targets = new Map<string, (typeof resolved)[number]>();
  const viewer = ctx.identity.getPrincipal().toText();
  for (const item of resolved) {
    const { identity, target } = item.owner;
    if (identity.getPrincipal().toText() !== viewer || target.host !== ctx.target.host ||
        target.canisterIds.identity_access !== ctx.target.canisterIds.identity_access) return false;
    const key = JSON.stringify([target.host, target.canisterIds.messaging_domain]);
    const previous = targets.get(key);
    if (previous) previous.rows.push(...item.rows);
    else targets.set(key, item);
  }
  const matches = await Promise.all([...targets.values()].map(async ({ owner, rows }) => {
    const { actor } = await connectLiveMessagingDomain(owner.target, owner.identity);
    for (let index = 0; index < rows.length; index += 20) {
      const chunk = rows.slice(index, index + 20);
      const result = await unwrapCandid(actor.read_account_inbox_snapshot_versions(
        chunk.map(({ row, clubId }) => [row.id, clubId, row.type]),
      ), "Verify saved inbox");
      const actual = new Map(result.map(([id, [version]]) => [id, version ? inboxWireVersion(version) : null]));
      if (!chunk.every(({ row, version }) => actual.has(row.id) && actual.get(row.id) === version)) return false;
    }
    return true;
  }));
  active();
  return matches.every(Boolean);
}
