import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedIcpTestData } from "./seedIcpTestData";

const mocks = vi.hoisted(() => ({ dispatch: vi.fn(), createClub: vi.fn(), saveTeam: vi.fn() }));
vi.mock("./featureRouter", () => ({ withFeatureBackend: mocks.dispatch }));
vi.mock("./features/club", () => ({ createLiveClub: mocks.createClub, saveLiveTeam: mocks.saveTeam }));

const routedContext = { target: { alias: "verified-owning-group" }, identity: { getPrincipal: () => "fixture-principal" } };
const options = { clubName: "Test fixture", photos: 0, messagesPerTeamChat: 0, clubChatMessages: 0, onProgress: vi.fn() };
const stopped = new Error("Stop after verifying the first scoped call");

describe("ICP test club seeding", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.createClub.mockRejectedValue(stopped);
    mocks.saveTeam.mockRejectedValue(stopped);
  });

  it("creates the club in the assigned group with the ID returned by placement", async () => {
    const placedId = "e17cb59c-6462-4baa-9b2c-b42c3baf9657";
    mocks.dispatch.mockImplementation(async (_feature, providers, scope) => {
      expect(scope.newClubId).toMatch(/^[a-f0-9-]{36}$/);
      scope.newClubId = placedId;
      return providers.icp(routedContext);
    });

    await expect(seedIcpTestData(options)).rejects.toBe(stopped);
    expect(mocks.createClub).toHaveBeenCalledExactlyOnceWith(routedContext, placedId, options.clubName,
      expect.any(String), "Synthetic club for testing", "soccer", "AU");
  });

  it("writes to an existing club's group once and keeps its club ID", async () => {
    const existingClubId = "existing-club";
    mocks.dispatch.mockImplementation(async (_feature, providers, scope) => {
      expect(scope).toMatchObject({ clubId: existingClubId, writeKey: expect.any(String), attempts: 1 });
      return providers.icp(routedContext);
    });

    await expect(seedIcpTestData({ ...options, existingClubId })).rejects.toBe(stopped);
    expect(mocks.saveTeam).toHaveBeenCalledExactlyOnceWith(routedContext, expect.objectContaining({ club_id: existingClubId }));
    expect(mocks.createClub).not.toHaveBeenCalled();
  });

  it("makes no writes if placement cannot be verified", async () => {
    mocks.dispatch.mockRejectedValue(new Error("No healthy group with capacity"));

    await expect(seedIcpTestData(options)).rejects.toThrow("No healthy group with capacity");
    expect(mocks.createClub).not.toHaveBeenCalled();
    expect(mocks.saveTeam).not.toHaveBeenCalled();
  });
});
