import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import placements from "../../../native/admob-placements.json";
import type { AdMobPlacementName } from "@/lib/adMobBuild";
import { AdMobPlacement } from "./AdMobPlacement";

const mocks = vi.hoisted(() => ({ access: vi.fn(), attach: vi.fn(), detach: vi.fn(), offer: vi.fn() }));
vi.mock("@/components/ads/useAdPlacementAccess", () => ({ useAdPlacementAccess: mocks.access }));
vi.mock("@/components/ads/AdMobPrivacy", () => ({
  useAdMobPrivacy: () => ({
    active: true, paused: false, account: "member", age: "adult", allowed: true,
    config: { mode: "test" }, offer: mocks.offer,
  }),
}));
vi.mock("@capacitor-community/admob", () => ({}));
vi.mock("@/lib/adMobNativeFeed", () => ({ attachAdMobSlot: mocks.attach }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.access.mockReturnValue("pro");
  mocks.attach.mockReturnValue(mocks.detach);
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private callback: (entries: Array<{ isIntersecting: boolean }>) => void) {}
    observe() { this.callback([{ isIntersecting: true }]); }
    disconnect() {}
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("native commercial ad placements", () => {
  it.each(Object.keys(placements) as AdMobPlacementName[])("keeps %s unavailable in Pro", placement => {
    render(<AdMobPlacement placement={placement} clubId="club" teamId="team-pro" />);
    expect(mocks.access).toHaveBeenLastCalledWith("member", "club", "team-pro", true);
    expect(screen.queryByLabelText("Advertisement")).not.toBeInTheDocument();
    expect(mocks.attach).not.toHaveBeenCalled();
    expect(mocks.offer).not.toHaveBeenCalled();
  });

  it("mounts in a confirmed Free team and detaches when the team becomes Pro", async () => {
    mocks.access.mockReturnValue("free");
    const { rerender } = render(<AdMobPlacement placement="team-page" clubId="club" teamId="team" />);
    await waitFor(() => expect(mocks.attach).toHaveBeenCalledOnce());
    mocks.access.mockReturnValue("pro");
    rerender(<AdMobPlacement placement="team-page" clubId="club" teamId="team" />);
    expect(screen.queryByLabelText("Advertisement")).not.toBeInTheDocument();
    expect(mocks.detach).toHaveBeenCalledOnce();
  });
});
