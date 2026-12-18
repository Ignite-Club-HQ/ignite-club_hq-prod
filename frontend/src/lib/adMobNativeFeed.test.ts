import { afterEach, expect, it, vi } from "vitest";
import { attachAdMobSlot, updateAdMobOverlayVisibility } from "./adMobNativeFeed";
import type { AdMobBuild } from "./adMobBuild";

type AdMobSdk = typeof import("@capacitor-community/admob");
const config: AdMobBuild = { platform: "ios", mode: "test", chatThreadMode: "independent", adUnits: {} };

function fixture() {
  const makeFeed = () => ({
    attach: vi.fn(), detach: vi.fn(), release: vi.fn().mockResolvedValue(undefined),
    addListener: vi.fn().mockResolvedValue(undefined), pause: vi.fn().mockResolvedValue(undefined),
    resume: vi.fn(), destroy: vi.fn().mockResolvedValue(undefined),
  });
  const feed = makeFeed();
  const create = vi.fn().mockResolvedValue(feed);
  const sdk = {
    AdMob: { initialize: vi.fn().mockResolvedValue(undefined) },
    MaxAdContentRating: { General: "General" },
    NativeAdFeed: { create },
    NativeAdTemplate: { Small: "small" },
    NativeAdPluginEvents: { FailedToLoad: "failure" },
  } as unknown as AdMobSdk;
  return { sdk, create, feed, makeFeed };
}

function slot() {
  const element = document.createElement("div");
  document.body.append(element);
  return element;
}

afterEach(() => { document.body.replaceChildren(); });

it("never attaches a native ad after its placement was left during feed creation", async () => {
  const { sdk, create, feed } = fixture();
  let resolveFeed!: (value: typeof feed) => void;
  create.mockReturnValueOnce(new Promise((resolve) => { resolveFeed = resolve; }));
  const detach = attachAdMobSlot(sdk, config, "chat-thread", "test", slot(), vi.fn());
  await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
  expect(sdk.AdMob.initialize).toHaveBeenCalledWith({ maxAdContentRating: "General" });
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ npa: true }));
  detach();
  resolveFeed(feed);
  await vi.waitFor(() => expect(feed.destroy).toHaveBeenCalledOnce());
  expect(feed.attach).not.toHaveBeenCalled();
});

it("shares a feed among media tiles without blocking the separate header placement", async () => {
  const { sdk, create, feed, makeFeed } = fixture();
  const header = makeFeed();
  create.mockResolvedValueOnce(feed).mockResolvedValueOnce(header);
  const detachFirst = attachAdMobSlot(sdk, config, "media-feed", "one", slot(), vi.fn());
  const detachSecond = attachAdMobSlot(sdk, config, "media-feed", "two", slot(), vi.fn());
  const detachHeader = attachAdMobSlot(sdk, config, "media-header", "header", slot(), vi.fn());
  try {
    await vi.waitFor(() => expect(feed.attach).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(header.attach).toHaveBeenCalledOnce());
    expect(create).toHaveBeenCalledTimes(2);
    detachFirst();
    await vi.waitFor(() => expect(feed.release).toHaveBeenCalledWith("one"));
    expect(feed.destroy).not.toHaveBeenCalled();
  } finally {
    detachSecond();
    detachHeader();
    detachFirst();
  }
  await vi.waitFor(() => expect(feed.destroy).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(header.destroy).toHaveBeenCalledOnce());
});

it("pauses covered placements and clips them between the app header and navigation", async () => {
  const { sdk, create, feed } = fixture();
  document.body.innerHTML = '<header class="sticky"></header><main></main><nav aria-label="Main navigation"></nav>';
  const header = document.querySelector("header")!;
  const nav = document.querySelector("nav")!;
  vi.spyOn(header, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 360, 60));
  const rect = new DOMRect(0, 540, 360, 60);
  vi.spyOn(nav, "getBoundingClientRect").mockReturnValue(rect);
  vi.spyOn(nav, "getClientRects").mockReturnValue([rect] as unknown as DOMRectList);
  const detach = attachAdMobSlot(sdk, config, "home", "test", slot(), vi.fn());
  try {
    await vi.waitFor(() => expect(feed.attach).toHaveBeenCalledOnce());
    expect(create.mock.calls[0][0].visibleArea()).toEqual({ x: 0, y: 60, width: window.innerWidth, height: 480 });
    const dialog = document.createElement("dialog");
    dialog.setAttribute("open", "");
    document.body.append(dialog);
    updateAdMobOverlayVisibility();
    await vi.waitFor(() => expect(feed.pause).toHaveBeenCalledOnce());
    dialog.remove();
    updateAdMobOverlayVisibility();
    await vi.waitFor(() => expect(feed.resume).toHaveBeenCalledOnce());
    expect(create).toHaveBeenCalledOnce();
  } finally {
    detach();
  }
  await vi.waitFor(() => expect(feed.destroy).toHaveBeenCalledOnce());
});

it("sends a non-personalised native request with the configured live placement ID", async () => {
  const { sdk, create, feed } = fixture();
  const build: AdMobBuild = { ...config, mode: "live", adUnits: { home: "fixture-unit" } };
  const detach = attachAdMobSlot(sdk, build, "home", "store", slot(), vi.fn());
  await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ adId: "fixture-unit", isTesting: false, npa: true }));
  detach();
  await vi.waitFor(() => expect(feed.destroy).toHaveBeenCalledOnce());
});
