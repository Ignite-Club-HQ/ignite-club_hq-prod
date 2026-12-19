import type { FeatureBackendContext } from "@/live/featureRouter";
import { acknowledgeLiveVaultUpload, beginLiveVaultUpload, registerLiveVaultFile } from "@/live/features/vault";
import { candidOpt } from "@/live/features/candid";
import type { tryUploadMediaToBlobStore } from "@/live/mediaUpload";
import type { SharedAudience } from "@/live/piiVetKeys";

interface PrivateVaultUpload {
  storagePath: string;
  file: File;
  name: string;
  clubId: string;
  folderId?: string | null;
  teamId?: string | null;
  miniLeagueId?: string | null;
  competitionId?: string;
  audience?: SharedAudience;
}

/** Journal the encrypted upload and confirm its registration before sharing the file. */
export async function uploadPrivateVaultFile(
  ctx: FeatureBackendContext,
  options: PrivateVaultUpload,
  upload: typeof tryUploadMediaToBlobStore,
): Promise<string> {
  const { storagePath, file, clubId, teamId = null, miniLeagueId = null, competitionId, audience } = options;
  const id = crypto.randomUUID();
  const folderId = options.folderId ?? "";
  const name = (options.name.trim() || "Untitled").slice(0, 160);
  const mime = (file.type || "application/octet-stream").slice(0, 128);
  const uploaded = await upload({
    context: ctx,
    storagePath,
    file,
    mime,
    lock: "own",
    audience,
    competitionId,
    beforeUpload: async (ref) => {
      await beginLiveVaultUpload(ctx, {
        id,
        folder_id: folderId,
        club: clubId,
        team: candidOpt(teamId),
        mini_league_id: candidOpt(miniLeagueId),
        competition_id: candidOpt(competitionId),
        name,
        mime,
        size: BigInt(file.size),
        uploaded_by: ctx.identity.getPrincipal(),
        file_url: `https://${ref.canister}.raw.icp0.io/${ref.path}`,
        blob_ref: [ref],
        is_external_link: false,
        created_at_ms: 0n,
        deleted_at_ms: [],
        deleted_by: [],
      });
    },
  });
  if (!uploaded) {
    throw new Error("Vault uploads are not available for Internet Identity members until the media canisters are configured");
  }
  await acknowledgeLiveVaultUpload(ctx, id);
  await registerLiveVaultFile(ctx, id, folderId, clubId, teamId, name, uploaded.url, file.size, mime,
    false, uploaded.blobRef, miniLeagueId, competitionId ?? null);
  return id;
}
