import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useKeptPageActive } from "@/components/layout/KeptPageActivity";
import { hasAdMobPlacement, type AdMobPlacementName } from "@/lib/adMobBuild";
import { useAdMobPrivacy } from "./AdMobPrivacy";
import { useAdPlacementAccess } from "./useAdPlacementAccess";

export function AdMobPlacement({ placement, clubId = null, teamId = null, container }: {
  placement: AdMobPlacementName; clubId?: string | null; teamId?: string | null; container?: HTMLElement | null;
}) {
  if (container === null) return null;
  const slot = <AdMobPlacementContent placement={placement} clubId={clubId} teamId={teamId} />;
  return container ? createPortal(slot, container) : slot;
}

function AdMobPlacementContent({ placement, clubId, teamId }: {
  placement: AdMobPlacementName; clubId: string | null; teamId: string | null;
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
  const access = useAdPlacementAccess(privacy?.account, clubId, teamId, canCheck && seen);
  const confirmed = access === "free";
  const offer = privacy?.offer;

  useEffect(() => {
    if (confirmed) offer?.();
  }, [confirmed, offer]);

  if (!canCheck || !privacy) return null;
  if (!confirmed || !privacy.allowed) return seen ? null : <div ref={probe} className="h-px" aria-hidden="true" />;
  return <NativeSlot key={JSON.stringify([privacy.account, placement, clubId, teamId])} placement={placement} config={privacy.config} />;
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
