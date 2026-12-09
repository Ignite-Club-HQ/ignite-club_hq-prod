import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { retirePrivateProfileSession } from "@/live/privateProfileSession";
import { IcpSubstitutionMessage } from "./IcpSubstitutionMessage";

const preview = vi.hoisted(() => vi.fn());
vi.mock("@/live/icpForegroundAlertPreview", () => ({ readIcpSubstitutionNotice: preview }));
vi.mock("@/live/featureRouter", () => ({
  withFeatureBackend: (_feature: string, providers: { icp: (ctx: object) => unknown }) => providers.icp({}),
}));

const notice = {
  id: "sub-alert", user: "coach", club: "club", kind: "pitch_board_substitution",
  related_id: ["team"], idempotency_key: "sub-window", created_at_ms: Date.now(),
};
const fallback = "A planned substitution is due";
const names = "Player off: Alex · Player on: Sam";

beforeEach(() => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  vi.stubGlobal("IntersectionObserver", undefined);
  preview.mockReset();
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("shows a loading state while resolving names and clears them when hidden", async () => {
  preview.mockResolvedValue(names);
  render(<IcpSubstitutionMessage notice={notice} fallback={fallback} />);
  expect(screen.getByText("Loading player names…")).toBeInTheDocument();
  expect(await screen.findByText(names)).toBeInTheDocument();
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(screen.getByText(fallback)).toBeInTheDocument();
  expect(screen.queryByText(names)).toBeNull();
});

it("keeps resolved names through a refresh of the same notification row", async () => {
  preview.mockResolvedValue(names);
  const { rerender } = render(<IcpSubstitutionMessage notice={notice} fallback={fallback} />);
  expect(await screen.findByText(names)).toBeInTheDocument();
  rerender(<IcpSubstitutionMessage notice={{ ...notice, related_id: [...notice.related_id] }} fallback={fallback} />);
  expect(screen.getByText(names)).toBeInTheDocument();
  expect(preview).toHaveBeenCalledOnce();
});

it("keeps the generic body if authorized names are unavailable", async () => {
  preview.mockResolvedValue(undefined);
  render(<IcpSubstitutionMessage notice={notice} fallback={fallback} />);
  expect(await screen.findByText(fallback)).toBeInTheDocument();
});

it("drops a pending preview when the private session is retired", async () => {
  let complete!: (message: string) => void;
  preview.mockReturnValue(new Promise<string>(resolve => { complete = resolve; }));
  render(<IcpSubstitutionMessage notice={notice} fallback={fallback} />);
  await vi.waitFor(() => expect(preview).toHaveBeenCalledOnce());
  await act(async () => {
    retirePrivateProfileSession();
    complete(names);
  });
  expect(screen.getByText(fallback)).toBeInTheDocument();
  expect(screen.queryByText(names)).toBeNull();
});
