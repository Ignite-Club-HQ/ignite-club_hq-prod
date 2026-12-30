/**
 * Regression tests for post-authentication redirect handling on AuthPage.
 *
 * These lock in three properties of the fix:
 *   1. A pending `redirectAfterAuth` (including query + hash) survives auth
 *      resolution and is used as the <Navigate> destination.
 *   2. The stored destination is consumed exactly once.
 *   3. Hostile / off-origin destinations are rejected in favour of `/`.
 *
 * We stub `useAuth` and `usePasskey` so the test drives AuthPage purely on
 * the auth-state props that matter for the redirect decision, and we render
 * a sibling route so a resulting <Navigate> flips the visible content.
 */
import React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { MemoryRouter, Routes, Route, useLocation } from "react-router-dom";

const useAuthMock = vi.fn();
const requiresInvite = vi.hoisted(() => vi.fn(() => false));
vi.mock("@/lib/emailSignupPolicy", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/emailSignupPolicy")>(),
  emailSignupRequiresInvite: requiresInvite,
}));
vi.mock("@/live/authBackendMode", () => ({
  isIcpAuthAvailable: () => true,
  isAuthChoiceOverrideOrigin: () => true,
  useIcpAuthScreen: () => true,
  shouldOfferAuthMethodChoice: () => false,
  authMethodEmailClubNames: () => [],
  readAuthChoice: () => null,
  setAuthMethodChoice: () => undefined,
}));
vi.mock("@/live/authEntryContext", async importOriginal => ({
  ...await importOriginal<typeof import("@/live/authEntryContext")>(),
  prepareAuthEntryContext: async () => ({ method: "icp", error: null }),
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => useAuthMock() }));
vi.mock("@/hooks/usePasskey", () => ({
  usePasskey: () => ({
    isAvailable: false,
    isRegistered: false,
    nativeBiometricInfo: null,
    loading: false,
    authenticateWithPasskey: vi.fn(),
    storeCredentialsForNativeBiometric: vi.fn(),
  }),
  isPlatformAuthenticatorAvailable: async () => false,
}));
vi.mock("@/hooks/useOnlineStatus", () => ({ useOnlineStatus: () => ({ isOnline: true }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => false } }));
vi.mock("@capacitor/keyboard", () => ({ Keyboard: { addListener: () => ({ remove: () => {} }) } }));
vi.mock("@/components/ForgotPasswordDialog", () => ({ ForgotPasswordDialog: () => null }));
vi.mock("@/components/InviteFlowProgress", () => ({
  InviteFlowProgress: () => null,
  getInviteFlowContext: () => null,
  clearInviteFlowContext: () => {},
}));

import AuthPage from "./AuthPage";
import { ADULT_ACCOUNT_CONFIRMATION_REQUIRED } from "@/lib/internetIdentitySignInHelp";

const authedUser = {
  id: "user-1",
  created_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
} as any;

function ProfileDestination() {
  const location = useLocation();
  return <div>complete-profile-page{location.state?.icpInviteReturn && <p>{location.state.icpInviteReturn}</p>}</div>;
}

