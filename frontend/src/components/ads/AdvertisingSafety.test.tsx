import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AdMobBuild } from "@/lib/adMobBuild";
import { AdMobPrivacyProvider } from "./AdMobPrivacy";
import { AdMobPlacement } from "./AdMobPlacement";
import { AdvertisingControl } from "./AdvertisingControl";

const mock = vi.hoisted(() => ({
  remote: vi.fn(), consent: vi.fn(), form: vi.fn(), attach: vi.fn(), detach: vi.fn(),
  trackingStatus: vi.fn(), trackingPrompt: vi.fn(),
  admin: true, mode: "icp", save: vi.fn(), active: (_state: { isActive: boolean }) => {},
}));
vi.mock("@/live/appConfig", () => ({ readLiveAppConfig: mock.remote }));
vi.mock("@/hooks/useIsAppAdmin", () => ({ useIsAppAdmin: () => ({ isAppAdmin: mock.admin }) }));
vi.mock("@/live/authBackendMode", () => ({
  isIcpProviderMounted: () => mock.mode === "icp",
  resolveAuthBackend: () => mock.mode,
}));
vi.mock("@/live/featureRouter", () => ({
  withFeatureBackend: (_: string, handlers: { icp: (ctx: object) => unknown }) => handlers.icp({}),
}));
vi.mock("@/live/features/appSettings", () => ({ getLiveAppSetting: mock.remote, setLiveAppSetting: mock.save }));
vi.mock("@capacitor/app", () => ({ App: {
  getState: async () => ({ isActive: true }),
  addListener: async (_: string, handle: typeof mock.active) => {
    mock.active = handle;
    return { remove: vi.fn() };
  },
} }));
vi.mock("@capacitor-community/admob", () => ({
  AdMob: {
    requestConsentInfo: mock.consent, showConsentForm: mock.form,
    trackingAuthorizationStatus: mock.trackingStatus, requestTrackingAuthorization: mock.trackingPrompt,
  },
  AdmobConsentStatus: { REQUIRED: "REQUIRED", OBTAINED: "OBTAINED", NOT_REQUIRED: "NOT_REQUIRED" },
}));
vi.mock("@/lib/adMobNativeFeed", () => ({ attachAdMobSlot: mock.attach, updateAdMobOverlayVisibility: vi.fn() }));

const config = { platform: "android", mode: "test", chatThreadMode: "independent", adUnits: {} } as const;
const androidOn = '"android-au"';
const queryKey = ["ad-placement-access", "account", "club", null, "icp"];
function show(age: string, access = "free", build: AdMobBuild | null = config) {
  localStorage.setItem("ignite-ad-privacy-v1:scope:age", age);
  const client = new QueryClient();
  client.setQueryData([...queryKey.slice(0, -1), mock.mode], access);
  render(<QueryClientProvider client={client}>
    <AdMobPrivacyProvider account="account" scope="scope" config={build}>
      <AdMobPlacement placement="home" clubId="club" />
    </AdMobPrivacyProvider>
  </QueryClientProvider>);
  return client;
}

beforeEach(() => {
  vi.resetAllMocks();
  mock.admin = true;
  mock.mode = "icp";
  mock.remote.mockResolvedValue(androidOn);
  mock.consent.mockResolvedValue({ canRequestAds: true, status: "OBTAINED", privacyOptionsRequirementStatus: "NOT_REQUIRED" });
  mock.trackingStatus.mockResolvedValue({ status: "authorized" });
  mock.attach.mockReturnValue(mock.detach);
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private callback: (entries: Array<{ isIntersecting: boolean }>) => void) {}
    observe() { this.callback([{ isIntersecting: true }]); }
    disconnect() {}
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); localStorage.clear(); });

