import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { App } from "@capacitor/app";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { AdMobBuild } from "@/lib/adMobBuild";

type AgeGroup = "unknown" | "adult" | "minor" | "undisclosed";
type PrivacyStatus = { allowed: boolean; options: boolean };
const blocked = { allowed: false, options: false };

interface AdMobPrivacyContext {
  config: AdMobBuild;
  account: string;
  age: AgeGroup;
  paused: boolean;
  active: boolean;
  allowed: boolean;
  options: boolean;
  busy: boolean;
  offer: () => void;
  chooseAge: (age: Exclude<AgeGroup, "unknown">) => void;
  pause: (value: boolean) => void;
  manage: () => void;
}

const PrivacyContext = createContext<AdMobPrivacyContext | null>(null);

export function useAdMobPrivacy() {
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
  config: AdMobBuild; account: string; scope: string; children: ReactNode;
}) {
  const key = `ignite-ad-privacy-v1:${scope}`;
  const [age, setAge] = useState(() => readAge(`${key}:age`));
  const [paused, setPaused] = useState(() => readPreference(`${key}:paused`) === "true");
  const [active, setActive] = useState(false);
  const [requested, setRequested] = useState(false);
  const [deferred, setDeferred] = useState(false);
  const [privacy, setPrivacy] = useState<PrivacyStatus>(blocked);
  const [busy, setBusy] = useState(false);
  const operation = useRef<AbortController | null>(null);
  const request = useCallback(() => setRequested(true), []);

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
    if (age !== "adult" || paused || !active) return;
    operation.current?.abort();
    const controller = new AbortController();
    operation.current = controller;
    const current = () => !controller.signal.aborted;
    setPrivacy(blocked);
    setBusy(true);
    try {
      const sdk = await import("@capacitor-community/admob");
      if (!current()) return;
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
      setPrivacy({ allowed, options });
    } catch {
      if (current()) setPrivacy(blocked);
    } finally {
      if (current()) setBusy(false);
    }
  }, [active, age, paused]);

  useEffect(() => {
    if (requested) void refresh();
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
    request();
  }, [age, key, request]);

  const pause = useCallback((value: boolean) => {
    operation.current?.abort();
    setPrivacy(blocked);
    setBusy(false);
    writePreference(`${key}:paused`, String(value));
    setPaused(value);
    if (!value) request();
  }, [key, request]);

  const value = useMemo(() => ({
    config, account, age, paused, active, allowed: active && !paused && age === "adult" && privacy.allowed,
    options: privacy.options, busy, offer: request, chooseAge, pause, manage: () => void refresh(true),
  }), [config, account, age, paused, active, privacy, busy, request, chooseAge, pause, refresh]);

  return (
    <PrivacyContext.Provider value={value}>
      {children}
      <Dialog open={active && requested && !deferred && age === "unknown"} onOpenChange={(open) => {
        if (!open) setDeferred(true);
      }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Advertising privacy</DialogTitle>
            <DialogDescription>Choose your age group to set your advertising preferences on this device.</DialogDescription>
          </DialogHeader>
          <AgeChoices choose={chooseAge} />
        </DialogContent>
      </Dialog>
    </PrivacyContext.Provider>
  );
}

export function AdMobPrivacyPreferences() {
  const privacy = useAdMobPrivacy();
  if (!privacy) return null;
  return (
    <section className="space-y-3 rounded-lg border p-4" aria-labelledby="ad-privacy-heading">
      <h2 id="ad-privacy-heading" className="font-semibold">Advertising privacy</h2>
      {privacy.age === "minor" ? (
        <p className="text-sm text-muted-foreground">Third-party ads are disabled for this account on this device.</p>
      ) : privacy.age !== "adult" ? (
        <AgeChoices choose={privacy.chooseAge} />
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => privacy.pause(!privacy.paused)}>
            {privacy.paused ? "Allow third-party ads" : "Pause third-party ads"}
          </Button>
          {privacy.options && <Button disabled={!privacy.active || privacy.busy} variant="outline" onClick={privacy.manage}>
            Google privacy choices
          </Button>}
        </div>
      )}
    </section>
  );
}
