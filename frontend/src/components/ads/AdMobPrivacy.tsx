import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { App } from "@capacitor/app";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { AdMobBuild } from "@/lib/adMobBuild";
import { isIcpProviderMounted } from "@/live/authBackendMode";
import { advertisingSettingKey, allowsAdvertising, useAdvertisingSwitch } from "./useAdvertisingSwitch";

type AgeGroup = "unknown" | "adult" | "minor" | "undisclosed";
type PrivacyStatus = { allowed: boolean; options: boolean };
const blocked = { allowed: false, options: false };
let iosTrackingRequest: Promise<void> | undefined;

async function allowsIosAds(adMob: typeof import("@capacitor-community/admob").AdMob,
  mayPrompt: boolean, current: () => boolean) {
  const { status } = await adMob.trackingAuthorizationStatus();
  if (!current()) return false;
  if (status !== "notDetermined" || !mayPrompt) return status === "authorized";
  iosTrackingRequest ??= adMob.requestTrackingAuthorization().finally(() => { iosTrackingRequest = undefined; });
  await iosTrackingRequest;
  if (!current()) return false;
  const latest = await adMob.trackingAuthorizationStatus();
  return current() && latest.status === "authorized";
}

interface AdMobPrivacyContext {
  config: AdMobBuild | null;
  account: string;
  age: AgeGroup;
  paused: boolean;
  active: boolean;
  allowed: boolean;
  options: boolean;
  busy: boolean;
  commercial: boolean;
  watchFree: () => () => void;
  offer: () => () => void;
  chooseAge: (age: Exclude<AgeGroup, "unknown">) => void;
  pause: (value: boolean) => void;
  manage: () => void;
}

const PrivacyContext = createContext<AdMobPrivacyContext | null>(null);

export function useAdMobPrivacy() {
  const value = useCommercialPrivacy();
  return value?.config ? value as AdMobPrivacyContext & { config: AdMobBuild } : null;
}

export function useCommercialPrivacy() {
  return useContext(PrivacyContext);
}

function readPreference(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function writePreference(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* Keep the choice for this session. */ }
}

function readAge(key: string): AgeGroup {
  const value = readPreference(key);
  return value === "adult" || value === "minor" || value === "undisclosed" ? value : "unknown";
}

function AgeChoices({ choose }: { choose: AdMobPrivacyContext["chooseAge"] }) {
  return (
    <div className="grid gap-2">
      <Button variant="outline" onClick={() => choose("minor")}>Under 18</Button>
      <Button variant="outline" onClick={() => choose("adult")}>18 or older</Button>
      <Button variant="ghost" onClick={() => choose("undisclosed")}>Prefer not to say</Button>
    </div>
  );
}

