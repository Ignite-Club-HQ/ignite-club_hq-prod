import { Capacitor } from "@capacitor/core";

export interface AdMobBuild {
  platform: "android" | "ios";
  mode: "test" | "live";
  adUnitId?: string;
  scopes: string[];
  expiresAt: number;
}

declare const __IGNITE_ADMOB_CONFIG__: AdMobBuild | null;
const config = typeof __IGNITE_ADMOB_CONFIG__ === "undefined" ? null : __IGNITE_ADMOB_CONFIG__;

export function getNativeAdMobBuild() {
  return config && Capacitor.isNativePlatform() && config.platform === Capacitor.getPlatform()
    && Capacitor.isPluginAvailable("AdMob") ? config : null;
}

export async function adMobScopeHash(account: string, profile: string, club: string) {
  const input = new TextEncoder().encode(JSON.stringify(["icp", account, profile, club]));
  const hash = await crypto.subtle.digest("SHA-256", input);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
