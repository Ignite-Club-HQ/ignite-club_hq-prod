import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { retirePrivateProfileSession } from "@/live/privateProfileSession";
import { cachedIcpSubstitutionInboxPreview, prefetchIcpSubstitutionInboxPreviews } from "@/live/icpSubstitutionInboxPreview";
import type { FeatureBackendContext } from "@/live/featureRouter";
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
  retirePrivateProfileSession();
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  vi.stubGlobal("IntersectionObserver", undefined);
  preview.mockReset();
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("uses the ordinary notice before an uncached lookup and clears names when hidden", async () => {
  preview.mockResolvedValue(names);
  render(<IcpSubstitutionMessage notice={notice} fallback={fallback} />);
  expect(screen.getByText(fallback)).toBeInTheDocument();
  expect(screen.queryByText("Loading player names…")).toBeNull();
  expect(await screen.findByText(names)).toBeInTheDocument();
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(screen.getByText(fallback)).toBeInTheDocument();
  expect(screen.queryByText(names)).toBeNull();
});

it("shows prefetched names on the first render and reuses them when switching inbox surfaces", async () => {
  preview.mockResolvedValue(names);
  prefetchIcpSubstitutionInboxPreviews({} as FeatureBackendContext, [{ ...notice, created_at_ms: BigInt(notice.created_at_ms), read: false }]);
  await vi.waitFor(() => expect(cachedIcpSubstitutionInboxPreview(notice)).toBe(names));

  const { unmount } = render(<IcpSubstitutionMessage notice={notice} fallback={fallback} />);
  expect(screen.getByText(names)).toBeInTheDocument();
  unmount();
  render(<IcpSubstitutionMessage notice={{ ...notice, related_id: [...notice.related_id] }} fallback={fallback} />);
  expect(screen.getByText(names)).toBeInTheDocument();
  expect(preview).toHaveBeenCalledOnce();
  expect(cachedIcpSubstitutionInboxPreview({ ...notice, user: "another-coach" })).toBeUndefined();
  expect(cachedIcpSubstitutionInboxPreview({ ...notice, related_id: ["different-team"] })).toBeUndefined();
  act(() => retirePrivateProfileSession());
  expect(cachedIcpSubstitutionInboxPreview(notice)).toBeUndefined();
  expect(screen.queryByText(names)).toBeNull();
});

it("joins a lookup that the closed bell already started", async () => {
  let complete!: (message: string) => void;
  preview.mockReturnValue(new Promise<string>(resolve => { complete = resolve; }));
  prefetchIcpSubstitutionInboxPreviews({} as FeatureBackendContext, [{ ...notice, read: false }]);
  await vi.waitFor(() => expect(preview).toHaveBeenCalledOnce());
  render(<IcpSubstitutionMessage notice={notice} fallback={fallback} />);
  await act(async () => complete(names));
  expect(screen.getByText(names)).toBeInTheDocument();
  expect(preview).toHaveBeenCalledOnce();
});

it("only prefetches a few new unread substitution alerts", async () => {
  preview.mockResolvedValue(names);
  const created_at_ms = Date.now();
  const recent = Array.from({ length: 6 }, (_, index) => ({ ...notice, id: `sub-${index}`, read: false, created_at_ms }));
  prefetchIcpSubstitutionInboxPreviews({} as FeatureBackendContext, [
    { ...notice, id: "read", read: true },
    { ...notice, id: "old", read: false, created_at_ms: Date.now() - 10 * 60_000 },
    { ...notice, id: "other-kind", read: false, kind: "event_reminder" },
    ...recent,
  ]);
  await vi.waitFor(() => expect(preview.mock.calls.map(([, row]) => row.id).sort()).toEqual(["sub-0", "sub-1", "sub-2", "sub-3"]));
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
