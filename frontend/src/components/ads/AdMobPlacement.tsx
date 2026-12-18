import { ReportAd } from "@/components/ads/ReportAd";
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

function AdMobPlacementContent(props: {
  placement: AdMobPlacementName; clubId: string | null; teamId: string | null;
}) {
  const privacy = useAdMobPrivacy();
  const keptActive = useKeptPageActive();
  if (!privacy || keptActive === false || !privacy.active || privacy.paused ||
    (privacy.age !== "unknown" && privacy.age !== "adult") || !hasAdMobPlacement(privacy.config, props.placement)) return null;
  return <EligiblePlacement key={JSON.stringify([privacy.account, props.placement, props.clubId, props.teamId])}
    {...props} privacy={privacy} />;
}

function EligiblePlacement({ placement, clubId, teamId, privacy }: {
  placement: AdMobPlacementName; clubId: string | null; teamId: string | null;
  privacy: NonNullable<ReturnType<typeof useAdMobPrivacy>>;
}) {
  const probe = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [approached, setApproached] = useState(false);
  const access = useAdPlacementAccess(privacy.account, clubId, teamId, approached);
  const confirmed = access === "free";
  const allowed = confirmed && privacy.allowed;
  const [started, setStarted] = useState(false);
  const { offer } = privacy;

  useEffect(() => {
    const element = probe.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    // This margin starts the first-party entitlement read. Google consent
    // is still offered at the actual slot, and the SDK owns native visibility.
    const nearbyObserver = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setApproached(true);
        nearbyObserver.disconnect();
      }
    }, { rootMargin: "240px 0px" });
    const visibleObserver = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setApproached(true);
      setVisible(entry.isIntersecting);
    });
    nearbyObserver.observe(element);
    visibleObserver.observe(element);
    return () => {
      nearbyObserver.disconnect();
      visibleObserver.disconnect();
    };
  }, []);

  const offered = confirmed && (visible || started);
  useLayoutEffect(() => {
    if (offered) return offer();
  }, [offered, offer]);

  useEffect(() => {
    if (!allowed || visible) setStarted(allowed);
  }, [allowed, visible]);

  return (
    <div ref={probe} className="min-h-[1px] flow-root">
      {allowed && (visible || started) && <NativeSlot placement={placement} config={privacy.config} />}
    </div>
  );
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

  return unavailable ? null : <>
    <div ref={ref} className="my-2 h-36 w-full" aria-label="Advertisement" />
    <ReportAd source="Google" placement={placement} />
  </>;
}
