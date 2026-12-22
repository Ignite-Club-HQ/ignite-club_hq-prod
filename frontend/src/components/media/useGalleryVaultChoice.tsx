import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { withFeatureBackend } from "@/live/featureRouter";

/** A second encryption and upload are needed only for a requested private copy. */
export function useGalleryVaultChoice(
  active: boolean, userId: string | undefined, clubId: string, teamId: string,
) {
  const enabled = Boolean(active && userId && clubId);
  const scope = JSON.stringify([userId, clubId, teamId]);
  const [selectedScope, setSelectedScope] = useState<string | null>(null);
  const allowance = useQuery({
    queryKey: ["gallery-vault-option", userId, clubId, teamId],
    enabled,
    staleTime: 60_000,
    retry: false,
    queryFn: () => withFeatureBackend("media", {
      supabase: async () => false,
      icp: async ctx => {
        const { connectLiveClubDomain } = await import("@/live/domains");
        const { actor } = await connectLiveClubDomain(ctx.target, ctx.identity);
        const result = await actor.get_media_allowance(clubId, teamId ? [teamId] : []);
        return "Ok" in result && result.Ok.premium;
      },
    }, { clubId }),
  });
  // The upload helper and Vault canister independently recheck eligibility.
  const available = enabled && allowance.isSuccess && allowance.data === true;
  useEffect(() => { setSelectedScope(null); }, [scope, available]);
  const copyToVault = available && selectedScope === scope;
  const option = available ? (
    <label className="flex cursor-pointer items-start gap-3 py-2 text-sm">
      <input type="checkbox" className="mt-1 h-4 w-4 accent-primary" checked={copyToVault}
        onChange={e => setSelectedScope(e.currentTarget.checked ? scope : null)} />
      <span>
        Also save a copy in the Vault
        <span className="block text-xs text-muted-foreground">Uses extra storage for a separately encrypted copy.</span>
      </span>
    </label>
  ) : null;
  return { copyToVault, option };
}
