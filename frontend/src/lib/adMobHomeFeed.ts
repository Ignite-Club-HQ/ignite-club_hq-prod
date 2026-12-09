import type { AdMobBuild } from "./adMobBuild";

type AdMobSdk = typeof import("@capacitor-community/admob");

let initialization: Promise<void> | undefined;
let activeFeed = Promise.resolve();

export async function prepareAdMobPrivacy(sdk: AdMobSdk, isActive: () => boolean) {
  let privacy = await sdk.AdMob.requestConsentInfo({ tagForUnderAgeOfConsent: false });
  if (isActive() && privacy.status === sdk.AdmobConsentStatus.REQUIRED && privacy.isConsentFormAvailable) {
    privacy = await sdk.AdMob.showConsentForm();
  }
  return privacy;
}

export function attachHomeAdMobFeed(sdk: AdMobSdk, config: AdMobBuild, slot: HTMLElement,
  signal: AbortSignal, isEligible: () => boolean, canShow: () => boolean, onUnavailable: () => void,
) {
  const current = () => !signal.aborted && isEligible();
  let syncVisibility: (() => void) | undefined;
  activeFeed = activeFeed.then(async () => {
    if (!current()) return;
    initialization ??= sdk.AdMob.initialize().catch((error: unknown) => {
      initialization = undefined;
      throw error;
    });
    await initialization;
    if (!current()) return;

    const feed = await sdk.NativeAdFeed.create({
      feedId: "ignite-home-native",
      template: sdk.NativeAdTemplate.Small,
      adId: config.adUnitId,
      isTesting: config.mode === "test",
      npa: true,
    });
    try {
      if (!current()) return;
      await feed.addListener(sdk.NativeAdPluginEvents.FailedToLoad, () => {
        if (current()) onUnavailable();
      });
      let covered = !canShow();
      if (covered) await feed.pause();
      if (!current()) return;
      syncVisibility = () => {
        const nextCovered = !canShow();
        if (!current() || covered === nextCovered) return;
        covered = nextCovered;
        if (covered) {
          void feed.pause().catch(() => {
            if (current()) onUnavailable();
          });
        } else {
          feed.resume();
        }
      };
      syncVisibility();
      feed.attach("home", slot);
      await new Promise<void>((resolve) => {
        if (!current()) resolve();
        else signal.addEventListener("abort", () => resolve(), { once: true });
      });
    } finally {
      syncVisibility = undefined;
      await feed.destroy();
    }
  }).catch(() => {
    if (current()) onUnavailable();
  });
  return () => syncVisibility?.();
}
