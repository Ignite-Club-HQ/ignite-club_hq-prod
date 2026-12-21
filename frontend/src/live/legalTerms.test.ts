import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  myTermsAcceptance: vi.fn(),
  myInitialInviteTermsVersion: vi.fn(),
  readLiveAppConfig: vi.fn(),
  setTermsAcceptance: vi.fn(),
  getTermsAcceptance: vi.fn(),
  dispose: vi.fn(),
}));

vi.mock("./identityAccess", () => ({
  connectLiveIdentityAccessClientWithIdentity: vi.fn(async () => ({
    client: {
      myTermsAcceptance: mocks.myTermsAcceptance,
      myInitialInviteTermsVersion: mocks.myInitialInviteTermsVersion,
      setTermsAcceptance: mocks.setTermsAcceptance,
      getTermsAcceptance: mocks.getTermsAcceptance,
      dispose: mocks.dispose,
    },
  })),
  isLiveIdentityAccessConfigured: () => true,
}));

vi.mock("./targetRegistry", () => ({
  getActiveIcpTarget: () => ({ alias: "test", canisterIds: {} }),
}));
vi.mock("./appConfig", () => ({ readLiveAppConfig: mocks.readLiveAppConfig }));

import { fetchIcpTermsAcceptanceFor, fetchInitialInviteTermsVersion, fetchMyIcpTermsAcceptance, readIcpProfileTerms, setIcpTermsAcceptance } from "./legalTerms";
import { getActiveIcpTarget } from "./targetRegistry";

const identity = {} as never;

describe("legalTerms", () => {
  it("maps a missing acceptance to null", async () => {
    mocks.myTermsAcceptance.mockResolvedValueOnce([]);
    const result = await fetchMyIcpTermsAcceptance(identity);
    expect(result).toBeNull();
    expect(mocks.dispose).toHaveBeenCalled();
  });

  it("does not need to load the release for a returning invitee", async () => {
    mocks.myInitialInviteTermsVersion.mockResolvedValueOnce([]);
    mocks.readLiveAppConfig.mockClear();
    await expect(fetchInitialInviteTermsVersion(identity, getActiveIcpTarget())).resolves.toBeNull();
    expect(mocks.readLiveAppConfig).not.toHaveBeenCalled();
  });

  it("requires the approved version to match the target's published documents", async () => {
    const target = getActiveIcpTarget();
    mocks.myInitialInviteTermsVersion.mockResolvedValueOnce([20261221]);
    mocks.readLiveAppConfig.mockResolvedValueOnce("2026-12-21");
    await expect(fetchInitialInviteTermsVersion(identity, target)).resolves.toBe(20261221);
    expect(mocks.readLiveAppConfig).toHaveBeenCalledWith("legal_document_release", target);
  });

  it.each(["2026-11-13", null])("refuses to show an unverified release %s", async release => {
    mocks.myInitialInviteTermsVersion.mockResolvedValueOnce([20261221]);
    mocks.readLiveAppConfig.mockResolvedValueOnce(release);
    await expect(fetchInitialInviteTermsVersion(identity, getActiveIcpTarget())).rejects.toThrow(/could not be verified/);
  });

  it.each([
    [null, false],
    [20260801, false],
    [20261221, true],
  ])("checks whether receipt %s already covers the profile setup release", async (receipt, alreadyAccepted) => {
    const target = getActiveIcpTarget();
    mocks.readLiveAppConfig.mockResolvedValueOnce("2026-12-21");
    mocks.myTermsAcceptance.mockResolvedValueOnce(receipt === null ? [] : [
      { account_id: "acct-1", terms_version: receipt, accepted_at_ms: 1000n },
    ]);
    await expect(readIcpProfileTerms(identity, target)).resolves.toEqual({
      release: "2026-12-21", version: 20261221, alreadyAccepted,
    });
  });

  it("blocks profile confirmation when the published version is invalid", async () => {
    mocks.readLiveAppConfig.mockResolvedValueOnce("2026-02-31");
    mocks.myTermsAcceptance.mockResolvedValueOnce([]);
    await expect(readIcpProfileTerms(identity, getActiveIcpTarget())).rejects.toThrow(/No valid published/);
  });

  it("maps an existing acceptance", async () => {
    mocks.myTermsAcceptance.mockResolvedValueOnce([
      { account_id: "acct-1", terms_version: 3, accepted_at_ms: 1000n },
    ]);
    const result = await fetchMyIcpTermsAcceptance(identity);
    expect(result).toEqual({ accountId: "acct-1", termsVersion: 3, acceptedAtMs: 1000 });
  });

  it("sets terms acceptance and maps the response", async () => {
    mocks.setTermsAcceptance.mockResolvedValueOnce({
      account_id: "acct-1",
      terms_version: 4,
      accepted_at_ms: 2000n,
    });
    const result = await setIcpTermsAcceptance(identity, 4);
    expect(mocks.setTermsAcceptance).toHaveBeenCalledWith(4);
    expect(result).toEqual({ accountId: "acct-1", termsVersion: 4, acceptedAtMs: 2000 });
  });

  it("fetches another account's acceptance (owner/governor gated)", async () => {
    mocks.getTermsAcceptance.mockResolvedValueOnce([]);
    const result = await fetchIcpTermsAcceptanceFor(identity, "acct-2");
    expect(mocks.getTermsAcceptance).toHaveBeenCalledWith("acct-2");
    expect(result).toBeNull();
  });
});
