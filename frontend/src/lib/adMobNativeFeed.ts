import type { NativeAdFeed } from "@capacitor-community/admob";
import type { AdMobBuild, AdMobPlacementName } from "./adMobBuild";

type AdMobSdk = typeof import("@capacitor-community/admob");
type Slot = { element: HTMLElement; fail: () => void };
type Feed = {
  slots: Map<string, Slot>;
  work: Promise<NativeAdFeed | undefined>;
  paused: boolean;
};

let initialization: Promise<void> | undefined;
const feeds = new Map<AdMobPlacementName, Feed>();
const retiring = new Map<AdMobPlacementName, Promise<void>>();

function visibleArea() {
  const header = document.querySelector("header.sticky");
  const navigation = document.querySelector('nav[aria-label="Main navigation"]');
  const top = Math.max(0, header?.getBoundingClientRect().bottom ?? 0);
  const bottom = navigation?.getClientRects().length
    ? Math.min(window.innerHeight, navigation.getBoundingClientRect().top)
    : window.innerHeight;
  return { x: 0, y: top, width: window.innerWidth, height: Math.max(0, bottom - top) };
}

function homeChromeAllowsAds() {
  const overlay = 'dialog[open], [role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [role="menu"][data-state="open"], [data-radix-popper-content-wrapper]';
  return document.visibilityState === "visible" && !document.querySelector(overlay)
    && !document.activeElement?.matches("input, textarea, select, [contenteditable=true]");
}

function setVisibility(entry: Feed, feed: NativeAdFeed) {
  const paused = !homeChromeAllowsAds();
  if (paused === entry.paused) return Promise.resolve();
  entry.paused = paused;
  if (paused) return feed.pause();
  feed.resume();
  return Promise.resolve();
}

function startFeed(sdk: AdMobSdk, config: AdMobBuild, placement: AdMobPlacementName) {
  const previous = retiring.get(placement) ?? Promise.resolve();
  const entry: Feed = { slots: new Map(), paused: false, work: Promise.resolve(undefined) };
  entry.work = previous.then(async () => {
    if (!entry.slots.size) return undefined;
    initialization ??= sdk.AdMob.initialize({ maxAdContentRating: sdk.MaxAdContentRating.General }).catch((error: unknown) => {
      initialization = undefined;
      throw error;
    });
    await initialization;
    if (!entry.slots.size) return undefined;
    const feed = await sdk.NativeAdFeed.create({
      feedId: `ignite-${placement}`,
      template: sdk.NativeAdTemplate.Small,
      adId: config.adUnits[placement],
      isTesting: config.mode === "test",
      npa: true,
      visibleArea,
    });
    try {
      await feed.addListener(sdk.NativeAdPluginEvents.FailedToLoad, ({ slotKey }) => {
        entry.slots.get(slotKey)?.fail();
      });
      await setVisibility(entry, feed);
      return feed;
    } catch (error) {
      await feed.destroy();
      throw error;
    }
  });
  feeds.set(placement, entry);
  return entry;
}

export function updateAdMobOverlayVisibility() {
  for (const entry of feeds.values()) {
    void entry.work.then((feed) => {
      if (feed && entry.slots.size) return setVisibility(entry, feed);
    }).catch(() => {
      for (const slot of entry.slots.values()) slot.fail();
    });
  }
}

export function attachAdMobSlot(sdk: AdMobSdk, config: AdMobBuild, placement: AdMobPlacementName,
  slotKey: string, element: HTMLElement, fail: () => void,
) {
  const entry = feeds.get(placement) ?? startFeed(sdk, config, placement);
  const slot = { element, fail };
  entry.slots.set(slotKey, slot);
  void entry.work.then((feed) => {
    if (feed && entry.slots.get(slotKey) === slot && element.isConnected) feed.attach(slotKey, element);
  }).catch(() => {
    if (entry.slots.get(slotKey) === slot) fail();
  });

  return () => {
    if (entry.slots.get(slotKey) !== slot) return;
    entry.slots.delete(slotKey);
    if (entry.slots.size) {
      void entry.work.then(async (feed) => {
        if (!feed || entry.slots.has(slotKey)) return;
        feed.detach(element);
        await feed.release(slotKey);
      }).catch(() => undefined);
      return;
    }
    feeds.delete(placement);
    const dispose = entry.work.then((feed) => feed?.destroy()).catch(() => undefined);
    retiring.set(placement, dispose);
    void dispose.then(() => {
      if (retiring.get(placement) === dispose) retiring.delete(placement);
    });
  };
}
