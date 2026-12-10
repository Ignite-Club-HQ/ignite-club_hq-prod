import { AppAdCarousel } from "@/components/AppAdCarousel";
import { MessagesSponsorCarousel } from "@/components/MessagesSponsorCarousel";
import { AdMobPlacement } from "@/components/ads/AdMobPlacement";
import { useAdPlacementAccess } from "@/components/ads/useAdPlacementAccess";
import { useAppAdSettings } from "@/components/ads/useAppAdSettings";
import { useAuth } from "@/hooks/useAuth";
import type { CarouselAdLocation } from "@/lib/adAnalyticsPlacements";

interface SponsorOrAdCarouselProps {
  location: CarouselAdLocation;
  activeClubFilter?: string | null;
  teamId?: string | null;
}

export function SponsorOrAdCarousel({ location, activeClubFilter, teamId }: SponsorOrAdCarouselProps) {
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

  if (!settings.data) return <AdMobPlacement placement={location} clubId={clubId} teamId={teamId} />;
  return <AppAdCarousel location={location} hasSponsorAds={false} nativeClubId={clubId} nativeTeamId={teamId} nativeEligible />;
}
