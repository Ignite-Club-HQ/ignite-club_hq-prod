import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { App } from "@capacitor/app";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { adMobScopeHash, getNativeAdMobBuild, type AdMobBuild } from "@/lib/adMobBuild";
import { attachHomeAdMobFeed, prepareAdMobPrivacy } from "@/lib/adMobHomeFeed";
import { confirmOneTeamFreeClub } from "@/lib/adMobFreeClub";

const openOverlay = 'dialog[open], [role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [role="menu"][data-state="open"], [data-radix-popper-content-wrapper]';
const optedInScopes = new Set<string>();

function homeIsClear() {
  const focused = document.activeElement;
  return document.visibilityState === "visible" && !document.querySelector(openOverlay)
    && !focused?.matches("input, textarea, select, [contenteditable=true]");
}

function HomeAdMobFeed({ config, confirmedUntil, scope, recheckAccess }: {
  config: AdMobBuild; confirmedUntil: number; scope: string; recheckAccess: () => Promise<boolean>;
}) {
  const [foreground, setForeground] = useState(false);
  const [clear, setClear] = useState(false);
  const [adsAllowed, setAdsAllowed] = useState(false);
  const [showPrivacyOptions, setShowPrivacyOptions] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [expired, setExpired] = useState(false);
  const placement = useRef<HTMLDivElement>(null);
  const feed = useRef<AbortController | null>(null);
  const syncFeedVisibility = useRef<(() => void) | null>(null);
  const lifetime = useRef<AbortController | null>(null);
  const checkedOnEntry = useRef(false);
  const validUntil = useRef(confirmedUntil);
  validUntil.current = confirmedUntil;

  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    let receivedState = false;
    const observation = App.addListener("appStateChange", ({ isActive }) => {
      receivedState = true;
      if (!controller.signal.aborted) {
        setForeground(isActive);
        if (!isActive) {
          feed.current?.abort();
          setAdsAllowed(false);
          checkedOnEntry.current = false;
        }
      }
    });
    void observation.then(() => App.getState()).then(({ isActive }) => {
      if (!controller.signal.aborted && !receivedState) setForeground(isActive);
    }).catch(() => undefined);
    const update = () => {
      setClear(homeIsClear());
      syncFeedVisibility.current?.();
    };
    const observer = new MutationObserver(update);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-state", "open"] });
    document.addEventListener("visibilitychange", update);
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", update);
    update();
    return () => {
      controller.abort();
      observer.disconnect();
      document.removeEventListener("visibilitychange", update);
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", update);
      void observation.then((handle) => handle.remove()).catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    const remaining = Math.min(config.expiresAt, confirmedUntil) - Date.now();
    setExpired(remaining <= 0);
    if (remaining <= 0) return;
    const timer = window.setTimeout(() => {
      feed.current?.abort();
      setExpired(true);
    }, remaining);
    return () => window.clearTimeout(timer);
  }, [config.expiresAt, confirmedUntil]);

  const slotOpen = foreground && !expired && adsAllowed && !busy && !notice;
  useLayoutEffect(() => {
    const slot = placement.current;
    if (!slotOpen || !slot) return;
    const controller = new AbortController();
    feed.current = controller;
    const eligible = () => slot.isConnected
      && Date.now() < Math.min(config.expiresAt, validUntil.current);
    void import("@capacitor-community/admob").then((sdk) => {
      if (controller.signal.aborted) return;
      syncFeedVisibility.current = attachHomeAdMobFeed(sdk, config, slot, controller.signal, eligible, homeIsClear, () => {
        if (controller.signal.aborted) return;
        setNotice("An ad is unavailable right now.");
        controller.abort();
      });
    }).catch(() => {
      if (!controller.signal.aborted) setNotice("Advertising is unavailable on this build.");
    });
    return () => {
      syncFeedVisibility.current = null;
      controller.abort();
    };
  }, [config, slotOpen]);

  const updatePrivacy = useCallback(async (action: "join" | "manage" | "refresh") => {
    const controller = lifetime.current;
    if (!controller || controller.signal.aborted || !foreground || !homeIsClear()
      || Date.now() >= Math.min(config.expiresAt, validUntil.current)) return;
    feed.current?.abort();
    setBusy(true);
    setNotice("");
    setAdsAllowed(false);
    const isActive = () => !controller.signal.aborted && document.visibilityState === "visible"
      && Date.now() < Math.min(config.expiresAt, validUntil.current);
    try {
      if (!await recheckAccess() || !isActive()) return;
      const sdk = await import("@capacitor-community/admob");
      if (!isActive()) return;
      if (action === "manage") await sdk.AdMob.showPrivacyOptionsForm();
      if (!isActive()) return;
      const info = action === "join"
        ? await prepareAdMobPrivacy(sdk, isActive)
        : await sdk.AdMob.requestConsentInfo({ tagForUnderAgeOfConsent: false });
      if (!isActive()) return;
      const privacyOptions = info.privacyOptionsRequirementStatus;
      setShowPrivacyOptions(privacyOptions === "REQUIRED");
      const allowed = info.canRequestAds === true
        && (privacyOptions === "REQUIRED" || privacyOptions === "NOT_REQUIRED")
        && [sdk.AdmobConsentStatus.OBTAINED, sdk.AdmobConsentStatus.NOT_REQUIRED].includes(info.status);
      if (action === "join" && allowed) optedInScopes.add(scope);
      setAdsAllowed(allowed && optedInScopes.has(scope));
      if (!allowed) setNotice("Ads are paused. Check your advertising privacy choices.");
    } catch {
      if (isActive()) setNotice("Advertising privacy options are temporarily unavailable.");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }, [config.expiresAt, foreground, recheckAccess, scope]);

  useEffect(() => {
    if (!foreground || !clear || expired || busy || checkedOnEntry.current || !optedInScopes.has(scope)) return;
    checkedOnEntry.current = true;
    void updatePrivacy("refresh");
  }, [foreground, clear, expired, busy, scope, updatePrivacy]);

  if (expired) return null;
  return (
    <section aria-label="Advertising" className="mb-3 rounded-lg border p-2">
      {slotOpen && <div ref={placement} style={{ height: 144 }} />}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {notice && <p role="status" className="mr-auto text-xs text-muted-foreground">{notice}</p>}
        {showPrivacyOptions && (
          <Button size="sm" variant="ghost" disabled={busy || !foreground || !clear} onClick={() => void updatePrivacy("manage")}>
            Ad privacy options
          </Button>
        )}
        {!adsAllowed || notice ? (
          <Button size="sm" variant="ghost" disabled={busy || !foreground || !clear} onClick={() => {
            checkedOnEntry.current = true;
            void updatePrivacy("join");
          }}>
            {busy ? "Checking privacy choices…" : "Show pilot ads"}
          </Button>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => {
            feed.current?.abort();
            optedInScopes.delete(scope);
            setNotice("");
            setAdsAllowed(false);
          }}>Pause ads</Button>
        )}
      </div>
    </section>
  );
}

export default function HomeAdMobPlacement({ account, profile, club }: { account: string; profile: string; club: string }) {
  const config = getNativeAdMobBuild();
  const access = useQuery({
    queryKey: ["admob-home-access", account, profile, club],
    enabled: !!config && config.expiresAt > Date.now(),
    retry: false,
    gcTime: 0,
    refetchInterval: 30_000,
    staleTime: 0,
    queryFn: async () => {
      if (!config) return null;
      const scope = await adMobScopeHash(account, profile, club);
      if (!config.scopes.includes(scope) || !await confirmOneTeamFreeClub(account, club)) return null;
      return { scope, confirmedUntil: Date.now() + 60_000 };
    },
  });
  const { refetch } = access;
  const recheckAccess = useCallback(async () => {
    const result = await refetch({ cancelRefetch: false });
    return result.isSuccess && !!result.data && result.data.confirmedUntil > Date.now();
  }, [refetch]);
  if (!config || access.isError || !access.data || access.data.confirmedUntil <= Date.now() || !access.isFetchedAfterMount) return null;
  return <HomeAdMobFeed config={config} {...access.data} recheckAccess={recheckAccess} />;
}
