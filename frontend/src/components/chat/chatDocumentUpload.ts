import { writeOnce } from "@/live/clubScope";
import { withFeatureBackend, type FeatureBackendContext } from "@/live/featureRouter";
import { tryUploadMediaToBlobStore } from "@/live/mediaUpload";
import { uploadPrivateVaultFile } from "@/features/vault/privateVaultUpload";
import { makeVaultFileToken } from "@/lib/chatVaultLinks";

async function attachVaultDocument(
  ctx: FeatureBackendContext, file: File, clubId: string,
  scope: { teamId?: string; competitionId?: string },
): Promise<string> {
  const { teamId, competitionId } = scope;
  const ext = (file.name.split(".").pop() || "bin").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 12) || "bin";
  const scopePath = competitionId ? `competitions/${competitionId}/` : teamId ? `teams/${teamId}/` : "";
  const id = await uploadPrivateVaultFile(ctx, {
    storagePath: `clubs/${clubId}/vault/${scopePath}chat/files/${crypto.randomUUID()}.${ext}`,
    file, name: file.name, clubId, teamId, competitionId,
  }, tryUploadMediaToBlobStore);
  return makeVaultFileToken(id);
}

/** Competition authority supplies the host; never borrow the viewer's club. */
export async function uploadIcpCompetitionChatDocument(file: File, competitionId: string): Promise<string> {
  if (!competitionId) throw new Error("Choose a competition before attaching a file");
  return withFeatureBackend("vault", {
    supabase: () => { throw new Error("File sharing could not connect to ICP. Please try again."); },
    icp: async ctx => {
      const [{ connectLiveCompetitionDomain }, { unwrapCandid }] = await Promise.all([
        import("@/live/domains"), import("@/live/features/candid"),
      ]);
      const { actor } = await connectLiveCompetitionDomain(ctx.target, ctx.identity);
      const access = await unwrapCandid(actor.get_vault_access(competitionId, ctx.identity.getPrincipal()), "Check competition file access");
      if (!access.is_member || !access.can_manage || !access.club_id) {
        throw new Error("Only competition organisers can upload competition files. Ask an organiser to share this file.");
      }
      return attachVaultDocument(ctx, file, access.club_id, { competitionId });
    },
  }, writeOnce({ competitionId }));
}

export async function uploadIcpChatDocument(file: File, clubId: string, teamId?: string): Promise<string> {
  if (!clubId) throw new Error("Choose a club before attaching a file");
  return withFeatureBackend("vault", {
    supabase: () => { throw new Error("File sharing could not connect to ICP. Please try again."); },
    icp: ctx => attachVaultDocument(ctx, file, clubId, { teamId }),
  }, writeOnce({ clubId }));
}
