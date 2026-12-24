import { render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  queryClient: {}, prefetch: vi.fn(), warmDm: vi.fn(), restoration: "restoring", account: "viewer", online: true,
  routed: true, path: "/", filter: null as string | null, themeReady: false, scopeReady: true,
}));

vi.mock("react-router-dom", () => ({ useLocation: () => ({ pathname: mocks.path }) }));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => mocks.queryClient }));
vi.mock("@/hooks/useAuth", () => ({
  useOptionalAuth: () => ({ sessionRestoration: mocks.restoration, user: mocks.account ? { id: mocks.account } : null }),
}));
vi.mock("@/hooks/useClubTheme", () => ({
  useClubTheme: () => ({ activeClubFilter: mocks.filter, isThemeReady: mocks.themeReady, isIcpClubScopeReady: mocks.scopeReady }),
}));
vi.mock("@/hooks/useOnlineStatus", () => ({ useOnlineStatus: () => ({ isOnline: mocks.online }) }));
vi.mock("@/live/loadBackendRouting", () => ({ isFeatureRoutedToIcp: () => mocks.routed }));
vi.mock("@/live/strictIcpTransport", () => ({ strictIcpActive: () => mocks.routed }));
vi.mock("@/features/messaging/inbox/inboxSourceQueries", () => ({ prefetchIcpInbox: mocks.prefetch }));
vi.mock("@/live/privateChat/automaticSetup", () => ({ warmEncryptedDmSignIn: mocks.warmDm }));
import { IcpInboxPrefetcher } from "./IcpInboxPrefetcher";

beforeEach(() => {
  Object.assign(mocks, { restoration: "restoring", account: "viewer", online: true, routed: true, path: "/", filter: null, themeReady: false, scopeReady: true });
  sessionStorage.clear();
  mocks.prefetch.mockReset().mockResolvedValue(undefined);
  mocks.warmDm.mockReset().mockResolvedValue(undefined);
});

describe("sign-in inbox warm-up", () => {
  it("starts the entire All Clubs prefetch before theme and profile hydration", async () => {
    const shell = render(<IcpInboxPrefetcher />);
    expect(mocks.prefetch).not.toHaveBeenCalled();
    expect(mocks.warmDm).not.toHaveBeenCalled();
    mocks.restoration = "authenticated";
    shell.rerender(<IcpInboxPrefetcher />);
    await waitFor(() => expect(mocks.prefetch).toHaveBeenCalledExactlyOnceWith(mocks.queryClient, "viewer", null));
    Object.assign(mocks, { path: "/messages", filter: "selected-club", themeReady: true });
    shell.rerender(<IcpInboxPrefetcher />);
    await waitFor(() => expect(mocks.prefetch).toHaveBeenNthCalledWith(2, mocks.queryClient, "viewer", "selected-club"));
    expect(mocks.prefetch).toHaveBeenCalledTimes(2);
    expect(mocks.warmDm).toHaveBeenCalledExactlyOnceWith("viewer");
  });

  it("starts in the saved local club and uses the same query scope on navigation", async () => {
    sessionStorage.setItem("messages.localClubFilter", "my-club");
    mocks.restoration = "authenticated";
    const shell = render(<IcpInboxPrefetcher />);
    await waitFor(() => expect(mocks.prefetch).toHaveBeenCalledExactlyOnceWith(mocks.queryClient, "viewer", "my-club"));
    mocks.path = "/messages";
    shell.rerender(<IcpInboxPrefetcher />);
    expect(mocks.prefetch).toHaveBeenCalledTimes(1);
  });

  it("warms the persisted club before theme metadata finishes when its ID is already available", async () => {
    Object.assign(mocks, { restoration: "authenticated", filter: "restored-club" });
    const shell = render(<IcpInboxPrefetcher />);
    await waitFor(() => expect(mocks.prefetch).toHaveBeenCalledExactlyOnceWith(
      mocks.queryClient, "viewer", "restored-club",
    ));
    Object.assign(mocks, { path: "/messages", themeReady: true });
    shell.rerender(<IcpInboxPrefetcher />);
    expect(mocks.prefetch).toHaveBeenCalledTimes(1);
  });

  it("waits for an online ICP route and warms again after the same account signs back in", async () => {
    Object.assign(mocks, { restoration: "authenticated", online: false, routed: false, path: "/auth" });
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
    expect(mocks.warmDm).toHaveBeenCalledTimes(2);
  });
});

it("warms on another main tab once, without competing with an open thread", async () => {
  Object.assign(mocks, { restoration: "authenticated", path: "/messages/dm" });
  const shell = render(<IcpInboxPrefetcher />);
  expect(mocks.prefetch).not.toHaveBeenCalled();
  mocks.path = "/media";
  shell.rerender(<IcpInboxPrefetcher />);
  await waitFor(() => expect(mocks.prefetch).toHaveBeenCalledOnce());
  mocks.path = "/messages";
  shell.rerender(<IcpInboxPrefetcher />);
  expect(mocks.prefetch).toHaveBeenCalledOnce();
});

it("waits for the authenticated account’s scope, then warms the selected club before branding", async () => {
  Object.assign(mocks, { restoration: "authenticated", filter: "previous-account-club", scopeReady: false });
  const shell = render(<IcpInboxPrefetcher />);
  expect(mocks.prefetch).not.toHaveBeenCalled();
  Object.assign(mocks, { filter: "selected-club", scopeReady: true });
  shell.rerender(<IcpInboxPrefetcher />);
  await waitFor(() => expect(mocks.prefetch).toHaveBeenCalledExactlyOnceWith(
    mocks.queryClient, "viewer", "selected-club",
  ));
});
