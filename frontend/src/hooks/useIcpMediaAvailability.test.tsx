import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useIcpMediaAvailability } from "./useIcpMediaAvailability";

const state = vi.hoisted(() => ({ scope: "test", check: vi.fn() }));
vi.mock("@/live/mediaDecrypt", () => ({
  icpPhotoResolutionScope: () => state.scope,
  storedIcpPrincipal: () => "member",
  parseIcpBlobUrl: (url: string) => url.startsWith("https://media.test/") ? { path: new URL(url).pathname.slice(1) } : null,
  isIcpClubMediaMissing: state.check,
}));

describe("ICP photo availability", () => {
  it("updates every reference to a missing photo and skips unrelated sources", async () => {
    state.scope = "confirmed-absent";
    state.check.mockClear().mockResolvedValue(true);
    const photo = "https://media.test/clubs/one/news/old.jpg";
    const logo = "https://media.test/clubs/one/logos/logo.jpg";
    const publicPhoto = "https://example.test/other.jpg";
    const { result } = renderHook(() => useIcpMediaAvailability([photo, photo, logo, publicPhoto]));
    expect(result.current(photo)).toBe("checking");
    await waitFor(() => expect(result.current(photo)).toBe("missing"));
    expect(result.current(logo)).toBe("available");
    expect(result.current(publicPhoto)).toBe("available");
    expect(state.check).toHaveBeenCalledExactlyOnceWith(photo);
  });

  it("keeps an inconclusive result distinct from confirmed removal", async () => {
    state.scope = "transient-failure";
    state.check.mockClear().mockRejectedValue(new Error("Network unavailable"));
    const photo = "https://media.test/clubs/one/old.jpg";
    const { result } = renderHook(() => useIcpMediaAvailability([photo]));
    await waitFor(() => expect(result.current(photo)).toBe("available"));
  });

  it("revalidates an already displayed photo and hides it on confirmed removal", async () => {
    state.scope = "resume";
    state.check.mockClear().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const photo = "https://media.test/clubs/one/before-downgrade.jpg";
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000);
    try {
      const { result } = renderHook(() => useIcpMediaAvailability([photo]));
      await waitFor(() => expect(result.current(photo)).toBe("available"));
      clock.mockReturnValue(62_000);
      act(() => window.dispatchEvent(new Event("online")));
      await waitFor(() => expect(result.current(photo)).toBe("missing"));
    } finally {
      clock.mockRestore();
    }
  });
});
