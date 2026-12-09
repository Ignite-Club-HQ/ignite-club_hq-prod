import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { AdMobPrivacyProvider, useAdMobPrivacy } from "./AdMobPrivacy";

const sdk = vi.hoisted(() => ({ request: vi.fn(), form: vi.fn() }));
vi.mock("@capacitor/app", () => ({
  App: { addListener: async () => ({ remove: async () => undefined }), getState: async () => ({ isActive: true }) },
}));
vi.mock("@capacitor-community/admob", () => ({
  AdMob: { requestConsentInfo: sdk.request, showConsentForm: sdk.form },
  AdmobConsentStatus: { REQUIRED: "REQUIRED", OBTAINED: "OBTAINED", NOT_REQUIRED: "NOT_REQUIRED" },
}));

function Fixture() {
  const privacy = useAdMobPrivacy()!;
  return (
    <>
      <button onClick={privacy.offer}>Open eligible placement</button>
      <span>{privacy.allowed ? "Ads allowed" : "Ads blocked"}</span>
    </>
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
});

function openEligiblePlacement() {
  render(
    <AdMobPrivacyProvider config={{ platform: "android", mode: "test", chatThreadMode: "independent", adUnits: {} }} account="test" scope="test">
      <Fixture />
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
