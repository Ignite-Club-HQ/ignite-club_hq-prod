import { describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { isOptimisticSettled, useEncryptedDm } from "./useEncryptedDm";

const open = vi.hoisted(() => vi.fn());
vi.mock("./automaticSetup", () => ({ openEncryptedDm: open }));

describe("encrypted DM on the normal thread", () => {
  it("keeps the existing email route independent of ICP", () => {
    open.mockClear();
    const { result } = renderHook(() => useEncryptedDm("email", "dm", false));
    expect(result.current.status).toBe("off");
    expect(open).not.toHaveBeenCalled();
  });

  it("fails closed when the encrypted route refuses the connection", async () => {
    open.mockRejectedValueOnce(new Error("Unavailable"));
    const { result } = renderHook(() => useEncryptedDm("alice", "dm", true));
    expect(result.current.status).toBe("loading");
    await waitFor(() => expect(result.current.status).toBe("error"));
  });

  it("retires the old thread on account change and logout", async () => {
    const closeA = vi.fn(), closeB = vi.fn();
    open.mockResolvedValueOnce({ session: { scope: { principal: "alice" } }, close: closeA });
    open.mockResolvedValueOnce({ session: { scope: { principal: "bob" } }, close: closeB });
    const { result, rerender, unmount } = renderHook(({ user }) => useEncryptedDm(user, "dm", true), {
      initialProps: { user: "alice" },
    });
    await waitFor(() => expect(result.current).toMatchObject({ status: "ready", session: { scope: { principal: "alice" } } }));
    rerender({ user: "bob" });
    expect(result.current.status).toBe("loading");
    expect(closeA).toHaveBeenCalledOnce();
    await waitFor(() => expect(result.current).toMatchObject({ status: "ready", session: { scope: { principal: "bob" } } }));
    unmount();
    expect(closeB).toHaveBeenCalledOnce();
  });

  it("settles an optimistic send by exact ID", () => {
    const pending = { id: "new", body: "Same text", sentAtMs: 1000, status: "sending" as const };
    expect(isOptimisticSettled(pending, [{ id: "other" }])).toBe(false);
    expect(isOptimisticSettled(pending, [{ id: "new" }])).toBe(true);
  });
});
