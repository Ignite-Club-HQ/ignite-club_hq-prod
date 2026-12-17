import { Capacitor } from "@capacitor/core";
import placements from "../../native/admob-placements.json";

export type AdMobPlacementName = keyof typeof placements;

export interface AdMobBuild {
  platform: "android" | "ios";
  mode: "test" | "live";
  chatThreadMode: "off" | "sponsor-fallback" | "independent";
  adUnits: Partial<Record<AdMobPlacementName, string>>;
}

declare const __IGNITE_ADMOB_CONFIG__: AdMobBuild | null;
const config = typeof __IGNITE_ADMOB_CONFIG__ === "undefined" ? null : __IGNITE_ADMOB_CONFIG__;

export function getNativeAdMobBuild() {
  // Build configuration only. The remote switch, Free check, age and UMP
  // independently gate SDK access in the placement and privacy provider.
  return (config?.mode === "test" || config?.mode === "live") && Capacitor.isNativePlatform() && config.platform === Capacitor.getPlatform()
    && Capacitor.isPluginAvailable("AdMob") ? config : null;
}

export function hasAdMobPlacement(config: AdMobBuild, placement: AdMobPlacementName) {
  if (placement === "chat-thread" && config.chatThreadMode === "off") return false;
  return config.mode === "test" || !!config.adUnits[placement];
}
