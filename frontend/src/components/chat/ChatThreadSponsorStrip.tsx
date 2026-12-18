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
import { openAdLink } from "@/lib/adLinkNavigation";
import { hasAdMobPlacement } from "@/lib/adMobBuild";
import {
  CHAT_THREAD_SPONSOR_SLOT_PLACEMENT,
  SponsorSlotPresentation,
  useRotatingSponsorSlotIndex,
  useTieredSponsorSlot,
  type SponsorTier,
} from "@/components/sponsor/SponsorSlotPresentation";

// Pro club sponsor strip dismissal — 24h hide, user+club scoped.
// Free clubs (app ads) cannot dismiss.
const DISMISS_TTL_MS = 24 * 60 * 60 * 1000;
const dismissKey = (userId: string | undefined, clubId: string) =>
  `ignite_chat_sponsor_dismissed_${userId || "anon"}_${clubId}`;

interface ChatThreadSponsorStripProps {
  /** The club this chat thread belongs to. Pass `null` for DMs / unscoped chats — strip will hide. */
  clubId: string | null | undefined;
  teamId?: string | null;
}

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
  description: string | null;
  ad_type: "image" | "logo_text";
  logo_url: string | null;
  headline: string | null;
}

/**
 * Slim sponsor/ad strip rendered at the top of a chat thread.
 *
 * Club sponsors and Ignite-managed ads use the club and app display settings.
 * Native AdMob can separately fill an empty slot in a verified Free club.
 *
 * Lives as a sibling ABOVE the Virtuoso scroller — never inside it, never sticky,
 * never blurred. Zero impact on chat virtualisation.
 */
