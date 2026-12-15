import { render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  queryClient: {}, prefetch: vi.fn(), initialized: false, account: "viewer", online: true,
  routed: true, path: "/", filter: null as string | null, themeReady: false,
}));

vi.mock("react-router-dom", () => ({ useLocation: () => ({ pathname: mocks.path }) }));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => mocks.queryClient }));
vi.mock("@/hooks/useAuth", () => ({
  useOptionalAuth: () => ({ initialized: mocks.initialized, user: mocks.account ? { id: mocks.account } : null }),
}));
vi.mock("@/hooks/useClubTheme", () => ({
  useClubTheme: () => ({ activeClubFilter: mocks.filter, isThemeReady: mocks.themeReady }),
}));
vi.mock("@/hooks/useOnlineStatus", () => ({ useOnlineStatus: () => ({ isOnline: mocks.online }) }));
vi.mock("@/live/loadBackendRouting", () => ({ isFeatureRoutedToIcp: () => mocks.routed }));
vi.mock("@/live/strictIcpTransport", () => ({ strictIcpActive: () => mocks.routed }));
vi.mock("@/features/messaging/inbox/inboxSourceQueries", () => ({ prefetchIcpInbox: mocks.prefetch }));
import { IcpInboxPrefetcher } from "./IcpInboxPrefetcher";

beforeEach(() => {
  Object.assign(mocks, { initialized: false, account: "viewer", online: true, routed: true, path: "/", filter: null, themeReady: false });
  mocks.prefetch.mockReset().mockResolvedValue(undefined);
});

describe("sign-in inbox warm-up", () => {
  it("starts personal reads first and prefetches the selected club once its scope is known", async () => {
    const shell = render(<IcpInboxPrefetcher />);
    expect(mocks.prefetch).not.toHaveBeenCalled();
    mocks.initialized = true;
    shell.rerender(<IcpInboxPrefetcher />);
    await waitFor(() => expect(mocks.prefetch).toHaveBeenCalledExactlyOnceWith(mocks.queryClient, "viewer", "personal"));
    Object.assign(mocks, { path: "/messages", filter: "selected-club", themeReady: true });
    shell.rerender(<IcpInboxPrefetcher />);
    await waitFor(() => expect(mocks.prefetch).toHaveBeenNthCalledWith(2, mocks.queryClient, "viewer", { clubId: "selected-club" }));
    expect(mocks.prefetch).toHaveBeenCalledTimes(2);
  });

  it("warms the persisted club before theme metadata finishes when its ID is already available", async () => {
    Object.assign(mocks, { initialized: true, filter: "restored-club" });
    const shell = render(<IcpInboxPrefetcher />);
    await waitFor(() => expect(mocks.prefetch).toHaveBeenCalledExactlyOnceWith(
      mocks.queryClient, "viewer", { clubId: "restored-club" },
    ));
    Object.assign(mocks, { path: "/messages", themeReady: true });
    shell.rerender(<IcpInboxPrefetcher />);
    expect(mocks.prefetch).toHaveBeenCalledTimes(1);
  });

  it("waits for an online ICP route and warms again after the same account signs back in", async () => {
    Object.assign(mocks, { initialized: true, online: false, routed: false, path: "/auth" });
    const shell = render(<IcpInboxPrefetcher />);
    expect(mocks.prefetch).not.toHaveBeenCalled();
    Object.assign(mocks, { online: true, routed: true, path: "/" });
    shell.rerender(<IcpInboxPrefetcher />);
    await waitFor(() => expect(mocks.prefetch).toHaveBeenCalledTimes(1));
    mocks.account = "";
    shell.rerender(<IcpInboxPrefetcher />);
    mocks.account = "viewer";
    shell.rerender(<IcpInboxPrefetcher />);
    await waitFor(() => expect(mocks.prefetch).toHaveBeenCalledTimes(2));
  });
});
