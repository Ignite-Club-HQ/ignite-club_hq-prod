import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * Only a session that has really ended may send a member back to sign-in.
 * A momentary "can't act" (identity being re-minted, record moving under the
 * client) must read as "unknown" so open forms are not thrown away.
 */

const state = vi.hoisted(() => ({
  options: vi.fn(),
  redirect: vi.fn(),
  status: "signed-in" as string,
  getIdentityThrows: false,
  principal: "test-principal-aaaa",
  registerAccount: vi.fn(),
  readLegalRelease: vi.fn(),
  recordTerms: vi.fn(),
}));

vi.mock("@/lib/perfStages", () => ({ markStage: vi.fn(), restartSignInStages: vi.fn() }));
vi.mock("./privateProfileSession", () => ({
  observePrivateProfilePrincipal: vi.fn(),
  retirePrivateProfileSession: vi.fn(),
}));
vi.mock("./targetRegistry", () => ({
  getActiveIcpTarget: () => ({ alias: "test-target", host: "https://icp0.io", canisterIds: {} }),
}));
vi.mock("./legalTerms", () => ({
  readIcpProfileLegalRelease: state.readLegalRelease,
  recordIcpProfileTerms: state.recordTerms,
}));
vi.mock("./identityAccess", () => ({
  isLiveIdentityAccessConfigured: () => true,
  connectLiveIdentityAccessClientWithIdentity: async () => ({ client: { registerAccount: state.registerAccount } }),
}));
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => false } }));

const fakeIdentity = {
  getPrincipal: () => ({ isAnonymous: () => false, toText: () => state.principal }),
};

vi.mock("@icp-sdk/auth/client", () => ({
  AuthClient: class {
    constructor(options: unknown) { state.options(options); }
    getStatus() { return { state: state.status }; }
    isAuthenticated() { return state.status === "signed-in"; }
    async getIdentity() {
      if (state.getIdentityThrows) throw new Error("SessionNotHeldError");
      return fakeIdentity;
    }
    async signIn() { return state.redirect() ?? fakeIdentity; }
    async signOut() {}
    dispose() {}
  },
}));

const STORED = JSON.stringify({ provider: "internet-identity", principal: "test-principal-aaaa" });

async function fresh() {
  vi.resetModules();
  return import("./internetIdentityAuth");
}

describe("getInternetIdentitySessionHealth", () => {
  beforeEach(() => {
    state.status = "signed-in";
    state.getIdentityThrows = false;
    localStorage.clear();
    localStorage.setItem("ignite_icp_internet_identity_session", STORED);
  });

  it("is active for a valid session", async () => {
    const mod = await fresh();
    expect(await mod.getInternetIdentitySessionHealth()).toBe("active");
  });

  it("is ended when the delegation has expired", async () => {
    state.status = "expired";
    const mod = await fresh();
    expect(await mod.getInternetIdentitySessionHealth()).toBe("ended");
  });

  it("is ended when nothing is stored on this device", async () => {
    localStorage.clear();
    const mod = await fresh();
    expect(await mod.getInternetIdentitySessionHealth()).toBe("ended");
  });

  it("is unknown (not signed out) when the identity briefly cannot be read but the record is still signed in", async () => {
    state.getIdentityThrows = true;
    const mod = await fresh();
    expect(await mod.getInternetIdentitySessionHealth()).toBe("unknown");
  });

  it("is ended after an explicit sign-out", async () => {
    const mod = await fresh();
    await mod.warmInternetIdentityAuthClient();
    vi.doMock("./icpAgent", () => ({ clearLiveAgentCache: vi.fn() }));
    vi.doMock("./piiVetKeys", () => ({ clearPiiVetKeyCache: vi.fn() }));
    vi.doMock("./groupDispatch", () => ({ wipeGroupOwnerCache: vi.fn() }));
    await mod.signOutInternetIdentity();
    expect(await mod.getInternetIdentitySessionHealth()).toBe("ended");
  });
});