function renderAuthPage() {
  return render(
    <MemoryRouter initialEntries={["/auth"]}>
      <Routes>
        <Route path="/auth" element={<AuthPage />} />
        <Route path="/events" element={<div>events-page</div>} />
        <Route path="/" element={<div>home-page</div>} />
        <Route path="/complete-profile" element={<ProfileDestination />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  sessionStorage.clear();
  requiresInvite.mockReturnValue(false);
  useAuthMock.mockReset();
  useAuthMock.mockReturnValue({
    user: authedUser,
    profile: { id: "user-1", display_name: "Alex", avatar_url: "x" },
    initialized: true,
    profileLoading: false,
    profileResolved: true,
    profileError: false,
    signIn: vi.fn(),
    signUp: vi.fn(),
    signInWithGoogle: vi.fn(),
    loading: false,
  });
});

describe("AuthPage post-auth redirect", () => {
  it("routes an authenticated visitor to the stored destination with query + hash preserved", async () => {
    sessionStorage.setItem("redirectAfterAuth", "/events?view=calendar#upcoming");

    renderAuthPage();

    await waitFor(() => expect(screen.getByText("events-page")).toBeInTheDocument());
    // Stored destination must be consumed exactly once.
    expect(sessionStorage.getItem("redirectAfterAuth")).toBeNull();
  });

  it("falls back to home when no destination is stored", async () => {
    renderAuthPage();
    await waitFor(() => expect(screen.getByText("home-page")).toBeInTheDocument());
  });

  it("rejects hostile off-origin destinations and routes to home", async () => {
    sessionStorage.setItem("redirectAfterAuth", "//evil.example/steal");
    renderAuthPage();
    await waitFor(() => expect(screen.getByText("home-page")).toBeInTheDocument());
    // Hostile value is wiped so it can't be inherited by a later sign-in.
    expect(sessionStorage.getItem("redirectAfterAuth")).toBeNull();
  });

  it("rejects absolute URLs", async () => {
    sessionStorage.setItem("redirectAfterAuth", "https://reference.invalid");
    renderAuthPage();
    await waitFor(() => expect(screen.getByText("home-page")).toBeInTheDocument());
    expect(sessionStorage.getItem("redirectAfterAuth")).toBeNull();
  });

  it("does not treat /auth as a valid destination (no loop)", async () => {
    sessionStorage.setItem("redirectAfterAuth", "/auth?mode=signup");
    renderAuthPage();
    await waitFor(() => expect(screen.getByText("home-page")).toBeInTheDocument());
  });

  it("routes to /complete-profile when display_name is missing, ignoring stored destination is NOT required", async () => {
    // When a stored destination exists, it wins even if profile isn't complete —
    // this matches the invite flow behaviour where users are sent to the
    // invite target and complete profile there.
    sessionStorage.setItem("redirectAfterAuth", "/events");
    useAuthMock.mockReturnValue({
      user: authedUser,
      profile: { id: "user-1", display_name: null, avatar_url: null },
      initialized: true,
      profileLoading: false,
      profileResolved: true,
      profileError: false,
      signIn: vi.fn(),
      signUp: vi.fn(),
      signInWithGoogle: vi.fn(),
      loading: false,
    });
    renderAuthPage();
    await waitFor(() => expect(screen.getByText("events-page")).toBeInTheDocument());
  });

  it("routes to /complete-profile when there is no stored destination and display_name is missing", async () => {
    useAuthMock.mockReturnValue({
      user: authedUser,
      profile: { id: "user-1", display_name: null, avatar_url: null },
      initialized: true,
      profileLoading: false,
      profileResolved: true,
      profileError: false,
      signIn: vi.fn(),
      signUp: vi.fn(),
      signInWithGoogle: vi.fn(),
      loading: false,
    });
    renderAuthPage();
    await waitFor(() => expect(screen.getByText("complete-profile-page")).toBeInTheDocument());
  });

  it("keeps legacy recovery out of an unrestricted signup flow", () => {
    useAuthMock.mockReturnValue({ user: null, initialized: true, signInReady: true, loading: false });
    renderAuthPage();
    fireEvent.click(screen.getByText("Trouble signing in?"));
    expect(screen.queryByText("Use existing email account")).toBeNull();
  });

  it("opens existing-account login without enabling public email signup", async () => {
    requiresInvite.mockReturnValue(true);
    useAuthMock.mockReturnValue({ user: null, initialized: true, signInReady: true, loading: false });
    renderAuthPage();
    fireEvent.click(screen.getByText("Trouble signing in?"));
    fireEvent.click(screen.getByRole("button", { name: "Use existing email account" }));
    await screen.findByRole("button", { name: "Sign In" });
    expect(screen.queryByText("Sign up here")).toBeNull();
  });

  it("silently unlocks every sign-in option after Android Back", async () => {
    const provider = vi.fn().mockResolvedValue({ error: { name: "InternetIdentityBackNavigation" } });
    useAuthMock.mockReturnValue({ user: null, initialized: true, profileResolved: true, signInWithII: provider, signInReady: true, loading: false });
    renderAuthPage();
    fireEvent.click(screen.getByRole("button", { name: "Apple" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled());
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Google" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Microsoft" })).toBeEnabled());
    expect(provider).toHaveBeenNthCalledWith(2, "google");
  });

  it("invokes the existing provider from the click and allows retry after cancelled login", async () => {
    let resolveLogin: ((value: { error: { message: string } }) => void) | undefined;
    const provider = vi.fn(() => new Promise<{ error: { message: string } }>((resolve) => { resolveLogin = resolve; }));
    useAuthMock.mockReturnValue({ user: null, initialized: true, profileResolved: true, signInWithII: provider, signInReady: true, loading: false });
    sessionStorage.setItem("redirectAfterAuth", "/events?invite=club-token");
    renderAuthPage();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(provider).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Signing you in…" })).toBeDisabled();
    resolveLogin?.({ error: { message: "Channel was closed before a response was received" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled());
    expect(screen.getByRole("alert")).toHaveTextContent("Continue");
    expect(sessionStorage.getItem("redirectAfterAuth")).toBe("/events?invite=club-token");
  });

  it("moves a new Internet Identity user into profile setup and keeps the original invitation", async () => {
    const provider = vi.fn().mockResolvedValue({ error: new Error(ADULT_ACCOUNT_CONFIRMATION_REQUIRED) });
    useAuthMock.mockReturnValue({ user: null, initialized: true, profileResolved: true, signInWithII: provider, signInReady: true, loading: false });
    sessionStorage.setItem("redirectAfterAuth", "/join-club/synthetic");
    renderAuthPage();
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    await screen.findByText("/join-club/synthetic");
    expect(sessionStorage.getItem("redirectAfterAuth")).toBe("/join-club/synthetic");
  });

  it("returns to the invite even for a new user without a display name", async () => {
    sessionStorage.setItem("redirectAfterAuth", "/events?invite=club-token");
    useAuthMock.mockReturnValue({ user: authedUser, profile: { display_name: null }, initialized: true, profileResolved: true, profileLoading: false, profileError: false, loading: false });
    renderAuthPage();
    await waitFor(() => expect(screen.getByText("events-page")).toBeInTheDocument());
    expect(sessionStorage.getItem("redirectAfterAuth")).toBeNull();
  });
});
