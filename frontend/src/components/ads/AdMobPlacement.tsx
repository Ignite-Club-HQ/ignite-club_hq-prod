import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { useKeptPageActive } from "@/components/layout/KeptPageActivity";
import { hasAdMobPlacement, type AdMobPlacementName } from "@/lib/adMobBuild";
import { useAdMobPrivacy } from "./AdMobPrivacy";

export function AdMobPlacement({ placement, clubId = null, container }: {
  placement: AdMobPlacementName; clubId?: string | null; container?: HTMLElement | null;
}) {
  if (container === null) return null;
  const slot = <AdMobPlacementContent placement={placement} clubId={clubId} />;
  return container ? createPortal(slot, container) : slot;
}

function AdMobPlacementContent({ placement, clubId }: {
  placement: AdMobPlacementName; clubId: string | null;
}) {
  const privacy = useAdMobPrivacy();
  const keptActive = useKeptPageActive();
  const canCheck = !!privacy && keptActive !== false && privacy.active && !privacy.paused
    && (privacy.age === "unknown" || privacy.age === "adult") && hasAdMobPlacement(privacy.config, placement);
  const probe = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (!canCheck || seen || !probe.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setSeen(true);
    });
    observer.observe(probe.current);
    return () => observer.disconnect();
  }, [canCheck, seen]);
  const scope = useQuery({
    queryKey: ["admob-access", privacy?.account, clubId],
    enabled: canCheck && seen,
    retry: false,
    staleTime: 30_000,
    refetchInterval: 30_000,
    queryFn: async () => {
      const { confirmAdMobFreeScope } = await import("@/lib/adMobFreeClub");
      return await confirmAdMobFreeScope(privacy!.account, clubId) ? Date.now() + 60_000 : 0;
    },
  });
  const [expired, setExpired] = useState(false);
  const expiresAt = scope.data ?? 0;
  const confirmed = canCheck && scope.isSuccess && expiresAt > Date.now() && !expired;
  const offer = privacy?.offer;

  useEffect(() => {
    const remaining = expiresAt - Date.now();
    setExpired(remaining <= 0);
    if (remaining > 0) {
      const timer = window.setTimeout(() => setExpired(true), remaining);
      return () => window.clearTimeout(timer);
    }
  }, [expiresAt]);

  useEffect(() => {
    if (confirmed) offer?.();
  }, [confirmed, offer]);

  if (!canCheck || !privacy) return null;
  if (!confirmed || !privacy.allowed) return seen ? null : <div ref={probe} className="h-px" aria-hidden="true" />;
  return <NativeSlot key={JSON.stringify([privacy.account, placement, clubId])} placement={placement} config={privacy.config} />;
}

function NativeSlot({ placement, config }: {
  placement: AdMobPlacementName; config: NonNullable<ReturnType<typeof useAdMobPrivacy>>["config"];
}) {
  const [unavailable, setUnavailable] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const slotKey = useId();

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || unavailable) return;
    const controller = new AbortController();
    let detach: (() => void) | undefined;
    const fail = () => {
      if (!controller.signal.aborted) setUnavailable(true);
    };
    void Promise.all([import("@capacitor-community/admob"), import("@/lib/adMobNativeFeed")])
      .then(([sdk, { attachAdMobSlot }]) => {
        if (!controller.signal.aborted) detach = attachAdMobSlot(sdk, config, placement, slotKey, element, fail);
      }).catch(fail);
    return () => {
      controller.abort();
      detach?.();
    };
  }, [config, placement, slotKey, unavailable]);

  return unavailable ? null : <div ref={ref} className="my-2 h-36 w-full" aria-label="Advertisement" />;
}
