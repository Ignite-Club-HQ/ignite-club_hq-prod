import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { Link, MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { DesktopProGate } from "./DesktopProGate";

const role = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/useIsAppAdmin", () => ({ useIsAppAdmin: role }));
vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "test" } }),
}));
vi.mock("@/hooks/useClubTheme", () => ({
  useClubTheme: () => ({ activeClubFilter: "free" }),
}));
vi.mock("@/hooks/useUserHasAnyClubPro", () => ({
  useUserHasAnyClubPro: () => ({ hasAnyClubPro: false }),
}));
vi.mock("@/hooks/useClubProAccess", () => ({
  useClubProAccess: () => ({ hasPro: false }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }: { queryKey: string[] }) => ({
    data: queryKey[0] === "desktop-gate-has-any-club" ? true : [],
    isLoading: false,
  }),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/live/featureRouter", () => ({ mergeListsById: vi.fn() }));
vi.mock("@/live/authBackendMode", () => ({ resolveAuthBackend: () => "icp" }));
vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => false },
}));
vi.mock("@/components/ui/logo-image", () => ({ LogoImage: () => null }));

afterEach(() => {
  cleanup();
  role.mockReset();
});

function open(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <DesktopProGate />
      <Link to="/clubs/free">Club</Link>
    </MemoryRouter>,
  );
}
const lock = () =>
  screen.queryByRole("dialog", { name: "Desktop access requires Pro" });

it.each(["/admin", "/admin/", "/admin/settings?tab=fees"])(
  "allows verified app admins on %s only until navigation",
  (path) => {
    role.mockReturnValue({ isAppAdmin: true, isLoading: false, error: null });
    open(path);
    expect(lock()).toBeNull();
    fireEvent.click(screen.getByText("Club"));
    expect(lock()).not.toBeNull();
  },
);

it.each([
  { isAppAdmin: false, isLoading: false, error: null },
  { isAppAdmin: true, isLoading: true, error: null },
  {
    isAppAdmin: true,
    isLoading: false,
    error: new Error("role lookup failed"),
  },
])("keeps the free club gate without confirmed app-admin access", (result) => {
  role.mockReturnValue(result);
  open("/admin");
  expect(lock()).not.toBeNull();
});

it.each(["/administrator", "/clubs/free/admin", "/messages/club-admin/1"])(
  "keeps %s outside the exception",
  (path) => {
    open(path);
    expect(lock()).not.toBeNull();
    expect(role).not.toHaveBeenCalled();
  },
);
