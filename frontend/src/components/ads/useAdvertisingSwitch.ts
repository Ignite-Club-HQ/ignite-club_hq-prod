import { useLayoutEffect, useState } from "react";
import { readLiveAppConfig } from "@/live/appConfig";
import type { AdMobBuild } from "@/lib/adMobBuild";

// v2 is the existing commercial control for clients with the current paid-club check.
export const ADVERTISING_KEY = "commercial_ads_enabled_v2";
export const ADVERTISING_SCOPE_KEY = "commercial_ads_scope_v3";
export const ANDROID_AU_ADVERTISING = "android-au";
export const NATIVE_AU_ADVERTISING = "android-ios-au";
export const isAndroidAuAdvertising = (raw: string | null) => raw === JSON.stringify(ANDROID_AU_ADVERTISING);
export const isIosAuAdvertising = (raw: string | null) => raw === JSON.stringify(NATIVE_AU_ADVERTISING);
const REFRESH_MS = 30_000;
const READ_TIMEOUT_MS = 5_000;

type Platform = AdMobBuild["platform"];

export function advertisingSettingKey(platform: Platform) {
  return platform === "ios" ? ADVERTISING_SCOPE_KEY : ADVERTISING_KEY;
}

export function allowsAdvertising(platform: Platform, raw: string | null) {
  return platform === "ios" ? isIosAuAdvertising(raw) : isAndroidAuAdvertising(raw);
}

export function useAdvertisingSwitch(observe: boolean, platform?: Platform) {
  const [enabled, setEnabled] = useState(false);
  useLayoutEffect(() => {
    setEnabled(false);
    if (!observe || !platform) return;
    let generation = 0;
    let timeout: number;
    const check = () => {
      const current = ++generation;
      const stop = () => {
        if (generation !== current) return;
        generation++;
        setEnabled(false);
      };
      timeout = window.setTimeout(stop, READ_TIMEOUT_MS);
      void readLiveAppConfig(advertisingSettingKey(platform)).then(raw => {
        if (generation !== current) return;
        window.clearTimeout(timeout);
        setEnabled(allowsAdvertising(platform, raw));
      }, stop);
    };
    check();
    const interval = window.setInterval(check, REFRESH_MS);
    return () => {
      generation++;
      window.clearTimeout(timeout);
      window.clearInterval(interval);
    };
  }, [observe, platform]);
  return !!platform && observe && enabled;
}
