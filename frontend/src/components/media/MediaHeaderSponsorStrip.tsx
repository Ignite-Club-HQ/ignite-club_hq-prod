import { ReportAd } from "@/components/ads/ReportAd";
import { AdMobPlacement } from "@/components/ads/AdMobPlacement";
import { useAdPlacementAccess } from "@/components/ads/useAdPlacementAccess";
import { useAdMobPrivacy } from "@/components/ads/AdMobPrivacy";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { withFeatureBackend } from "@/live/featureRouter";
import { getLiveClubSettings, listLiveSponsors } from "@/live/features/club";
import { getLiveAdSetting, listLiveActiveAds } from "@/live/features/insights";
import { useAuth } from "@/hooks/useAuth";
import { useAdAnalytics } from "@/hooks/useAdAnalytics";
import { useSponsorAnalytics } from "@/hooks/useSponsorAnalytics";
import { safeOpenUrl } from "@/lib/safeOpenUrl";
import { hasAdMobPlacement } from "@/lib/adMobBuild";
import { openAdLink } from "@/lib/adLinkNavigation";
import { readStripHint, writeStripHint } from "@/lib/stripContentHint";
import {
  CARD_SPONSOR_SLOT_PLACEMENT,
  SponsorSlotPresentation,
  useRotatingSponsorSlotIndex,
  useTieredSponsorSlot,
  type SponsorTier,
} from "@/components/sponsor/SponsorSlotPresentation";

const STRIP_KEY = "media_header";
const RESERVED_CLASS = "min-h-[44px]";

// Pro sponsor strip: any Pro club that opts in via clubs.media_header_sponsors_enabled.
// Defaults to OFF (column default false); toggled in Club settings.

// Pro dismiss — 24h, user+club scoped. Free clubs cannot dismiss (same as chat).
const DISMISS_TTL_MS = 24 * 60 * 60 * 1000;
const dismissKey = (userId: string | undefined, clubId: string) =>
  `ignite_media_header_sponsor_dismissed_${userId || "anon"}_${clubId}`;

interface SponsorLite {
  id: string;
  name: string;
  logo_url: string | null;
  website_url: string | null;
  tier: SponsorTier;
}

interface AppAdLite {
  id: string;
  name: string;
  image_url: string | null;
  link_url: string | null;
  ad_type: "image" | "logo_text";
  logo_url: string | null;
  headline: string | null;
}

/**
 * Slim sponsor / ad strip rendered above the Media feed.
 *
 * Render rules (triple-checked):
 *   Pro path  → A club or team with media_header_sponsors_enabled.
 *               Dismissible for 24h per user+club.
 *   Free path → Any free club, always on (mirrors messages strip). Not dismissible.
 *
 * The combined feed can use native ads when every represented club is Free.
 */