describe("revoked DEV delegation recovery policy", () => {
  const revoked = new Error("Identity revoked; surviving-account relink required");
  it.each([
    "https://proe7-kqaaa-aaaas-qg6gq-cai.icp.net",
    "https://proe7-kqaaa-aaaas-qg6gq-cai.icp0.io",
    "https://proe7-kqaaa-aaaas-qg6gq-cai.ic0.app",
    "https://ignite-club-launchpad.lovable.app",
  ])("recognizes the pinned DEV origin %s", async (origin) => {
    const auth = await fresh();
    expect(auth.shouldClearRevokedDevInternetIdentitySession(origin, revoked)).toBe(true);
  });

  it.each([
    "https://igniteclubhq.app",
    "https://igniteclubhq.com",
    "https://pjx2u-tiaaa-aaaac-qhj3a-cai.icp0.io",
    "https://example.com",
  ])("never runs the DEV recovery on %s", async (origin) => {
    const auth = await fresh();
    expect(auth.shouldClearRevokedDevInternetIdentitySession(origin, revoked)).toBe(false);
  });

  it("does not clear sessions for unrelated canister rejections", async () => {
    const auth = await fresh();
    const dev = "https://proe7-kqaaa-aaaas-qg6gq-cai.icp.net";
    for (const message of ["Account authority changed; retry", "Unlinked identity", "Account suspended", "Connection closed"]) {
      expect(auth.shouldClearRevokedDevInternetIdentitySession(dev, new Error(message))).toBe(false);
    }
  });
});

describe("adult account confirmation", () => {
  beforeEach(() => {
    localStorage.clear();
    state.status = "signed-in";
    state.getIdentityThrows = false;
    state.principal = "test-principal-adult";
    state.registerAccount.mockReset();
    state.readLegalRelease.mockReset().mockResolvedValue({ release: "2026-12-21", version: 20261221 });
    state.recordTerms.mockReset().mockResolvedValue(undefined);
  });

  it("waits for explicit confirmation after a new account is refused and resumes the same identity", async () => {
    const { ADULT_ACCOUNT_CONFIRMATION_REQUIRED } = await import("@/lib/internetIdentitySignInHelp");
    const auth = await fresh();
    state.registerAccount.mockRejectedValueOnce(new Error(ADULT_ACCOUNT_CONFIRMATION_REQUIRED));
    await expect(auth.resumeInternetIdentitySession()).rejects.toThrow(ADULT_ACCOUNT_CONFIRMATION_REQUIRED);
    expect(state.registerAccount).toHaveBeenCalledExactlyOnceWith(undefined);

    await expect(auth.signInWithInternetIdentity("/invite/synthetic", "2026-12-21")).resolves.toMatchObject({
      principal: "test-principal-adult",
    });
    expect(state.registerAccount).toHaveBeenLastCalledWith(true);
    await auth.resumeInternetIdentitySession();
    expect(state.registerAccount).toHaveBeenCalledTimes(2);
  });

  it("rejects a stale release before provisioning the account", async () => {
    const { ADULT_ACCOUNT_CONFIRMATION_REQUIRED } = await import("@/lib/internetIdentitySignInHelp");
    const auth = await fresh();
    state.registerAccount.mockRejectedValueOnce(new Error(ADULT_ACCOUNT_CONFIRMATION_REQUIRED));
    await expect(auth.resumeInternetIdentitySession()).rejects.toThrow(ADULT_ACCOUNT_CONFIRMATION_REQUIRED);
    await expect(auth.signInWithInternetIdentity(undefined, "2026-12-20")).rejects.toThrow("documents have changed");
    expect(state.registerAccount).toHaveBeenCalledTimes(1);
    expect(state.recordTerms).not.toHaveBeenCalled();
  });

  it("records the accepted release before completing sign-in and retries a failed receipt", async () => {
    const { ADULT_ACCOUNT_CONFIRMATION_REQUIRED } = await import("@/lib/internetIdentitySignInHelp");
    const auth = await fresh();
    state.registerAccount.mockRejectedValueOnce(new Error(ADULT_ACCOUNT_CONFIRMATION_REQUIRED));
    await expect(auth.resumeInternetIdentitySession()).rejects.toThrow(ADULT_ACCOUNT_CONFIRMATION_REQUIRED);
    state.recordTerms.mockRejectedValueOnce(new Error("Receipt unavailable"));
    await expect(auth.signInWithInternetIdentity(undefined, "2026-12-21")).rejects.toThrow("Receipt unavailable");
    await expect(auth.resumeInternetIdentitySession()).rejects.toThrow(ADULT_ACCOUNT_CONFIRMATION_REQUIRED);
    await expect(auth.signInWithInternetIdentity(undefined, "2026-12-21")).resolves.toMatchObject({
      principal: "test-principal-adult",
    });
    expect(state.registerAccount).toHaveBeenCalledTimes(2);
    expect(state.recordTerms).toHaveBeenCalledWith(expect.anything(), 20261221, expect.anything());
  });

  it("does not apply a confirmation to a different Internet Identity", async () => {
    const { ADULT_ACCOUNT_CONFIRMATION_REQUIRED } = await import("@/lib/internetIdentitySignInHelp");
    const auth = await fresh();
    state.registerAccount.mockRejectedValueOnce(new Error(ADULT_ACCOUNT_CONFIRMATION_REQUIRED));
    await expect(auth.resumeInternetIdentitySession()).rejects.toThrow(ADULT_ACCOUNT_CONFIRMATION_REQUIRED);
    state.principal = "different-principal";
    await expect(auth.signInWithInternetIdentity("/invite/synthetic", "2026-12-21")).rejects.toThrow("session changed");
    expect(state.registerAccount).toHaveBeenCalledTimes(1);
  });
});