export function ChatThreadSponsorStrip({ clubId, teamId }: ChatThreadSponsorStripProps) {
  const { user } = useAuth();
  const adMob = useAdMobPrivacy()?.config;
  const nativeIndependent = !!adMob && adMob.chatThreadMode === "independent" && hasAdMobPlacement(adMob, "chat-thread");
  const navigate = useNavigate();
  const { trackView: trackSponsorView, trackClick: trackSponsorClick } = useSponsorAnalytics();
  const { trackView: trackAdView, trackClick: trackAdClick } = useAdAnalytics();
  const [dismissed, setDismissed] = useState(false);

  // Load dismissal state (Pro-only feature, but we read it whenever clubId/user changes)
  useEffect(() => {
    if (!clubId) return;
    try {
      const raw = localStorage.getItem(dismissKey(user?.id, clubId));
      if (!raw) {
        setDismissed(false);
        return;
      }
      const ts = parseInt(raw, 10);
      if (Number.isFinite(ts) && Date.now() - ts < DISMISS_TTL_MS) {
        setDismissed(true);
      } else {
        localStorage.removeItem(dismissKey(user?.id, clubId));
        setDismissed(false);
      }
    } catch {
      setDismissed(false);
    }
  }, [clubId, user?.id]);

  const handleDismiss = () => {
    if (!clubId) return;
    try {
      localStorage.setItem(dismissKey(user?.id, clubId), String(Date.now()));
    } catch {
      // ignore quota errors
    }
    setDismissed(true);
  };

  // 1. Club-level opt-in
  const { data: clubFlag } = useQuery({
    queryKey: ["club-chat-thread-ads-enabled", clubId],
    enabled: !!clubId,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const enabled = await withFeatureBackend("membership", {
        supabase: async () => {
          const { data, error } = await supabase
            .from("clubs")
            .select("id, chat_thread_ads_enabled")
            .eq("id", clubId!)
            .maybeSingle();
          if (error) throw error;
          return !!data?.chat_thread_ads_enabled;
        },
        icp: async (ctx) => {
          const settingsOpt = await getLiveClubSettings(ctx, clubId!);
          return !!settingsOpt[0]?.chat_thread_ads_enabled;
        },
      }, { clubId: clubId! });
      return { chat_thread_ads_enabled: enabled };
    },
  });

  const clubEnabled = !!clubFlag?.chat_thread_ads_enabled;

  // 2. App-level placement enabled?
  const { data: placementSettings, isSuccess: placementResolved } = useQuery({
    queryKey: ["app-ad-settings", "chat-thread"],
    enabled: !!clubId && (clubEnabled || nativeIndependent),
    staleTime: 5 * 60_000,
    queryFn: async () =>
      withFeatureBackend("analytics", {
        supabase: async () => {
          const { data, error } = await supabase
            .from("app_ad_settings")
            .select("is_enabled")
            .eq("location", "chat-thread")
            .maybeSingle();
          if (error) throw error;
          return data;
        },
        icp: async (ctx) => {
          const s = await getLiveAdSetting(ctx, "chat-thread");
          return s ? { is_enabled: s.is_enabled } : null;
        },
      }, { shared: "app" }),
  });

  const placementEnabled = !!placementSettings?.is_enabled;

  const access = useAdPlacementAccess(user?.id, clubId, teamId,
    !!clubId && ((clubEnabled && placementEnabled) || nativeIndependent));
  // 4a. Pro path — fetch this club's active sponsors (with tier for weighted rotation)
  const { data: sponsors = [] } = useQuery({
    queryKey: ["chat-thread-strip-sponsors", clubId],
    enabled: clubEnabled && placementEnabled && access === "pro",
    staleTime: 5 * 60_000,
    queryFn: async () =>
      withFeatureBackend("membership", {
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
      }, { clubId: clubId! }),
  });

  // 4b. Free path — fetch active app ads
  const { data: appAds = [], isSuccess: appAdsResolved } = useQuery({
    queryKey: ["chat-thread-strip-app-ads"],
    enabled: clubEnabled && placementEnabled && access === "free",
    staleTime: 5 * 60_000,
    queryFn: async () =>
      withFeatureBackend("analytics", {
        supabase: async () => {
          const { data, error } = await supabase
            .from("app_ads")
            .select("id, name, image_url, link_url, description, ad_type, logo_url, headline")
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
              description: a.description[0] ?? null,
              ad_type: a.ad_type as AppAdLite["ad_type"],
              logo_url: a.logo_url[0] ?? null,
              headline: a.headline[0] ?? null,
            }),
          ),
      }, { shared: "app" }),
  });

  const stripEnabled = !!clubId && clubEnabled && placementEnabled;
  const activeSponsor = useTieredSponsorSlot(sponsors, stripEnabled && access === "pro" && !dismissed);
  const showFreeAds = stripEnabled && access === "free";
  const adIndex = useRotatingSponsorSlotIndex(appAds.length, showFreeAds);

  const activeAd = useMemo(
    () => (showFreeAds && appAds.length > 0 ? appAds[adIndex % appAds.length] : null),
    [showFreeAds, appAds, adIndex],
  );

  // Track impressions
  const sponsorId = activeSponsor?.id;
  const adId = activeAd?.id;
  useEffect(() => {
    if (sponsorId && user?.id) {
      trackSponsorView(sponsorId, "chat_thread_page", clubId);
    }
  }, [sponsorId, user?.id, clubId, trackSponsorView]);

  useEffect(() => {
    if (adId && user?.id) {
      trackAdView(adId, "chat_thread_page");
    }
  }, [adId, user?.id, trackAdView]);

  // Wait for the house ad decision before offering the same space to AdMob.
  if (!activeSponsor && !activeAd) {
    const existingSlotEmpty = showFreeAds && appAdsResolved;
    const independent = nativeIndependent && !!clubFlag && placementResolved && placementSettings?.is_enabled !== false
      && (!clubEnabled || placementSettings === null);
    return access === "free" && clubId && adMob && hasAdMobPlacement(adMob, "chat-thread") && (existingSlotEmpty || independent)
      ? <AdMobPlacement placement="chat-thread" clubId={clubId} teamId={teamId} /> : null;
  }

  // Pro club: sponsor row
  if (activeSponsor) {
    return (
      <SponsorSlotPresentation
        placement={CHAT_THREAD_SPONSOR_SLOT_PLACEMENT}
        item={{
          kind: "sponsor",
          id: activeSponsor.id,
          name: activeSponsor.name,
          logoUrl: activeSponsor.logo_url,
          websiteUrl: activeSponsor.website_url,
          onActivate: () => {
            trackSponsorClick(activeSponsor.id, "chat_thread_page", clubId);
            safeOpenUrl(activeSponsor.website_url!);
          },
          onDismiss: handleDismiss,
        }}
      />
    );
  }

  // Free club: app ad row
  if (activeAd) {
    return (
      <>
        <SponsorSlotPresentation
          placement={CHAT_THREAD_SPONSOR_SLOT_PLACEMENT}
          item={{
            kind: "ad",
            id: activeAd.id,
            name: activeAd.name,
            imageUrl: activeAd.logo_url || activeAd.image_url,
            linkUrl: activeAd.link_url,
            headline: activeAd.headline,
            onActivate: () => {
              trackAdClick(activeAd.id, "chat_thread_page");
              openAdLink(activeAd.link_url, navigate, { clubId });
            },
          }}
        />
        <ReportAd source="Ignite" placement="chat-thread" reference={activeAd.id} />
      </>
    );
  }

  return null;
}
