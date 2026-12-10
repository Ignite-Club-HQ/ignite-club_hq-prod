import { AppAdCarousel } from "@/components/AppAdCarousel";
import { MessagesSponsorCarousel } from "@/components/MessagesSponsorCarousel";
import { AdMobPlacement } from "@/components/ads/AdMobPlacement";
import { WebsiteAdSlot, type WebsiteAdPlacement } from "@/components/ads/WebsiteAdSlot";
import { useAdPlacementAccess } from "@/components/ads/useAdPlacementAccess";
import { useAppAdSettings } from "@/components/ads/useAppAdSettings";
import { useAuth } from "@/hooks/useAuth";

interface SponsorOrAdCarouselProps {
  location: WebsiteAdPlacement;
  activeClubFilter?: string | null;
  teamId?: string | null;
  nativeAdContainer?: HTMLElement | null;
}

export function SponsorOrAdCarousel({ location, activeClubFilter, teamId, nativeAdContainer }: SponsorOrAdCarouselProps) {
  const { user, initialized } = useAuth();
  const clubId = activeClubFilter ?? null;
  const access = useAdPlacementAccess(user?.id, clubId, teamId, initialized);
  const settings = useAppAdSettings(location, access === "free");

  if (!initialized || (user && access === undefined) || (access === "free" && settings.isPending)) {
    return <div className="min-h-[112px]" aria-hidden="true" />;
  }
  if (access === "pro") {
    // Home already renders a separate club sponsor section.
    return location === "home" ? null : <MessagesSponsorCarousel activeClubFilter={clubId} />;
  }
  if (!user?.id || access !== "free" || !settings.isSuccess || settings.data?.is_enabled === false) return null;

  return (
    <WebsiteAdSlot
      placement={location}
      account={user.id}
      clubId={clubId}
      teamId={teamId}
      nativeContainer={nativeAdContainer}
      previousSlot={settings.data ? (
        <AppAdCarousel
          location={location}
          hasSponsorAds={false}
          nativeClubId={clubId}
          nativeTeamId={teamId}
          nativeEligible
          nativeAdContainer={nativeAdContainer}
        />
      ) : <AdMobPlacement placement={location} clubId={clubId} teamId={teamId} container={nativeAdContainer} />}
    />
  );
}