export function AdMobPrivacyProvider({ config, account, scope, children }: {
  config: AdMobBuild | null; account: string; scope: string; children: ReactNode;
}) {
  const key = `ignite-ad-privacy-v1:${scope}`;
  const [age, setAge] = useState(() => readAge(`${key}:age`));
  const [paused, setPaused] = useState(() => readPreference(`${key}:paused`) === "true");
  const [active, setActive] = useState(false);
  const [freeSlots, setFreeSlots] = useState(0);
  const [nativeSlots, setNativeSlots] = useState(0);
  const watchFree = useCallback(() => {
    setFreeSlots(count => count + 1);
    return () => setFreeSlots(count => count - 1);
  }, []);
  const offer = useCallback(() => {
    setNativeSlots(count => count + 1);
    return () => setNativeSlots(count => count - 1);
  }, []);
  // Only authenticated, foreground Free contexts may start a control read.
  // Never load Google to determine age, membership, or the remote setting.
  const platform = isIcpProviderMounted() ? config?.platform : undefined;
  const enabled = useAdvertisingSwitch(active && !paused && freeSlots > 0 &&
    (age === "unknown" || age === "adult"), platform);
  const commercial = enabled && age === "adult";
  const requested = commercial && !!config && nativeSlots > 0;
  const [deferred, setDeferred] = useState(false);
  const [privacy, setPrivacy] = useState<PrivacyStatus>(blocked);
  const [trackingAllowed, setTrackingAllowed] = useState<boolean | null>(null);
  const [optionsRequired, setOptionsRequired] = useState(() => readPreference(`${key}:options`) === "true");
  const [busy, setBusy] = useState(false);
  const operation = useRef<AbortController | null>(null);

  useEffect(() => {
    let mounted = true;
    let observed = false;
    let foreground = false;
    const update = () => {
      if (!mounted) return;
      const visible = foreground && document.visibilityState === "visible";
      if (!visible) {
        operation.current?.abort();
        setPrivacy(blocked);
        setTrackingAllowed(null);
        setBusy(false);
      }
      setActive(visible);
    };
    const listener = App.addListener("appStateChange", ({ isActive }) => {
      observed = true;
      foreground = isActive;
      update();
    });
    void listener.then(() => App.getState()).then(({ isActive }) => {
      if (!observed) { foreground = isActive; update(); }
    }).catch(() => undefined);
    document.addEventListener("visibilitychange", update);
    return () => {
      mounted = false;
      operation.current?.abort();
      document.removeEventListener("visibilitychange", update);
      void listener.then((handle) => handle.remove()).catch(() => undefined);
    };
  }, []);

  const refresh = useCallback(async (manage = false) => {
    if (!platform || (manage ? (!active || age !== "adult") : !requested)) return;
    operation.current?.abort();
    const controller = new AbortController();
    operation.current = controller;
    const current = () => !controller.signal.aborted;
    setPrivacy(blocked);
    setBusy(true);
    try {
      // A settings visit is not an ad slot. Recheck eligibility on explicit
      // privacy requests without starting an ad feed or requiring ad display.
      if (manage) {
        const { readLiveAppConfig } = await import("@/live/appConfig");
        const { readAdPlacementAccess } = await import("@/lib/adMobFreeClub");
        if (!current() || !allowsAdvertising(platform, await readLiveAppConfig(advertisingSettingKey(platform))) ||
            !current() || await readAdPlacementAccess(account, null) !== "free" || !current()) {
          if (current()) setPrivacy(blocked);
          return;
        }
      }
      const sdk = await import("@capacitor-community/admob");
      if (!current()) return;
      if (platform === "ios") {
        const allowed = await allowsIosAds(sdk.AdMob, !manage, current);
        if (!current()) return;
        setTrackingAllowed(allowed);
        if (!allowed) return;
      }
      if (manage) await sdk.AdMob.showPrivacyOptionsForm();
      if (!current()) return;
      const { AdMob, AdmobConsentStatus } = sdk;
      let result = await AdMob.requestConsentInfo({ tagForUnderAgeOfConsent: false });
      if (!current()) return;
      if (!manage && result.status === AdmobConsentStatus.REQUIRED && result.isConsentFormAvailable) {
        result = await AdMob.showConsentForm();
      }
      if (!current()) return;
      const options = result.privacyOptionsRequirementStatus === "REQUIRED";
      const allowed = result.canRequestAds === true
        && (options || result.privacyOptionsRequirementStatus === "NOT_REQUIRED")
        && (result.status === AdmobConsentStatus.OBTAINED || result.status === AdmobConsentStatus.NOT_REQUIRED);
      writePreference(`${key}:options`, String(options));
      setOptionsRequired(options);
      setPrivacy({ allowed, options });
    } catch {
      if (current()) setPrivacy(blocked);
    } finally {
      if (current()) setBusy(false);
    }
  }, [requested, platform, active, age, account, key]);

  useLayoutEffect(() => {
    if (requested) void refresh();
    else {
      setPrivacy(blocked);
      setBusy(false);
    }
    return () => operation.current?.abort();
  }, [requested, refresh]);

  useEffect(() => {
    if (!privacy.allowed || !active) return;
    let disposed = false;
    let sync: (() => void) | undefined;
    void import("@/lib/adMobNativeFeed").then(({ updateAdMobOverlayVisibility }) => {
      if (disposed) return;
      sync = updateAdMobOverlayVisibility;
      sync();
    });
    const update = () => sync?.();
    const observer = new MutationObserver(update);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-state", "open"] });
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", update);
    return () => {
      disposed = true;
      observer.disconnect();
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", update);
    };
  }, [active, privacy.allowed]);

  const chooseAge = useCallback((value: Exclude<AgeGroup, "unknown">) => {
    if (age === "minor") return;
    operation.current?.abort();
    writePreference(`${key}:age`, value);
    setBusy(false);
    setPrivacy(blocked);
    setAge(value);
  }, [age, key]);

  const pause = useCallback((value: boolean) => {
    operation.current?.abort();
    setPrivacy(blocked);
    setBusy(false);
    writePreference(`${key}:paused`, String(value));
    setPaused(value);
  }, [key]);

  const value = useMemo(() => ({
    config, account, age, paused, active, commercial, watchFree, allowed: requested && privacy.allowed,
    options: !!platform && optionsRequired && (platform !== "ios" || trackingAllowed !== false),
    busy, offer, chooseAge, pause, manage: () => void refresh(true),
  }), [config, account, age, paused, active, privacy, busy, optionsRequired, platform, trackingAllowed, commercial, watchFree, requested, offer, chooseAge, pause, refresh]);

  return (
    <PrivacyContext.Provider value={value}>
      {children}
      <Dialog open={enabled && !deferred && age === "unknown"} onOpenChange={(open) => {
        if (!open) setDeferred(true);
      }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Advertising privacy</DialogTitle>
            <DialogDescription>Choose your age group for this account on this device. You can skip this question and keep using Ignite.</DialogDescription>
          </DialogHeader>
          <AgeChoices choose={chooseAge} />
        </DialogContent>
      </Dialog>
    </PrivacyContext.Provider>
  );
}

export function AdMobPrivacyPreferences() {
  const privacy = useCommercialPrivacy();
  if (!privacy) return null;
  return (
    <section className="space-y-3 rounded-lg border p-4" aria-labelledby="ad-privacy-heading">
      <h2 id="ad-privacy-heading" className="font-semibold">Advertising privacy</h2>
      {privacy.age === "minor" ? (
        <p className="text-sm text-muted-foreground">Commercial ads are disabled for this account on this device.</p>
      ) : privacy.age !== "adult" ? (
        <AgeChoices choose={privacy.chooseAge} />
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => privacy.pause(!privacy.paused)}>
              {privacy.paused ? "Allow commercial ads" : "Pause commercial ads"}
            </Button>
            <Button variant="outline" onClick={() => privacy.chooseAge("minor")}>I’m under 18</Button>
            {privacy.options && <Button disabled={!privacy.active || privacy.busy} variant="outline" onClick={privacy.manage}>
              Google privacy choices
            </Button>}
          </div>
          {privacy.config?.platform === "ios" && <p className="text-sm text-muted-foreground">
            Manage ad tracking permission in iPhone Settings under Privacy &amp; Security, then Tracking.
          </p>}
        </>
      )}
    </section>
  );
}