export function MediaHeaderSponsorStrip({ clubId, teamId }: { clubId?: string | null; teamId?: string | null }) {
  const adMob = useAdMobPrivacy();
  const { user } = useAuth();
  const navigate = useNavigate();
  const { trackView: trackSponsorView, trackClick: trackSponsorClick } = useSponsorAnalytics();
  const { trackView: trackAdView, trackClick: trackAdClick } = useAdAnalytics();
  const [dismissed, setDismissed] = useState(false);

  // Dismiss state for the club's sponsor strip.
  useEffect(() => {
    if (!clubId) return;
    try {
      const raw = localStorage.getItem(dismissKey(user?.id, clubId));
      if (!raw) { setDismissed(false); return; }
      const ts = parseInt(raw, 10);
      if (Number.isFinite(ts) && Date.now() - ts < DISMISS_TTL_MS) {
        setDismissed(true);
      } else {
        localStorage.removeItem(dismissKey(user?.id, clubId));
        setDismissed(false);
      }
    } catch { setDismissed(false); }
  }, [clubId, user?.id]);

  const handleDismiss = () => {
    if (!clubId) return;
    try { localStorage.setItem(dismissKey(user?.id, clubId), String(Date.now())); } catch { /* Dismissal remains in memory. */ }
    setDismissed(true);
  };



  const access = useAdPlacementAccess(user?.id, clubId, teamId, !!clubId || !!adMob);

  // Pro toggle — any Pro club that has opted in
  const { data: clubFlag, isSuccess: clubFlagOk } = useQuery({
    queryKey: ["media-header-sponsors-enabled", clubId],
    enabled: !!clubId && access === "pro",
    staleTime: 0,
    queryFn: async () => {
      const enabled = await withFeatureBackend("membership", {
        supabase: async () => {
          const { data, error } = await supabase
            .from("clubs")
            .select("id, media_header_sponsors_enabled")
            .eq("id", clubId!)
            .maybeSingle();
          if (error) throw error;
          return !!data?.media_header_sponsors_enabled;
        },
        icp: async (ctx) => {
          const settingsOpt = await getLiveClubSettings(ctx, clubId!);
          return !!settingsOpt[0]?.media_header_sponsors_enabled;
        },
      }, { clubId: clubId! });
      return { media_header_sponsors_enabled: enabled };
    },
  });
  const proEnabled = access === "pro" && !!clubFlag?.media_header_sponsors_enabled;

  // Pro sponsors
  const { data: sponsors = [], isSuccess: sponsorsOk } = useQuery({
    queryKey: ["media-header-sponsors", clubId],
    enabled: proEnabled,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      return withFeatureBackend("membership", {
        supabase: async () => {
          const { data, error } = await supabase
            .from("sponsors")
            .select("id, name, logo_url, website_url, tier")
            .eq("club_id", clubId!)
            .eq("is_active", true)
            .order("name");
          if (error) throw error;
          return (data || []) as SponsorLite[];
        },
        icp: async (ctx) =>
          (await listLiveSponsors(ctx, clubId!))
            .filter((r) => r.is_active && !r.is_team_only)
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((r): SponsorLite => ({
              id: r.id,
              name: r.name,
              logo_url: r.logo_url[0] ?? null,
              website_url: r.website_url[0] ?? null,
              tier: r.tier as SponsorTier,
            })),
      }, { clubId: clubId! });
    },
  });

  // Free app-ad placement gate — controlled by app admin in /admin/ads
  const { data: placementSettings, isSuccess: placementOk } = useQuery({
    queryKey: ["app-ad-settings", "media-header"],
    enabled: access === "free",
    staleTime: 5 * 60_000,
    queryFn: async () =>
      withFeatureBackend("analytics", {
        supabase: async () => {
          const { data, error } = await supabase
            .from("app_ad_settings")
            .select("is_enabled")
            .eq("location", "media-header")
            .maybeSingle();
          if (error) throw error;
          return data;
        },
        icp: async (ctx) => {
          const s = await getLiveAdSetting(ctx, "media-header");
          return s ? { is_enabled: s.is_enabled } : null;
        },
      }, { shared: "app" }),
  });
  const freePlacementEnabled = !!placementSettings?.is_enabled;
  const showNativeAd = access === "free" && !!adMob && hasAdMobPlacement(adMob.config, "media-header")
    && placementOk && (placementSettings === null || freePlacementEnabled);

  // Free app ads
  const { data: appAds = [], isSuccess: appAdsOk } = useQuery({
    queryKey: ["media-header-app-ads"],
    enabled: access === "free" && freePlacementEnabled,
    staleTime: 5 * 60_000,
    queryFn: async () =>
      withFeatureBackend("analytics", {
        supabase: async () => {
          const { data, error } = await supabase
            .from("app_ads")
            .select("id, name, image_url, link_url, ad_type, logo_url, headline")
            .eq("is_active", true)
            .order("display_order", { ascending: true });
          if (error) throw error;
          return (data || []) as AppAdLite[];
        },
        icp: async (ctx) =>
          (await listLiveActiveAds(ctx)).map(
            (a): AppAdLite => ({
              id: a.id,
              name: a.name,
              image_url: a.image_url[0] ?? null,
              link_url: a.link_url[0] ?? null,
              ad_type: a.ad_type as AppAdLite["ad_type"],
              logo_url: a.logo_url[0] ?? null,
              headline: a.headline[0] ?? null,
            }),
          ),
      }, { shared: "app" }),
  });

  // Tier-weighted Pro playlist
  const activeSponsor = useTieredSponsorSlot(sponsors, proEnabled);
  const showFreeAds = !!clubId && access === "free" && freePlacementEnabled;
  const adIndex = useRotatingSponsorSlotIndex(appAds.length, showFreeAds);

  const activeAd = useMemo(
    () => (showFreeAds && appAds.length > 0 ? appAds[adIndex % appAds.length] : null),
    [showFreeAds, appAds, adIndex],
  );

  // Resolution / hint bookkeeping — see events strip for rationale.
  const sponsorsReady = access === "pro" && clubFlagOk && (!proEnabled || sponsorsOk);
  const adsReady = access === "free" && placementOk && (!freePlacementEnabled || appAdsOk);
  const decisionResolved = !clubId || access === "blocked" || sponsorsReady || adsReady;

  const hasContent = !!activeSponsor || !!activeAd;
  const sponsorId = decisionResolved && clubId && !dismissed ? activeSponsor?.id : undefined;
  const adId = decisionResolved && !activeSponsor ? activeAd?.id : undefined;

  useEffect(() => {
    if (sponsorId && user?.id) trackSponsorView(sponsorId, "media_header_page", clubId);
  }, [sponsorId, user?.id, clubId, trackSponsorView]);

  useEffect(() => {
    if (adId && user?.id) trackAdView(adId, "media_header_page");
  }, [adId, user?.id, trackAdView]);

  useEffect(() => {
    if (!decisionResolved) return;
    writeStripHint(STRIP_KEY, user?.id, clubId, hasContent);
  }, [decisionResolved, hasContent, user?.id, clubId]);

  const [reserveOnLoad] = useState(() => {
    const hint = readStripHint(STRIP_KEY, user?.id, clubId ?? null);
    return hint !== false;
  });

  const renderReserved = () =>
    reserveOnLoad ? <div className={RESERVED_CLASS} aria-hidden="true" /> : null;

  // Gates
  if (!clubId) return showNativeAd ? <AdMobPlacement placement="media-header" /> : null;
  if (!decisionResolved) return renderReserved();
  if (!hasContent) return showNativeAd ? <AdMobPlacement placement="media-header" clubId={clubId} teamId={teamId} /> : null;
  if (activeSponsor && dismissed) return null;

  // Pro scope: dismissible club-sponsor row.
  if (activeSponsor) {
    return (
      <SponsorSlotPresentation
        placement={CARD_SPONSOR_SLOT_PLACEMENT}
        item={{
          kind: "sponsor",
          id: activeSponsor.id,
          name: activeSponsor.name,
          logoUrl: activeSponsor.logo_url,
          websiteUrl: activeSponsor.website_url,
          onActivate: () => {
            trackSponsorClick(activeSponsor.id, "media_header_page", clubId);
            safeOpenUrl(activeSponsor.website_url!);
          },
          onDismiss: handleDismiss,
        }}
      />
    );
  }

  // Free: house ad row
  if (activeAd) {
    return (
      <>
        <SponsorSlotPresentation
          placement={CARD_SPONSOR_SLOT_PLACEMENT}
          item={{
            kind: "ad",
            id: activeAd.id,
            name: activeAd.name,
            imageUrl: activeAd.logo_url || activeAd.image_url,
            linkUrl: activeAd.link_url,
            headline: activeAd.headline,
            onActivate: () => {
              trackAdClick(activeAd.id, "media_header_page");
              openAdLink(activeAd.link_url, navigate, { clubId });
            },
          }}
        />
        <ReportAd source="Ignite" placement="media-header" reference={activeAd.id} />
      </>
    );
  }

  return null;
}
