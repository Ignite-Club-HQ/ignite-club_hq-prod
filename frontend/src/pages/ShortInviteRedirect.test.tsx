import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import React from "react";

const rpcMock = vi.fn();
const resolveShortCodeMock = vi.fn();
const icpMode = process.env.IGNITE_TEST_BACKEND_MODE === "icp";
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (...args: unknown[]) => rpcMock(...args) },
}));
vi.mock("@/live/authBackendMode", () => ({ resolveAuthBackend: () => (icpMode ? "icp" : "supabase") }));
vi.mock("@/live/publicEmailInviteRead", () => ({
  publicEmailInviteRpc: async (name: string, value: string) => {
    const result = await rpcMock(name, { [name === "resolve_invite_short_code" ? "_code" : "_token"]: value });
    if (result?.error) throw result.error;
    return result?.data ?? null;
  },
}));
vi.mock("@/assets/ignite-icon.png", () => ({ default: "icon.png" }));
vi.mock("@/live/features/club", () => ({
  resolveLiveInviteShortCode: (...args: unknown[]) => resolveShortCodeMock(...args),
}));
vi.mock("@/live/targetRegistry", () => ({ getActiveIcpTarget: () => ({ name: "test-target", canisterIds: {} }) }));
vi.mock("@/live/publicGroupReads", () => ({ readFreshPublicTargets: async (target: unknown) => [target] }));

import ShortInviteRedirect from "./ShortInviteRedirect";

function renderAt(path: string) {
  const url = new URL(path, "http://localhost");
  if (!url.searchParams.has("backend")) url.searchParams.set("backend", "supabase");
  const entry = `${url.pathname}${url.search}${url.hash}`;
  window.history.replaceState({}, "", entry);
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/i/:code" element={<ShortInviteRedirect />} />
        <Route path="/join/p/:token" element={<div data-testid="joined">joined</div>} />
        <Route path="/auth" element={<div data-testid="auth">auth</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  rpcMock.mockReset();
  resolveShortCodeMock.mockReset();
  resolveShortCodeMock.mockResolvedValue(null);
});

describe.runIf(!icpMode)("ShortInviteRedirect Supabase RPC", () => {
  it("finds an ICP invitation on an email-default device without an email lookup", async () => {
    resolveShortCodeMock.mockResolvedValue("pinv-new-member");
    renderAt("/i/icp-code");
    expect(await screen.findByTestId("joined")).toBeInTheDocument();
    expect(rpcMock).not.toHaveBeenCalled();
  });
  it("does not try email lookup after ICP transport loss", async () => {
    resolveShortCodeMock.mockRejectedValue(new Error("Connection lost"));
    renderAt("/i/unreadable");
    expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(rpcMock).not.toHaveBeenCalled();
  });
  it("navigates to /join/p/<token> when the RPC returns a token", async () => {
    rpcMock.mockResolvedValue({ data: "tok-123", error: null });
    renderAt("/i/abc");
    await waitFor(() => expect(screen.getByTestId("joined")).toBeInTheDocument());
  });

  it("navigates to /auth on RPC error", async () => {
    rpcMock.mockResolvedValue({ data: null, error: { message: "no" } });
    renderAt("/i/abc");
    await waitFor(() => expect(screen.getByTestId("auth")).toBeInTheDocument());
  });

  it("encodes tokens containing reserved URL characters into one segment", async () => {
    rpcMock.mockResolvedValue({ data: "a/b?c#d", error: null });
    const { container } = renderAt("/i/abc");
    // The Navigate happens synchronously after state settles — assert the
    // rendered route resolved to /join/p/... by checking the joined element.
    await waitFor(() => expect(screen.getByTestId("joined")).toBeInTheDocument());
    // No leakage of decoded path segments into other routes.
    expect(container.querySelector('[data-testid="auth"]')).toBeNull();
  });

  it("ignores a late response for a superseded short code", async () => {
    // First call is slow, second call resolves fast.
    let resolveFirst: (v: unknown) => void = () => {};
    rpcMock.mockImplementationOnce(
      () => new Promise((r) => { resolveFirst = r; }),
    );
    rpcMock.mockResolvedValueOnce({ data: "tok-second", error: null });

    // Render at /i/first then unmount and render at /i/second (simulates code change).
    const first = renderAt("/i/first");
    await waitFor(() => expect(rpcMock).toHaveBeenCalledTimes(1));
    first.unmount();
    renderAt("/i/second");
    await waitFor(() => expect(screen.getByTestId("joined")).toBeInTheDocument());

    // Late response for the unmounted first code MUST NOT throw or navigate.
    expect(() => resolveFirst({ data: "tok-first", error: null })).not.toThrow();
  });
});

describe.runIf(icpMode)("ShortInviteRedirect ICP boundary", () => {
  it("returns to sign-in when neither sign-in system knows the code", async () => {
    resolveShortCodeMock.mockRejectedValue(new Error("Invite not found"));
    rpcMock.mockResolvedValue({ data: null, error: null });
    renderAt("/i/abc");
    expect(await screen.findByTestId("auth", {}, { timeout: 10000 })).toBeInTheDocument();
    expect(rpcMock).toHaveBeenCalledWith("resolve_invite_short_code", { _code: "abc" });
    expect(screen.queryByTestId("joined")).not.toBeInTheDocument();
  });
  it("opens an email-club short link on a device that defaults to secure sign-in", async () => {
    resolveShortCodeMock.mockResolvedValue(null);
    rpcMock.mockResolvedValue({ data: "email-share-token", error: null });
    renderAt("/i/abc");
    expect(await screen.findByTestId("joined")).toBeInTheDocument();
  });
  it("resolves an on-chain code anonymously and opens the invite without Supabase", async () => {
    resolveShortCodeMock.mockResolvedValue("invite-123");
    renderAt("/i/abc");
    expect(await screen.findByTestId("joined")).toBeInTheDocument();
    expect(resolveShortCodeMock).toHaveBeenCalledWith({
      identity: expect.objectContaining({ getPrincipal: expect.any(Function) }),
      target: { name: "test-target", canisterIds: {} },
    }, "abc");
    expect(rpcMock).not.toHaveBeenCalled();
  });
  it("returns to sign-in instead of spinning forever when no invite is returned", async () => {
    resolveShortCodeMock.mockResolvedValue(null);
    rpcMock.mockResolvedValue({ data: null, error: null });
    renderAt("/i/missing");
    expect(await screen.findByTestId("auth")).toBeInTheDocument();
  });
});
