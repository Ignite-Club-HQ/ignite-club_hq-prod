import { expect, it, vi } from "vitest";
import { attachHomeAdMobFeed } from "./adMobHomeFeed";
import type { AdMobBuild } from "./adMobBuild";

type AdMobSdk = typeof import("@capacitor-community/admob");
const config: AdMobBuild = { platform: "ios", mode: "test", scopes: [], expiresAt: Date.now() + 60_000 };

function fixture() {
  const feed = {
    attach: vi.fn(), addListener: vi.fn().mockResolvedValue(undefined),
    pause: vi.fn().mockResolvedValue(undefined), resume: vi.fn(), destroy: vi.fn().mockResolvedValue(undefined),
  };
  const create = vi.fn().mockResolvedValue(feed);
  const sdk = {
    AdMob: { initialize: vi.fn().mockResolvedValue(undefined) },
    NativeAdFeed: { create },
    NativeAdTemplate: { Small: "small" },
    NativeAdPluginEvents: { FailedToLoad: "failure" },
  } as unknown as AdMobSdk;
  return { sdk, create, feed };
}

it("disposes a feed created after the user leaves Home without attaching an ad slot", async () => {
  const { sdk, create, feed } = fixture();
  let resolveFeed!: (value: typeof feed) => void;
  create.mockReturnValueOnce(new Promise((resolve) => { resolveFeed = resolve; }));
  const lifetime = new AbortController();
  attachHomeAdMobFeed(sdk, config, document.createElement("div"), lifetime.signal, () => true, () => true, vi.fn());
  await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
  lifetime.abort();
  resolveFeed(feed);
  await vi.waitFor(() => expect(feed.destroy).toHaveBeenCalledOnce());
  expect(feed.attach).not.toHaveBeenCalled();
});

it("pauses under an overlay and resumes the same feed without another request", async () => {
  const { sdk, create, feed } = fixture();
  const lifetime = new AbortController();
  const slot = document.createElement("div");
  let clear = true;
  const sync = attachHomeAdMobFeed(sdk, config, slot, lifetime.signal, () => true, () => clear, vi.fn());
  try {
    await vi.waitFor(() => expect(feed.attach).toHaveBeenCalledWith("home", slot));
    clear = false;
    sync();
    sync();
    expect(feed.pause).toHaveBeenCalledOnce();
    clear = true;
    sync();
    expect(feed.resume).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledOnce();
  } finally {
    lifetime.abort();
  }
  await vi.waitFor(() => expect(feed.destroy).toHaveBeenCalledOnce());
});

it("clips the native overlay between the sticky header and the bottom navigation", async () => {
  const { sdk, create, feed } = fixture();
  const lifetime = new AbortController();
  const layout = document.createElement("div");
  layout.innerHTML = '<header></header><main><div></div></main><nav aria-label="Main navigation"></nav>';
  const header = layout.querySelector("header")!;
  const slot = layout.querySelector<HTMLElement>("main > div")!;
  const nav = layout.querySelector("nav")!;
  vi.spyOn(header, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 360, 60));
  const navigationRect = new DOMRect(0, 540, 360, 60);
  vi.spyOn(nav, "getBoundingClientRect").mockReturnValue(navigationRect);
  vi.spyOn(nav, "getClientRects").mockReturnValue([navigationRect] as unknown as DOMRectList);
  attachHomeAdMobFeed(sdk, config, slot, lifetime.signal, () => true, () => true, vi.fn());
  try {
    await vi.waitFor(() => expect(feed.attach).toHaveBeenCalledOnce());
    expect(create.mock.calls[0][0].visibleArea()).toEqual({
      x: 0, y: 60, width: window.innerWidth, height: 480,
    });
  } finally {
    lifetime.abort();
  }
  await vi.waitFor(() => expect(feed.destroy).toHaveBeenCalledOnce());
});
