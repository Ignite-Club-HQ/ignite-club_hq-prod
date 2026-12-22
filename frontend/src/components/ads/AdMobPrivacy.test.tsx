import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { AdMobPrivacyProvider, useAdMobPrivacy } from "./AdMobPrivacy";

const sdk = vi.hoisted(() => ({ remote: vi.fn(), request: vi.fn(), form: vi.fn(), privacyOptions: vi.fn(), access: vi.fn() }));
vi.mock("@/live/appConfig", () => ({ readLiveAppConfig: sdk.remote }));
vi.mock("@/live/authBackendMode", () => ({ isIcpProviderMounted: () => true }));
vi.mock("@/lib/adMobFreeClub", () => ({ readAdPlacementAccess: sdk.access }));
vi.mock("@capacitor/app", () => ({
  App: { addListener: async () => ({ remove: async () => undefined }), getState: async () => ({ isActive: true }) },
}));
vi.mock("@capacitor-community/admob", () => ({
  AdMob: { requestConsentInfo: sdk.request, showConsentForm: sdk.form, showPrivacyOptionsForm: sdk.privacyOptions },
  AdmobConsentStatus: { REQUIRED: "REQUIRED", OBTAINED: "OBTAINED", NOT_REQUIRED: "NOT_REQUIRED" },
}));

function Fixture({ visible }: { visible: boolean }) {
  const privacy = useAdMobPrivacy()!;
  return (
    <>
      <button onClick={() => { privacy.watchFree(); if (visible) privacy.offer(); }}>Open eligible placement</button>
      <button onClick={privacy.manage}>Manage options</button>
      <span>{privacy.active ? "Active" : "Inactive"}</span>
      <span>{privacy.allowed ? "Ads allowed" : "Ads blocked"}</span>
    </>
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  sdk.remote.mockResolvedValue('"android-au"');
});

function openEligiblePlacement(visible = true) {
  render(
    <AdMobPrivacyProvider config={{ platform: "android", mode: "test", chatThreadMode: "independent", adUnits: {} }} account="test" scope="test">
      <Fixture visible={visible} />
    </AdMobPrivacyProvider>,
  );
  fireEvent.click(screen.getByText("Open eligible placement"));
}

it("offers a neutral age choice without contacting Google for a minor", async () => {
  openEligiblePlacement();
  const minor = await screen.findByRole("button", { name: "Under 18" });
  expect(sdk.request).not.toHaveBeenCalled();
  fireEvent.click(minor);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByText("Ads blocked")).toBeVisible();
  expect(sdk.request).not.toHaveBeenCalled();
});

it("opens consent for adults and enables ad requests only after Google allows it", async () => {
  sdk.request.mockResolvedValue({ status: "REQUIRED", isConsentFormAvailable: true, canRequestAds: false });
  sdk.form.mockResolvedValue({ status: "OBTAINED", privacyOptionsRequirementStatus: "REQUIRED", canRequestAds: true });
  openEligiblePlacement();
  const adult = await screen.findByRole("button", { name: "18 or older" });
  expect(screen.getByText("Ads blocked")).toBeVisible();
  expect(sdk.request).not.toHaveBeenCalled();
  fireEvent.click(adult);
  await screen.findByText("Ads allowed");
  expect(sdk.form).toHaveBeenCalledOnce();
});

it.each(["minor", "undisclosed", "corrupt"])("never asks Google for an ineligible saved age %s", async age => {
  localStorage.setItem("ignite-ad-privacy-v1:test:age", age);
  openEligiblePlacement();
  await waitFor(() => expect(screen.getByText("Ads blocked")).toBeVisible());
  expect(sdk.request).not.toHaveBeenCalled();
  expect(sdk.form).not.toHaveBeenCalled();
});

it("ignores the previous account’s pending UMP response", async () => {
  let finish!: (value: unknown) => void;
  sdk.request.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  localStorage.setItem("ignite-ad-privacy-v1:test:age", "adult");
  openEligiblePlacement();
  await waitFor(() => expect(sdk.request).toHaveBeenCalledOnce());
  cleanup();
  localStorage.setItem("ignite-ad-privacy-v1:test:age", "minor");
  openEligiblePlacement();
  await act(async () => finish({ status: "REQUIRED", isConsentFormAvailable: true }));
  expect(sdk.form).not.toHaveBeenCalled();
  expect(screen.getByText("Ads blocked")).toBeVisible();
});

it("does not contact Google on Free without a visible native placement", async () => {
  localStorage.setItem("ignite-ad-privacy-v1:test:age", "adult");
  openEligiblePlacement(false);
  await waitFor(() => expect(sdk.remote).toHaveBeenCalledOnce());
  expect(sdk.request).not.toHaveBeenCalled();
});

it("rejects Google’s unresolved consent even when canRequestAds is true", async () => {
  localStorage.setItem("ignite-ad-privacy-v1:test:age", "adult");
  sdk.request.mockResolvedValue({ status: "UNKNOWN", privacyOptionsRequirementStatus: "NOT_REQUIRED", canRequestAds: true });
  openEligiblePlacement();
  await waitFor(() => expect(sdk.request).toHaveBeenCalledOnce());
  expect(screen.getByText("Ads blocked")).toBeVisible();
});

it.each(["pro", "blocked"])("keeps the privacy options path off Google when eligibility is %s", async access => {
  localStorage.setItem("ignite-ad-privacy-v1:test:age", "adult");
  sdk.access.mockResolvedValue(access);
  render(
    <AdMobPrivacyProvider config={{ platform: "android", mode: "test", chatThreadMode: "independent", adUnits: {} }} account="test" scope="test">
      <Fixture visible={false} />
    </AdMobPrivacyProvider>,
  );
  await screen.findByText("Active");
  await act(async () => fireEvent.click(screen.getByText("Manage options")));
  expect(sdk.access).toHaveBeenCalledWith("test", null);
  expect(sdk.privacyOptions).not.toHaveBeenCalled();
  expect(sdk.request).not.toHaveBeenCalled();
});
