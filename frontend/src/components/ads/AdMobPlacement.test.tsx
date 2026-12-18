import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import placements from "../../../native/admob-placements.json";
import type { AdMobPlacementName } from "@/lib/adMobBuild";
import { AdMobPlacement } from "./AdMobPlacement";

const mocks = vi.hoisted(() => ({ access: vi.fn(), attach: vi.fn(), detach: vi.fn(), offer: vi.fn(), allowed: true, age: "adult" }));
vi.mock("@/components/ads/useAdPlacementAccess", () => ({ useAdPlacementAccess: mocks.access }));
vi.mock("@/components/ads/AdMobPrivacy", () => ({
  useCommercialPrivacy: () => null,
  useAdMobPrivacy: () => ({
    active: true, paused: false, account: "member", age: mocks.age, allowed: mocks.allowed,
    config: { mode: "test" }, offer: mocks.offer,
  }),
}));
vi.mock("@capacitor-community/admob", () => ({}));
vi.mock("@/lib/adMobNativeFeed", () => ({ attachAdMobSlot: mocks.attach }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.access.mockImplementation((_account, _club, _team, enabled) => enabled ? "pro" : undefined);
  mocks.allowed = true;
  mocks.age = "adult";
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

  it("checks Free eligibility as the slot approaches without offering consent or attaching until visible", async () => {
    const callbacks = new Map<string, (visible: boolean) => void>();
    vi.stubGlobal("IntersectionObserver", class {
      constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void, options?: { rootMargin?: string }) {
        callbacks.set(options?.rootMargin ?? "visible", isIntersecting => callback([{ isIntersecting }]));
      }
      observe() {}
      disconnect() {}
    });
    mocks.access.mockImplementation((_account, _club, _team, enabled) => enabled ? "free" : undefined);
    const { rerender } = render(<AdMobPlacement placement="messages" clubId="free" />);
    act(() => callbacks.get("240px 0px")?.(true));
    expect(mocks.access).toHaveBeenLastCalledWith("member", "free", null, true);
    expect(mocks.offer).not.toHaveBeenCalled();
    expect(mocks.attach).not.toHaveBeenCalled();

    act(() => callbacks.get("visible")?.(true));
    await waitFor(() => expect(mocks.attach).toHaveBeenCalledOnce());
    expect(mocks.offer).toHaveBeenCalledOnce();
    act(() => callbacks.get("visible")?.(false));
    act(() => callbacks.get("visible")?.(true));
    expect(mocks.attach).toHaveBeenCalledOnce();
    expect(mocks.detach).not.toHaveBeenCalled();

    rerender(<AdMobPlacement placement="messages" clubId="other-club" />);
    expect(mocks.detach).toHaveBeenCalledOnce();
    expect(mocks.access).toHaveBeenLastCalledWith("member", "other-club", null, false);
  });

  it("keeps the native slot unavailable when consent is missing, even in view", () => {
    mocks.access.mockImplementation((_account, _club, _team, enabled) => enabled ? "free" : undefined);
    mocks.allowed = false;
    mocks.age = "unknown";
    render(<AdMobPlacement placement="messages" clubId="free" />);
    expect(mocks.offer).toHaveBeenCalledOnce();
    expect(mocks.attach).not.toHaveBeenCalled();
  });

});
