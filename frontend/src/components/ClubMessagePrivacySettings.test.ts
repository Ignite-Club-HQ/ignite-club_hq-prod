import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getLiveClubDmSettings: vi.fn(),
  from: vi.fn(),
}));

vi.mock("@/live/featureRouter", () => ({
  withFeatureBackend: async (
    _feature: string,
    providers: { supabase: () => Promise<unknown>; icp: (ctx: { target: string }) => Promise<unknown> },
    _scope: unknown,
  ) => providers.icp({ target: "dev" }),
}));

vi.mock("@/live/features/messaging", () => ({
  getLiveClubDmSettings: mocks.getLiveClubDmSettings,
  setLiveClubMessagePrivacy: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: mocks.from },
}));

import { readClubMessagePrivacy } from "./ClubMessagePrivacySettings";

describe("readClubMessagePrivacy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reads Internet Identity message privacy from the owning club's messaging service", async () => {
    mocks.getLiveClubDmSettings.mockResolvedValue({
      club_id: "club-1",
      dm_disabled: false,
      attachments_disabled: false,
      allowed_roles: [],
      force_disable_previews: true,
      ai_catch_up_enabled: false,
    });

    await expect(readClubMessagePrivacy("club-1")).resolves.toEqual({
      id: "club-1",
      force_disable_message_previews: true,
    });
    expect(mocks.getLiveClubDmSettings).toHaveBeenCalledWith({ target: "dev" }, "club-1");
    expect(mocks.from).not.toHaveBeenCalled();
  });
});
