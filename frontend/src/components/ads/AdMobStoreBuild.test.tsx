import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { AdMobBuild } from "@/lib/adMobBuild";

const device = vi.hoisted(() => ({ platform: "ios", plugin: true }));
vi.mock("@capacitor/core", () => ({ Capacitor: {
  getPlatform: () => device.platform,
  isNativePlatform: () => device.platform !== "web",
  isPluginAvailable: (name: string) => name === "AdMob" && device.plugin,
} }));
vi.mock("./AdvertisingControl", () => ({ AdvertisingControl: () => null }));
vi.mock("react-router-dom", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/lib/safeOpenUrl", () => ({ safeOpenUrl: vi.fn() }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetModules(); });

it.each(["ios", "android"] as const)("detects the %s store build and reports configured placements without IDs", async platform => {
  device.platform = platform;
  device.plugin = true;
  const config: AdMobBuild = {
    platform, mode: "live", chatThreadMode: "off",
    adUnits: { home: "private-fixture-unit", "chat-thread": "disabled-unit" },
  };
  vi.stubGlobal("__IGNITE_ADMOB_CONFIG__", config);
  const { getNativeAdMobBuild } = await import("@/lib/adMobBuild");
  expect(getNativeAdMobBuild()).toEqual(config);
  const { default: AdMobSettingsPage } = await import("@/pages/AdMobSettingsPage");
  render(<AdMobSettingsPage />);
  expect(screen.getByText(/Production IDs/)).toBeVisible();
  expect(screen.getByText("Home").closest("li")).toHaveTextContent("Configured");
  expect(screen.getByText("Club, team and club-admin chat").closest("li")).toHaveTextContent("Disabled");
  expect(screen.getByText("Event detail").closest("li")).toHaveTextContent("No unit");
  expect(document.body.textContent).not.toContain("private-fixture-unit");
});

it.each([["web", true], ["android", true], ["ios", false]] as const)(
  "rejects the iOS config on %s with plugin availability %s", async (platform, plugin) => {
    device.platform = platform;
    device.plugin = plugin;
    vi.stubGlobal("__IGNITE_ADMOB_CONFIG__", { platform: "ios", mode: "live", adUnits: { home: "fixture" } });
    const { getNativeAdMobBuild } = await import("@/lib/adMobBuild");
    expect(getNativeAdMobBuild()).toBeNull();
  },
);