describe("Internet Identity provider selection", () => {
  it.each(["apple","google","microsoft"] as const)("keeps the warmed origin and target for %s", async method => {
    localStorage.clear();
    state.status = "signed-out";
    state.getIdentityThrows = false;
    state.options.mockClear();
    state.registerAccount.mockReset();
    const auth = await fresh();
    await auth.warmInternetIdentityAuthClient();
    const first = state.options.mock.calls[0][0];
    const attempt = auth.signInWithInternetIdentity("/auth", undefined, method);
    expect(state.options.mock.lastCall?.[0]).toEqual({...first,openIdProvider:method});
    await expect(attempt).resolves.toMatchObject({provider:"internet-identity"});
    await auth.signInWithInternetIdentity("/auth");
    expect(state.options.mock.lastCall?.[0]).toEqual(first);
  });
});

it("releases an abandoned Android redirect on cached Back and allows a different method", async () => {
  const page = new EventTarget();
  const location = new URL("https://igniteclubhq.app/auth");
  vi.stubGlobal("window", Object.assign(page, { location }));
  vi.stubGlobal("navigator", { userAgent: "Android Chrome" });
  state.status = "signed-out";
  localStorage.clear();
  sessionStorage.setItem("redirectAfterAuth", "/join-club/synthetic");
  state.redirect.mockImplementation(() => new Promise(() => {}));
  try {
    const auth = await fresh();
    for (const method of ["apple", "google", undefined] as const) {
      await auth.warmInternetIdentityAuthClient();
      expect(auth.isInternetIdentitySignInReady()).toBe(true);
      const attempt = auth.signInWithInternetIdentity("/auth", undefined, method);
      const cancelled = expect(attempt).rejects.toMatchObject({ name: "InternetIdentityBackNavigation" });
      await vi.waitFor(() => expect(sessionStorage.getItem("ignite_ii_pending_provider")).toBe(method ?? ""));
      page.dispatchEvent(new Event("pageshow"));
      expect(sessionStorage.getItem("ignite_ii_redirect_pending")).toBeTruthy();
      page.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
      await cancelled;
      expect(sessionStorage.getItem("ignite_ii_redirect_pending")).toBeNull();
      expect(sessionStorage.getItem("ignite_ii_pending_provider")).toBeNull();
      expect(sessionStorage.getItem("redirectAfterAuth")).toBe("/join-club/synthetic");
    }
  } finally {
    state.redirect.mockReset();
    vi.unstubAllGlobals();
    sessionStorage.clear();
  }
});

it("uses a window only for explicit Android Google recovery with the same II configuration", async () => {
  vi.stubGlobal("window", Object.assign(new EventTarget(), { location: new URL("https://igniteclubhq.app/auth") }));
  vi.stubGlobal("navigator", { userAgent: "Android Chrome" });
  state.status = "signed-out";
  state.options.mockClear();
  state.redirect.mockReset();
  localStorage.clear();
  try {
    const auth = await fresh();
    await auth.warmInternetIdentityAuthClient();
    const first = state.options.mock.calls[0][0];
    expect(first.transport).toBe("redirect");
    await expect(auth.signInWithInternetIdentity("/auth", undefined, "apple", true)).rejects.toThrow("unavailable");
    const attempt = auth.signInWithInternetIdentity("/auth", undefined, "google", true);
    expect(state.options.mock.lastCall?.[0]).toEqual({ ...first, openIdProvider: "google", transport: "window" });
    await expect(attempt).resolves.toMatchObject({ provider: "internet-identity" });
    expect(sessionStorage.getItem("ignite_ii_redirect_pending")).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});
