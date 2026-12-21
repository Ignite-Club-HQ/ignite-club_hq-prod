import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Image } from "lucide-react";
import { useIcpMediaAvailability } from "@/hooks/useIcpMediaAvailability";
import { resolveIcpBlobObjectUrl, storedIcpPrincipal } from "@/live/mediaDecrypt";
import { SecureImage } from "@/components/SecureImage";
import { fetchMediaFeedPage } from "@/features/media/mediaReadRepository";
import { Button } from '@/components/ui/button';
import { readLatestTeamAssets } from './teamLatestPhotoRead';

interface TeamLatestPhotosProps {
  teamId: string;
  photosQuery: ReturnType<typeof useTeamLatestPhotos>;
}

export function useTeamLatestPhotos(teamId: string, clubId: string, viewerId: string | undefined, enabled: boolean) {

  return useQuery({
    queryKey: ["team-latest-photos", teamId, clubId, viewerId],
    queryFn: async ({ signal }) => {
      // Routed reader: Supabase in email mode, the club's media canister in
      // ICP mode (a direct photos read is blocked for Internet Identity).
      const { withFeatureBackend } = await import('@/live/featureRouter');
      return withFeatureBackend('media', {
        supabase: async () => {
          const page = await fetchMediaFeedPage({ teamId, clubId, offset: 0, pageSize: 6, signal,
            eventId: null, competitionId: null, dateFrom: null, dateTo: null, cardId: null, cardPhotoIds: undefined });
          if (page.incomplete) throw new Error('Team photos could not be loaded');
          return page.photos;
        },
        icp: async ctx => {
          const { liveAssetSource } = await import('@/live/features/media');
          const assets = await readLatestTeamAssets(ctx, clubId, teamId, signal, rows => {
            if (storedIcpPrincipal() !== ctx.identity.getPrincipal().toText()) return;
            for (const asset of rows) {
              const source = liveAssetSource(asset);
              if (source.kind === "icp-blob") void resolveIcpBlobObjectUrl(source.url).catch(() => undefined);
            }
          });
          return assets.map(asset => {
            const source = liveAssetSource(asset);
            const url = source.kind === 'icp-blob' ? source.url : source.storagePath;
            return { id: asset.id, file_url: url, image_url: url, title: asset.kind };
          });
        },
      }, { clubId });
    },
    enabled: enabled && !!teamId && !!clubId && !!viewerId,
    staleTime: 5 * 60 * 1000,
  });

}

export function TeamLatestPhotos({ teamId, photosQuery }: TeamLatestPhotosProps) {
  const navigate = useNavigate();
  const { data = [], isLoading, isError, refetch } = photosQuery;
  const availability = useIcpMediaAvailability(data.map(photo => photo.image_url || photo.file_url));
  const photos = data.filter(photo => availability(photo.image_url || photo.file_url) !== "missing");

  if (isLoading) {
    return (
      <section className="space-y-2">
        <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">Latest Photos</h3>
        <div className="flex gap-2 overflow-x-auto pb-1 scrollbar-hide">
          {[1, 2, 3].map(i => (
            <div key={i} className="shrink-0 w-20 h-20 rounded-lg bg-muted animate-pulse" />
          ))}
        </div>
      </section>
    );
  }

  if (isError && photos.length === 0) return <Button variant="ghost" size="sm" onClick={() => refetch()}>Retry team photos</Button>;
  if (photos.length === 0) return null;

  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">Latest Photos</h3>
        <button
          onClick={() => navigate(`/media?team=${teamId}`)}
          className="text-xs text-primary hover:underline"
        >
          View all
        </button>
      </div>
      <div className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1 scrollbar-hide">
        {photos.map((photo) => {
          const imgSrc = photo.image_url || photo.file_url;
          return (
            <button
              key={photo.id}
              onClick={() => navigate(`/media?photo=${photo.id}`)}
              className="shrink-0 w-20 h-20 rounded-lg overflow-hidden border bg-card hover:border-primary/50 transition-colors active:scale-[0.97]"
            >
              {imgSrc ? (
                <SecureImage
                  src={imgSrc}
                  alt={photo.title || "Photo"}
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full bg-muted flex items-center justify-center">
                  <Image className="h-5 w-5 text-muted-foreground" />
                </div>
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
}