it("detaches a real placement when the remote switch flips and rechecks on resume", async () => {
  vi.useFakeTimers();
  // Keep the synthetic entitlement fresh across the switch polling boundary.
  const client = show("adult");
  await act(() => vi.advanceTimersByTimeAsync(10));
  await act(() => vi.advanceTimersByTimeAsync(10));
  expect(mock.attach).toHaveBeenCalledOnce();
  mock.remote.mockResolvedValue("false");
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  act(() => { client.setQueryData(queryKey, "free"); });
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(mock.remote).toHaveBeenCalledTimes(2);
  expect(mock.detach).toHaveBeenCalledOnce();
  expect(screen.queryByLabelText("Advertisement")).toBeNull();
  act(() => mock.active({ isActive: false }));
  act(() => mock.active({ isActive: true }));
  await act(() => vi.advanceTimersByTimeAsync(10));
  expect(mock.remote).toHaveBeenCalledTimes(3);
  expect(mock.consent).toHaveBeenCalledOnce();
});

it("cancels an in-flight Google form when a Free club becomes Pro", async () => {
  let resolve!: (v: unknown) => void;
  mock.consent.mockReturnValue(new Promise(r => { resolve = r; }));
  const client = show("adult");
  await waitFor(() => expect(mock.consent).toHaveBeenCalledOnce());
  await act(async () => {
    client.setQueryData(queryKey, "pro");
    await new Promise(r => setTimeout(r, 10));
  });
  await act(async () => resolve({ status: "REQUIRED", isConsentFormAvailable: true }));
  expect(mock.form).not.toHaveBeenCalled();
  expect(mock.attach).not.toHaveBeenCalled();
});

it.each([["minor", "free"], ["undisclosed", "free"], ["unknown", "free"], ["adult", "pro"], ["adult", "blocked"]])(
  "keeps Google silent with age %s and plan %s", async (age, access) => {
    show(age, access);
    await act(async () => {});
    expect(mock.attach).not.toHaveBeenCalled();
    expect(mock.consent).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Advertisement")).toBeNull();
    if (age === "unknown") expect(screen.getByText("Under 18")).toBeVisible();
  },
);

it("stops without retry and shows unconfirmed status on failure", async () => {
  mock.save.mockRejectedValue(new Error("unconfirmed"));
  render(<QueryClientProvider client={new QueryClient()}><AdvertisingControl /></QueryClientProvider>);
  fireEvent.click(await screen.findByText("Stop all commercial ads"));
  await screen.findByText(/State unconfirmed/);
  expect(mock.save).toHaveBeenCalledExactlyOnceWith({}, "commercial_ads_enabled_v2", false);
});

it("does not expose a write to non-admins", () => {
  mock.admin = false;
  render(<QueryClientProvider client={new QueryClient()}><AdvertisingControl /></QueryClientProvider>);
  expect(screen.queryByText("Stop all commercial ads")).toBeNull();
  expect(mock.remote).not.toHaveBeenCalled();
});

const storeBuild: AdMobBuild = { ...config, mode: "live", adUnits: { home: "fixture" } };
it("uses the configured Android unit after the scoped commercial control and consent", async () => {
  show("adult", "free", storeBuild);
  await waitFor(() => expect(mock.attach).toHaveBeenCalledOnce());
  expect(mock.remote).toHaveBeenCalledExactlyOnceWith("commercial_ads_enabled_v2");
  expect(mock.consent).toHaveBeenCalledOnce();
  expect(mock.attach.mock.calls[0][1]).toEqual(storeBuild);
});

const iosBuild: AdMobBuild = { ...storeBuild, platform: "ios" };
const bothOn = '"android-ios-au"';

it("keeps commercial ads off on web", async () => {
  show("adult", "free", null);
  await act(async () => {});
  expect(mock.remote).not.toHaveBeenCalled();
  expect(mock.consent).not.toHaveBeenCalled();
  expect(mock.attach).not.toHaveBeenCalled();
});

it("keeps iPhone silent when the adult Free user has only the Android scope", async () => {
  show("adult", "free", iosBuild);
  await waitFor(() => expect(mock.remote).toHaveBeenCalledWith("commercial_ads_scope_v3"));
  expect(mock.consent).not.toHaveBeenCalled();
  expect(mock.attach).not.toHaveBeenCalled();
});

it("keeps iPhone silent in a legacy email session even with a Free eligibility result", async () => {
  mock.mode = "supabase";
  mock.remote.mockResolvedValue(bothOn);
  show("adult", "free", iosBuild);
  await act(async () => {});
  expect(mock.remote).not.toHaveBeenCalled();
  expect(mock.consent).not.toHaveBeenCalled();
  expect(mock.attach).not.toHaveBeenCalled();
});

