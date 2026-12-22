import { useLayoutEffect, useState } from "react";
import { readLiveAppConfig } from "@/live/appConfig";

// v2 is the existing commercial control for clients with the current paid-club check.
export const ADVERTISING_KEY = "commercial_ads_enabled_v2";
export const ANDROID_AU_ADVERTISING = "android-au";
export const isAndroidAuAdvertising = (raw: string | null) => raw === JSON.stringify(ANDROID_AU_ADVERTISING);
const REFRESH_MS = 30_000;
const READ_TIMEOUT_MS = 5_000;

export function useAdvertisingSwitch(observe: boolean) {
  const [enabled, setEnabled] = useState(false);
  useLayoutEffect(() => {
    setEnabled(false);
    if (!observe) return;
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
      void readLiveAppConfig(ADVERTISING_KEY).then(raw => {
        if (generation !== current) return;
        window.clearTimeout(timeout);
        setEnabled(isAndroidAuAdvertising(raw));
      }, stop);
    };
    check();
    const interval = window.setInterval(check, REFRESH_MS);
    return () => {
      generation++;
      window.clearTimeout(timeout);
      window.clearInterval(interval);
    };
  }, [observe]);
  return observe && enabled;
}
