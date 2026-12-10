import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { AnonymousIdentity } from "@icp-sdk/core/agent";
import { Capacitor } from "@capacitor/core";
import { AdMobPlacement } from "@/components/ads/AdMobPlacement";
import { useAdMobPrivacy } from "@/components/ads/AdMobPrivacy";
import { useKeptPageActive } from "@/components/layout/KeptPageActivity";
import { useAdAnalytics } from "@/hooks/useAdAnalytics";
import { carouselAdContexts } from "@/lib/adAnalyticsPlacements";
import { hasAdMobPlacement } from "@/lib/adMobBuild";
import { safeOpenUrl } from "@/lib/safeOpenUrl";
import { useRotatingSponsorSlotIndex } from "@/components/sponsor/SponsorSlotPresentation";
import { getActiveIcpTarget } from "@/live/targetRegistry";
import { isSignedInWithEmail } from "@/live/loadBackendRouting";

export type WebsiteAdPlacement = "home" | "schedule" | "messages";

export function isWebsiteAdPlacement(location: string): location is WebsiteAdPlacement {
  return location === "home" || location === "schedule" || location === "messages";
}

const REFRESH_MS = 30_000;
const MAX_CACHE_MS = 2 * REFRESH_MS;
const publicIdentity = new AnonymousIdentity();

function safeHttps(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

async function readBookings(target: ReturnType<typeof getActiveIcpTarget>) {
  const { connectLiveInsightsDomain } = await import("@/live/domains");
  const { actor } = await connectLiveInsightsDomain(target, publicIdentity);
  const { enabled, ads } = await actor.get_website_ad_inventory();
  return {
    enabled,
    ads: ads.filter(({ creative }) => safeHttps(creative.artwork_url) && safeHttps(creative.link_url))
      .sort((a, b) => a.id.localeCompare(b.id)),
  };
}

export function WebsiteAdSlot({ placement, account, clubId, nativeContainer, previousSlot }: {
  placement: WebsiteAdPlacement;
  account: string;
  clubId: string | null;
  nativeContainer?: HTMLElement | null;
  previousSlot: ReactNode;
}) {
  const routeActive = useKeptPageActive() !== false;
  const privacy = useAdMobPrivacy();
  const target = getActiveIcpTarget();
  const bookings = useQuery({
    queryKey: ["website-ad-bookings", target.host, target.canisterIds.insights_domain],
    enabled: routeActive && !!target.canisterIds.insights_domain,
    queryFn: () => readBookings(target),
    retry: false,
    staleTime: REFRESH_MS,
    refetchInterval: REFRESH_MS,
  });
  const now = Date.now();
  const cacheExpiresAt = bookings.dataUpdatedAt + MAX_CACHE_MS;
  const matching = now < cacheExpiresAt ? (bookings.data?.ads ?? []).filter(({ creative }) =>
    creative.placements.includes(placement)
    && Number(creative.paid_from_ms) <= now
    && now < Number(creative.paid_until_ms),
  ) : [];

  const scope = useQuery({
    queryKey: ["admob-access", account, clubId],
    enabled: routeActive && matching.length > 0,
    queryFn: async () => {
      const { confirmAdMobFreeScope } = await import("@/lib/adMobFreeClub");
      return await confirmAdMobFreeScope(account, clubId) ? Date.now() + MAX_CACHE_MS : 0;
    },
    retry: false,
    staleTime: REFRESH_MS,
    refetchInterval: REFRESH_MS,
  });
  const scopeExpiresAt = scope.data ?? 0;
  const nextChange = Math.min(cacheExpiresAt, scopeExpiresAt,
    ...matching.map(({ creative }) => Number(creative.paid_until_ms)));
  const [, refresh] = useState(0);

  useEffect(() => {
    const delay = nextChange - Date.now();
    if (delay <= 0) return;
    const timer = window.setTimeout(() => refresh(value => value + 1), delay);
    return () => window.clearTimeout(timer);
  }, [nextChange]);

  const showPaid = routeActive && matching.length > 0 && scope.isSuccess && now < scopeExpiresAt;
  const index = useRotatingSponsorSlotIndex(matching.length, showPaid);
  const booking = showPaid ? matching[index % matching.length] : undefined;
  const { trackView, trackClick } = useAdAnalytics();
  const slot = useRef<HTMLAnchorElement>(null);
  const bookingId = booking?.id;
  const context = carouselAdContexts[placement];
  // The legacy analytics table only accepts IDs from its own App Ads catalogue.
  const canTrack = !isSignedInWithEmail();

  useEffect(() => {
    if (!canTrack || !bookingId || !slot.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting || document.visibilityState !== "visible") return;
      observer.disconnect();
      trackView(bookingId, context);
    }, { threshold: 0.5 });
    observer.observe(slot.current);
    return () => observer.disconnect();
  }, [bookingId, canTrack, context, trackView]);

  if (!routeActive) return null;
  if (booking) {
    const { creative } = booking;
    return (
      <a
        ref={slot}
        href={creative.link_url}
        target="_blank"
        rel="noopener noreferrer"
        onClick={event => {
          if (canTrack) trackClick(booking.id, context);
          if (Capacitor.isNativePlatform()) {
            event.preventDefault();
            void safeOpenUrl(creative.link_url);
          }
        }}
        className="block overflow-hidden rounded-lg border bg-card text-card-foreground focus-visible:ring-2"
      >
        <img
          src={creative.artwork_url}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          className="h-28 w-full object-contain"
        />
        <span className="block px-3 py-1 text-sm">
          <span className="mr-2 text-xs text-muted-foreground">Advertisement</span>
          {creative.headline[0] || creative.name}
        </span>
      </a>
    );
  }
  if (bookings.isLoading || (matching.length > 0 && scope.isPending)) return null;
  if (!bookings.data?.enabled) return previousSlot;
  if (privacy && hasAdMobPlacement(privacy.config, placement)) {
    return <AdMobPlacement placement={placement} clubId={clubId} container={nativeContainer} />;
  }
  return previousSlot;
}