it("uses the iPhone unit only after the combined scope, Apple authorization and Google consent", async () => {
  mock.remote.mockResolvedValue(bothOn);
  show("adult", "free", iosBuild);
  await waitFor(() => expect(mock.attach).toHaveBeenCalledOnce());
  expect(mock.remote).toHaveBeenCalledExactlyOnceWith("commercial_ads_scope_v3");
  expect(mock.consent).toHaveBeenCalledOnce();
  expect(mock.trackingStatus).toHaveBeenCalledOnce();
  expect(mock.trackingPrompt).not.toHaveBeenCalled();
  expect(mock.attach.mock.calls[0][1]).toEqual(iosBuild);
});

it("keeps an eligible iPhone placement off after the user declines Apple tracking", async () => {
  mock.remote.mockResolvedValue(bothOn);
  mock.trackingStatus.mockResolvedValueOnce({ status: "notDetermined" }).mockResolvedValue({ status: "denied" });
  mock.trackingPrompt.mockResolvedValue(undefined);
  show("adult", "free", iosBuild);
  await waitFor(() => expect(mock.trackingStatus).toHaveBeenCalledTimes(2));
  expect(mock.trackingPrompt).toHaveBeenCalledOnce();
  expect(mock.consent).not.toHaveBeenCalled();
  expect(mock.attach).not.toHaveBeenCalled();
  expect(screen.queryByLabelText("Advertisement")).toBeNull();
});

it("writes the Android Australia scope through the existing admin control", async () => {
  mock.remote.mockResolvedValue("false");
  render(<QueryClientProvider client={new QueryClient()}><AdvertisingControl /></QueryClientProvider>);
  fireEvent.click(await screen.findByText("Allow Australia on Android"));
  fireEvent.click(await screen.findByText("Confirm Australia on Android"));
  await waitFor(() => expect(mock.save).toHaveBeenCalledExactlyOnceWith({}, "commercial_ads_enabled_v2", "android-au"));
});

it("adds iPhone through the same control without replacing the Android response", async () => {
  render(<QueryClientProvider client={new QueryClient()}><AdvertisingControl /></QueryClientProvider>);
  fireEvent.click(await screen.findByText("Allow Australia on iPhone"));
  fireEvent.click(await screen.findByText("Confirm Australia on iPhone"));
  await waitFor(() => expect(mock.save).toHaveBeenCalledExactlyOnceWith({}, "commercial_ads_scope_v3", "android-ios-au"));
});

it("can stop iPhone while retaining the Android scope", async () => {
  mock.remote.mockResolvedValue(bothOn);
  render(<QueryClientProvider client={new QueryClient()}><AdvertisingControl /></QueryClientProvider>);
  fireEvent.click(await screen.findByText("Stop iPhone ads"));
  await waitFor(() => expect(mock.save).toHaveBeenCalledExactlyOnceWith({}, "commercial_ads_scope_v3", "android-au"));
});

it.each([
  ["minor", "free", androidOn], ["unknown", "free", androidOn], ["undisclosed", "free", androidOn],
  ["adult", "pro", androidOn], ["adult", "blocked", androidOn], ["adult", "free", "false"],
  ["adult", "free", null], ["adult", "free", "true"],
])("keeps configured store units silent for %s / %s / %s", async (age, plan, control) => {
  mock.remote.mockResolvedValue(control);
  show(age!, plan!, storeBuild);
  await act(async () => {});
  expect(mock.attach).not.toHaveBeenCalled();
  expect(mock.consent).not.toHaveBeenCalled();
});

it("keeps a configured store slot empty when Google disallows requests", async () => {
  mock.consent.mockResolvedValue({ canRequestAds: false, status: "OBTAINED", privacyOptionsRequirementStatus: "NOT_REQUIRED" });
  show("adult", "free", storeBuild);
  await waitFor(() => expect(mock.consent).toHaveBeenCalledOnce());
  expect(mock.attach).not.toHaveBeenCalled();
});
