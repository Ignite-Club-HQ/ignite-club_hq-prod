import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Identity } from "@icp-sdk/core/agent";
import { exportMyIcpAccountData } from "./accountData";
import { retirePrivateProfileSession } from "./privateProfileSession";
import type { IcpTargetConfig } from "./targetRegistry";

const mocks = vi.hoisted(() => ({
  getProfile: vi.fn(),
  readName: vi.fn(),
  dispose: vi.fn(),
}));

vi.mock("./identityAccess", () => ({
  isLiveIdentityAccessConfigured: () => true,
  connectLiveIdentityAccessClientWithIdentity: async () => ({
    client: {
      whoami: async () => ({ id: "synthetic-account", principals: [], version: 1n }),
      getProfile: mocks.getProfile,
      myRoles: async () => [],
      myTermsAcceptance: async () => [],
      getMyEntitlements: async () => [],
      dispose: mocks.dispose,
    },
  }),
}));
vi.mock("./privateProfileNames", () => ({ readPrivateOwnProfileName: mocks.readName }));

const identity = {} as Identity;
const target = {
  provider: "icp",
  alias: "dev",
  networkKind: "cloud_engine",
  host: "https://dev.example.invalid",
  deploymentClass: "cloud_engine",
  canisterIds: { pii_access_control: "authority" },
} satisfies IcpTargetConfig;
const opaqueName = "pii-display-name:v1:authority:subject";

describe("ICP caller account download", () => {
  beforeEach(() => {
    mocks.getProfile.mockReset().mockResolvedValue({ display_name: opaqueName, avatar_ref: [] });
    mocks.readName.mockReset().mockResolvedValue("Corrected synthetic name");
    mocks.dispose.mockClear();
  });

  it("downloads the verified own name in place of its internal reference", async () => {
    const exported = await exportMyIcpAccountData(identity, target);
    expect(exported.profile).toEqual({ displayName: "Corrected synthetic name", avatarRef: null });
    expect(JSON.stringify(exported)).not.toContain(opaqueName);
    expect(mocks.readName).toHaveBeenCalledWith({ identity, target }, opaqueName, { scheduleBackfill: false });
    expect(mocks.dispose).toHaveBeenCalledOnce();
  });

  it("includes an older plaintext profile without asking for a key", async () => {
    mocks.getProfile.mockResolvedValue({ display_name: "Existing synthetic name", avatar_ref: ["avatar"] });
    await expect(exportMyIcpAccountData(identity, target)).resolves.toMatchObject({
      profile: { displayName: "Existing synthetic name", avatarRef: "avatar" },
    });
    expect(mocks.readName).not.toHaveBeenCalled();
  });

  it("permits an account whose profile was never set", async () => {
    mocks.getProfile.mockRejectedValue(new Error("Profile not set"));
    await expect(exportMyIcpAccountData(identity, target)).resolves.toMatchObject({ profile: null });
  });

  it("does not treat an unavailable profile or name as a successful export", async () => {
    mocks.getProfile.mockRejectedValueOnce(new Error("Profile service unavailable"));
    await expect(exportMyIcpAccountData(identity, target)).rejects.toThrow("Profile service unavailable");
    mocks.readName.mockRejectedValueOnce(new Error("Name authority unavailable"));
    await expect(exportMyIcpAccountData(identity, target)).rejects.toThrow("Name authority unavailable");
  });

  it("does not finish a download after the private profile session retires", async () => {
    mocks.readName.mockImplementationOnce(async () => {
      retirePrivateProfileSession();
      return "Previous account name";
    });
    await expect(exportMyIcpAccountData(identity, target)).rejects.toThrow("Private profile session retired");
  });
});
