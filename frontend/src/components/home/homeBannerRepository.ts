import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { withFeatureBackend } from "@/live/featureRouter";
import { writeOnce } from "@/live/clubScope";
import { EMPTY_HOME_BANNER, type HomeBannerSettings } from "./homeBannerPolicy";

// This additive table is independently deployed; keep its DTO local rather
// than regenerating unrelated database types.
const bannerDb: SupabaseClient = supabase;

export async function readHomeBanner(clubId: string): Promise<HomeBannerSettings> {
  return withFeatureBackend("membership", {
    supabase: async () => {
      const { data, error } = await bannerDb.from("club_home_banners").select("enabled,image_url").eq("club_id", clubId).maybeSingle();
      if (error) throw error;
      return data ? { enabled: data.enabled === true, imageUrl: typeof data.image_url === "string" ? data.image_url : null } : EMPTY_HOME_BANNER;
    },
    icp: async ctx => {
      const { connectLiveClubDomain } = await import("@/live/domains");
      const { actor } = await connectLiveClubDomain(ctx.target, ctx.identity);
      const result = await actor.read_account_get_home_banner(clubId);
      if ("Err" in result) throw new Error(result.Err);
      return { enabled: result.Ok.enabled, imageUrl: result.Ok.image_url[0] ?? null };
    },
  }, { clubId });
}

export async function saveHomeBanner(clubId: string, settings: HomeBannerSettings): Promise<void> {
  if (settings.enabled && !settings.imageUrl) throw new Error("Choose a banner photo first.");
  await withFeatureBackend("membership", {
    supabase: async () => {
      const { error } = await bannerDb.from("club_home_banners").upsert({ club_id: clubId, enabled: settings.enabled, image_url: settings.imageUrl });
      if (error) throw error;
    },
    icp: async ctx => {
      const { connectLiveClubDomain } = await import("@/live/domains");
      const { actor } = await connectLiveClubDomain(ctx.target, ctx.identity);
      const result = await actor.save_home_banner(clubId, settings.enabled, settings.imageUrl ? [settings.imageUrl] : []);
      if ("Err" in result) throw new Error(result.Err);
    },
  }, writeOnce({ clubId }));
}

export async function uploadHomeBanner(clubId: string, file: File): Promise<string> {
  const extension = ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" } as Record<string, string>)[file.type];
  if (!extension) throw new Error("Choose a JPG, PNG or WebP photo.");
  if (file.type === "image/jpeg") {
    const { compressImage } = await import("@/lib/imageCompression");
    file = (await compressImage(file, { maxWidth: 1600, maxHeight: 1200, quality: 0.82 })).file;
  }
  const storagePath = `clubs/${clubId}/home-banners/${crypto.randomUUID()}.${extension}`;
  return withFeatureBackend("membership", {
    supabase: async () => {
      const { uploadWithinClubMediaAllowance } = await import("@/features/vault/clubMediaAllowance");
      const { error } = await uploadWithinClubMediaAllowance(clubId, file.size,
        () => supabase.storage.from("photos").upload(storagePath, file, { contentType: file.type, cacheControl: "31536000" }),
        supabase, null, { bucket: "photos", path: storagePath, file });
      if (error) throw error;
      return supabase.storage.from("photos").getPublicUrl(storagePath).data.publicUrl;
    },
    icp: async ctx => {
      const { tryUploadMediaToBlobStore } = await import("@/live/mediaUpload");
      const uploaded = await tryUploadMediaToBlobStore({ context: ctx, storagePath, file, mime: file.type });
      if (!uploaded) throw new Error("Could not upload the banner photo.");
      return uploaded.url;
    },
  }, writeOnce({ clubId }));
}