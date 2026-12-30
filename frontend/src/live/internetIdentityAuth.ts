import { setSignInCheckpoint } from "@/lib/signInCheckpoint";
import {iiMethod, type IiMethod} from "./iiMethod";
import { ADULT_ACCOUNT_CONFIRMATION_REQUIRED } from "@/lib/internetIdentitySignInHelp";
import { markStage } from "@/lib/perfStages";
import type { Identity } from "@icp-sdk/core/agent";
import { getActiveIcpTarget, type IcpTargetConfig } from "./targetRegistry";
import { observePrivateProfilePrincipal, retirePrivateProfileSession } from './privateProfileSession';
import type { IcpSessionHealth } from "./icpSessionErrors";
import { opencloudDerivationOrigin, opencloudEnvironment } from './opencloudEnvironment';
// NOTE: icpAgent/piiVetKeys are imported lazily at the call sites below so
// this module — which sits on the boot path via featureRouter/useAuth — does
// not drag the ICP agent/candid/vetKeys SDKs into the entry chunk.


/**
 * Live (mainnet / Cloud Engine) counterpart of `frontend/src/lab/internetIdentityAuth.ts`.
 *
 * This module is never imported directly by application code — it is wired in
 * via the `@/lab/internetIdentityAuth` alias declared in `vite.live.config.ts`,
 * exactly mirroring how `frontend/src/integrations/supabase/liveClient.ts`
 * replaces the fail-closed Supabase stub for the live build only. `IcpAuthProvider`
 * in `src/hooks/useAuth.tsx` is unmodified: it dynamically imports
 * `@/lab/internetIdentityAuth`, and the live build's bundler resolves that
 * specifier to this file instead.
 *
 * Mainnet Internet Identity canister IDs are well-known and identical across
 * networks (see the `internet-identity` skill, skills.internetcomputer.org):
 *   - Backend  (trusted signer, mints delegations): rdmx6-jaaaa-aaaaa-aaadq-cai
 *   - Frontend (serves the sign-in web app):       uqzsh-gqaaa-aaaaq-qaada-cai, at https://id.ai
 * `identityProvider.canisterId` must name the BACKEND (the canister whose
 * delegation chain the SDK validates), not the frontend that serves id.ai —
 * naming the frontend makes every sign-in fail with "A session chain must be
 * restricted to uqzsh-…, but this one also names rdmx6-…". On mainnet we omit
 * `identityProvider` entirely and let the SDK use its built-in defaults
 * (https://id.ai/authorize + rdmx6-jaaaa-aaaaa-aaadq-cai).
 * No local root key or origin-restricted fetch is used here: mainnet's root key
 * is baked into the SDK, and `shouldFetchRootKey`/`fetchRootKey()` must never be
 * called against a real network.
 */

export interface InternetIdentityAuthClient {
  isAuthenticated(): boolean;
  getIdentity(): Promise<Identity>;
  signIn(options?: { returnTo?: string; iiMethod?: IiMethod }): Promise<Identity>;
  signOut(options?: { returnTo?: string }): Promise<void>;
  dispose?(): void;
}

export interface InternetIdentitySession {
  principal: string;
  provider: "internet-identity";
}

const MAINNET_INTERNET_IDENTITY_AUTHORIZE_URL = "https://id.ai/authorize";

type AccountProvisioner = (identity: Identity, principal: string, target: IcpTargetConfig) => Promise<void>;

let accountProvisionerOverride: AccountProvisioner | undefined;

export function setInternetIdentityAccountProvisionerForTests(provisioner: AccountProvisioner | undefined): void {
  accountProvisionerOverride = provisioner;
}

function resolveInternetIdentityProvider(target: IcpTargetConfig): { authorizeUrl: string; canisterId: string } | undefined {
  // Approved targets may override the authorize URL for a Cloud Engine deployment
  // that fronts its own Internet Identity instance. Public mainnet returns
  // undefined so the SDK uses its built-in defaults (https://id.ai/authorize +
  // the II backend canister that mints delegations).
  if (target.networkKind === "cloud_engine" && target.canisterIds.internet_identity_frontend) {
    const authorizeUrl = target.supportedDomains?.[0]
      ? `https://${target.supportedDomains[0]}/authorize`
      : MAINNET_INTERNET_IDENTITY_AUTHORIZE_URL;
    return { authorizeUrl, canisterId: target.canisterIds.internet_identity_frontend };
  }
  return undefined;
}

/**
 * Internet Identity gives a DIFFERENT principal per site address, so the
 * preview and the published site would otherwise create two separate
 * accounts for the same person. Every alternative address signs in "as" the
 * published site; the published site lists them in
 * /.well-known/ii-alternative-origins.
 */
const CANONICAL_II_ORIGIN = "https://ignite-canister-connect.lovable.app";
const II_ALTERNATIVE_ORIGINS = new Set([
  "https://id-preview--9e0ff3f7-539e-4a59-aa6d-a6d3fe4c7c5e.lovable.app",
  "https://project--9e0ff3f7-539e-4a59-aa6d-a6d3fe4c7c5e.lovable.app",
  "https://project--9e0ff3f7-539e-4a59-aa6d-a6d3fe4c7c5e-dev.lovable.app",
]);

// This project's Lovable addresses (DEV) sign in AS the DEV ICP frontend
// canister so members keep the same account/profile on both (user decision
// 2026-11-03, replacing the 2026-10-07 separation). The canister lists them
// in its /.well-known/ii-alternative-origins (scripts/prepare-canister-dist.mjs).
export const DEV_FRONTEND_II_ORIGIN = "https://proe7-kqaaa-aaaas-qg6gq-cai.icp0.io";
export const DEV_LOVABLE_ORIGINS = [
  "https://ignite-club-launchpad.lovable.app",
  "https://id-preview--07e3017a-fabc-4c96-a9eb-f9d29146ffa6.lovable.app",
  "https://project--07e3017a-fabc-4c96-a9eb-f9d29146ffa6.lovable.app",
  "https://project--07e3017a-fabc-4c96-a9eb-f9d29146ffa6-dev.lovable.app",
  // DEV Cloud Engine website: same DEV account/profile (Paul 2026-11-17).
  "https://7pfcq-raaaa-aaac5-aabia-cai.icp0.io",
  "https://7pfcq-raaaa-aaac5-aabia-cai.icp.net",
  "https://7pfcq-raaaa-aaac5-aabia-cai.raw.icp0.io",
  "https://7pfcq-raaaa-aaac5-aabia-cai.raw.icp.net",
  "https://7pfcq-raaaa-aaac5-aabia-cai.ic0.app",
  "https://7pfcq-raaaa-aaac5-aabia-cai.raw.ic0.app",
];
const DEV_LOVABLE_ORIGIN_SET = new Set(DEV_LOVABLE_ORIGINS);

// ALL of the canister's own addresses (<id>.icp.net, <id>.raw.icp0.io,
// <id>.ic0.app, ...) sign in as https://<id>.icp0.io so one person gets one
// identity whichever address they open.
const CANISTER_ALIAS_HOST = /^([a-z0-9]{5}(?:-[a-z0-9]{5}){3}-cai)\.(?:raw\.icp0\.io|icp\.net|raw\.icp\.net|ic0\.app|raw\.ic0\.app)$/;

export function resolveDerivationOriginFor(origin: string): string | undefined {
  const engineOrigin = opencloudDerivationOrigin();
  if (engineOrigin) return engineOrigin;
  if (DEV_LOVABLE_ORIGIN_SET.has(origin)) return DEV_FRONTEND_II_ORIGIN;
  if (II_ALTERNATIVE_ORIGINS.has(origin)) return CANONICAL_II_ORIGIN;
  let host: string;
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:") return undefined;
    host = url.hostname;
  } catch {
    return undefined;
  }
  const match = CANISTER_ALIAS_HOST.exec(host);
  return match ? `https://${match[1]}.icp0.io` : undefined;
}

function resolveDerivationOrigin(): string | undefined {
  if (typeof window === "undefined") return undefined;
  return resolveDerivationOriginFor(window.location.origin);
}

/**
 * Phones sign in by sending the whole page to Internet Identity and back
 * (redirect), not through a second tab. Why: on Android/iOS the second tab
 * pushes the app's tab into the background, the phone pauses it, and Internet
 * Identity then shows "Connection closed" — on almost every sign-in on a busy
 * phone. Only on the frontend canister's own addresses, because the return
 * address must be listed in that site's /.well-known/ii-auth-callbacks
 * (written by scripts/prepare-canister-dist.mjs).
 */
export const II_REDIRECT_CALLBACK_PATH = "/auth";
const II_REDIRECT_PENDING_KEY = "ignite_ii_redirect_pending";
const II_REDIRECT_MAX_AGE_MS = 10 * 60 * 1000;
const CANISTER_HOST = /^[a-z0-9]{5}(?:-[a-z0-9]{5}){3}-cai\.(?:icp0\.io|raw\.icp0\.io|icp\.net|raw\.icp\.net|ic0\.app|raw\.ic0\.app)$/;

// Current Android App Links claim only shared app paths (codemagic.yaml),
// explicitly excluding /auth and /native-sign-in. Android Chrome can therefore
// return to /auth in the same tab, avoiding the suspended opener channel.
// Keep the iOS custom-domain policy unchanged until its installed Universal
// Link exclusions have been phone-verified. Native Capacitor uses its own bridge.
const ANDROID_REDIRECT_ORIGIN = "https://igniteclubhq.app";

export function shouldUseRedirectSignIn(origin: string, userAgent: string, maxTouchPoints = 0): boolean {
  let host: string;
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:") return false;
    host = url.hostname;
  } catch {
    return false;
  }
  if (!CANISTER_HOST.test(host)) {
    return origin === ANDROID_REDIRECT_ORIGIN && /Android/i.test(userAgent);
  }
  // iPadOS reports a desktop Mac user agent; touch points give it away.
  const iPadOs = /Macintosh/.test(userAgent) && maxTouchPoints > 1;
  return iPadOs || /Android|iPhone|iPad|iPod|Mobile/i.test(userAgent);
}

function prefersRedirectSignIn(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;
  return shouldUseRedirectSignIn(window.location.origin, navigator.userAgent, navigator.maxTouchPoints ?? 0);
}

// Reuse the warmed SDK synchronously to preserve the popup gesture.
const webClients = new WeakMap<InternetIdentityAuthClient, {
  method?: IiMethod;
  create: (method?: IiMethod, googleWindow?: boolean) => InternetIdentityAuthClient;
}>();
async function createDefaultAuthClient(target: IcpTargetConfig, method?: IiMethod): Promise<InternetIdentityAuthClient> {
  // Phone app: built-in copy runs from a private origin, so sign in through
  // the canister-hosted bridge in the system browser (same account as web).
  const { Capacitor } = await import("@capacitor/core");
  if (Capacitor.isNativePlatform()) {
    const { createNativeAuthClient } = await import("./nativeInternetIdentity");
    return createNativeAuthClient();
  }
  const provider = resolveInternetIdentityProvider(target);
  const derivationOrigin = resolveDerivationOrigin();
  const { AuthClient } = await import("@icp-sdk/auth/client");
  function create(selected?: IiMethod, googleWindow = false): InternetIdentityAuthClient {
    const client = new AuthClient({
      ...(selected ? { openIdProvider: selected } : {}),
      ...(provider ? { identityProvider: provider } : {}),
      ...(derivationOrigin ? { derivationOrigin } : {}),
      agentOptions: { host: target.host },
      transport: !googleWindow && prefersRedirectSignIn() ? "redirect" : "window",
    }) as unknown as InternetIdentityAuthClient;
    webClients.set(client,{method:selected,create});
    return client;
  }
  return create(method);
}

const methodKey = "ignite_ii_pending_provider";
function readRedirectPending(): boolean {
  try {
    const raw = sessionStorage.getItem(II_REDIRECT_PENDING_KEY);
    if (!raw) return false;
    return Date.now() - Number(raw) < II_REDIRECT_MAX_AGE_MS;
  } catch {
    return false;
  }
}

function clearRedirectPending(): void {
  try { sessionStorage.removeItem(II_REDIRECT_PENDING_KEY); sessionStorage.removeItem(methodKey); } catch { /* ignore */ }
}

/**
 * True on the page load where Internet Identity has just sent the member
 * back after a phone (redirect) sign-in.
 */
export function isInternetIdentityRedirectReturn(): boolean {
  if (typeof window === "undefined") return false;
  if (window.location.pathname !== II_REDIRECT_CALLBACK_PATH) return false;
  const params = new URLSearchParams(window.location.hash.slice(1));
  return params.has("message") && params.has("state") && readRedirectPending();
}

/**
 * Finishes a phone (redirect) sign-in on the return load, before the app
 * renders (the sign-in reply is in the address and must be read before the
 * router touches it). On success the sign-in library stores the session and
 * reloads the page the member started from, where the normal resume picks
 * it up. Never starts a new sign-in.
 */
export async function completeInternetIdentityRedirect(): Promise<void> {
  if (!isInternetIdentityRedirectReturn()) return;
  setSignInCheckpoint("callback");
  let method: IiMethod | undefined;
  try { method = iiMethod(sessionStorage.getItem(methodKey)); } catch { /* storage blocked */ }
  // Cleared first so a failure can never loop the member back to II.
  clearRedirectPending();
  try {
    const target = getActiveIcpTarget();
    activeClient?.dispose?.();
    activeClient = await createDefaultAuthClient(target, method);
    activeTarget = target;
    // Same call shape as the first leg, so the library replays its journal
    // (the real return address was saved on that leg).
    await activeClient.signIn({ returnTo: II_REDIRECT_CALLBACK_PATH });
  } catch (error) {
    console.warn("[InternetIdentity] Could not finish the phone sign-in:", error);
    try { sessionStorage.setItem("ignite_ii_redirect_failed", "1"); } catch { /* ignore */ }
  }
}

async function startRedirectSignIn(target: IcpTargetConfig, returnTo?: string, method?: IiMethod): Promise<never> {
  // The return address must exactly match the allow-list entry, and the
  // library takes it from the page address when the client is built.
  if (window.location.pathname !== II_REDIRECT_CALLBACK_PATH) {
    window.history.replaceState(window.history.state, "", `${II_REDIRECT_CALLBACK_PATH}${window.location.search}`);
  }
  activeClient?.dispose?.();
  activeClient = await createDefaultAuthClient(target, method);
  activeTarget = target;
  try { sessionStorage.setItem(methodKey, method ?? ""); sessionStorage.setItem(II_REDIRECT_PENDING_KEY, String(Date.now())); } catch { /* ignore */ }
  const client = activeClient;
  // The outbound SDK call can remain pending forever. Back can restore this
  // exact JS heap, so listen before calling it, not after awaiting it.
  return new Promise<never>((_, reject) => {
    let finished = false;
    function finish(error: unknown) {
      if (finished) return;
      finished = true;
      window.removeEventListener("pageshow", onRestore);
      if (activeClient === client) {
        clearRedirectPending();
        activeClient = undefined;
        // A resolved warm-up for the disposed client cannot prepare a retry.
        warmupPromise = undefined;
        client.dispose?.();
      }
      reject(error);
    }
    function onRestore(event: PageTransitionEvent) {
      if (!event.persisted || isInternetIdentityRedirectReturn()) return;
      setSignInCheckpoint("back");
      const cancelled = new Error("Sign-in cancelled.");
      cancelled.name = "InternetIdentityBackNavigation";
      finish(cancelled);
    }
    window.addEventListener("pageshow", onRestore);
    try {
      // Successful sign-in completes in a new document at the callback.
      void client.signIn({ returnTo: returnTo || II_REDIRECT_CALLBACK_PATH }).catch(finish);
    } catch (error) {
      finish(error);
    }
  });
}

// registerAccount is idempotent canister-side, but it is a paid update call
// (~1–2s on the sign-in critical path). Once it has succeeded for a principal
// on a target, skip it on later sign-ins/resumes so returning members get in
// as fast as a Supabase session resume.
const PROVISIONED_KEY_PREFIX = "ignite_ii_provisioned_v1:";

function provisionedKey(principal: string, target: IcpTargetConfig): string {
  return target.alias === "opencloud-dev"
    ? `${PROVISIONED_KEY_PREFIX}${target.alias}:${target.host}:${target.canisterIds.identity_access}:${principal}`
    : `${PROVISIONED_KEY_PREFIX}${target.alias}:${principal}`;
}

function isAccountProvisioned(principal: string, target: IcpTargetConfig): boolean {
  try {
    return localStorage.getItem(provisionedKey(principal, target)) === "1";
  } catch {
    return false;
  }
}

function markAccountProvisioned(principal: string, target: IcpTargetConfig): void {
  try {
    localStorage.setItem(provisionedKey(principal, target), "1");
  } catch { /* storage full/blocked: next sign-in just re-registers */ }
}

let pendingAdultConfirmation: string | null = null;
let completingProfileAgreement = false;

async function provisionInternetIdentityAccount(identity: Identity, principal: string, target: IcpTargetConfig, adultConfirmed?: true): Promise<void> {
  if (accountProvisionerOverride) {
    await accountProvisionerOverride(identity, principal, target);
    return;
  }
  const key = JSON.stringify([target.alias, target.host, target.canisterIds.identity_access, principal]);
  if (!adultConfirmed && (completingProfileAgreement || pendingAdultConfirmation === key)) {
    throw new Error(ADULT_ACCOUNT_CONFIRMATION_REQUIRED);
  }
  if (adultConfirmed && pendingAdultConfirmation !== key) {
    throw new Error("Your Internet Identity session changed. Sign in again before confirming your age.");
  }
  if (isAccountProvisioned(principal, target)) return;

  const { connectLiveIdentityAccessClientWithIdentity, isLiveIdentityAccessConfigured } = await import("./identityAccess");
  if (!isLiveIdentityAccessConfigured(target)) {
    // The user has not deployed/registered an identity_access canister ID for
    // this target yet. Sign-in still succeeds (the principal is real); account
    // provisioning is skipped until that canister exists.
    console.warn(
      `Identity access canister is not configured for ICP target ${target.alias}; skipping account provisioning.`,
    );
    return;
  }
  const { client } = await connectLiveIdentityAccessClientWithIdentity(target, identity);
  try {
    await client.registerAccount(adultConfirmed);
  } catch (error) {
    if (error instanceof Error && error.message === ADULT_ACCOUNT_CONFIRMATION_REQUIRED) {
      pendingAdultConfirmation = key;
    }
    throw error;
  }
  if (!completingProfileAgreement && pendingAdultConfirmation === key) pendingAdultConfirmation = null;
  markAccountProvisioned(principal, target);
}

let activeClient: InternetIdentityAuthClient | undefined;
let activeTarget: IcpTargetConfig | undefined;

async function getAuthClient(): Promise<{ client: InternetIdentityAuthClient; target: IcpTargetConfig }> {
  const target = getActiveIcpTarget();
  if (!activeClient || activeTarget?.alias !== target.alias) {
    activeClient?.dispose?.();
    activeClient = await createDefaultAuthClient(target);
    activeTarget = target;
  }
  return { client: activeClient, target };
}

let warmupPromise: Promise<void> | undefined;

/**
 * Pre-constructs the Internet Identity auth client ahead of time (resolving
 * the active ICP target, loading the `@icp-sdk/auth` chunk, constructing the
 * `AuthClient`) so the eventual `signInWithInternetIdentity()` call made from
 * a click handler doesn't need to `await` anything before reaching
 * `client.signIn()`. The underlying signer transport only allows opening its
 * popup window synchronously within the same click event's dispatch; any
 * `await` beforehand — even one that resolves immediately — yields back to
 * the browser, which finishes the click event (and its "was this a click?"
 * bookkeeping) before our code resumes. Call this once, e.g. on mount, well
 * before the user can click the sign-in button.
 */
export function warmInternetIdentityAuthClient(): Promise<void> {
  if (getWarmedAuthClient()) return Promise.resolve();
  // A failed warm-up (flaky phone connection loading the sign-in code) must
  // not be cached — otherwise the first tap pays the load and loses the
  // click, which members experienced as "I have to tap sign-in twice".
  warmupPromise ??= getAuthClient().then(
    () => undefined,
    () => {
      warmupPromise = undefined;
    },
  );
  return warmupPromise;
}

/**
 * True once the auth client is constructed for the current target, i.e. a
 * tap on the sign-in button can reach `client.signIn()` with no awaits in
 * front of it. The sign-in button stays disabled until this is true.
 */
export function isInternetIdentitySignInReady(): boolean {
  try {
    return Boolean(getWarmedAuthClient());
  } catch {
    return false;
  }
}

/** Synchronous fast-path used by `signInWithInternetIdentity` when already warmed. */
function getWarmedAuthClient(): { client: InternetIdentityAuthClient; target: IcpTargetConfig } | undefined {
  const target = getActiveIcpTarget();
  return activeClient && activeTarget?.alias === target.alias ? { client: activeClient, target } : undefined;
}

/**
 * Calls `client.signIn()` and recovers when the window channel to id.ai dies
 * on the way back. On Android Chrome the II ceremony runs in a separate tab;
 * while it's open our tab is hidden and the signer's postMessage channel is
 * throttled or dropped, so the `signIn()` promise rejects with "Channel was
 * closed…" (or never settles) even though Internet Identity already stored a
 * valid session. Members experienced this as "I had to tap sign in twice":
 * the second tap took the `isAuthenticated()` fast path. When our tab becomes
 * visible again, poll briefly for that stored session and use it — and if the
 * promise still rejects afterwards, check one last time before giving up.
 */
async function signInWithStoredSessionRecovery(
  client: InternetIdentityAuthClient,
  returnTo?: string,
  nativeMethod?: IiMethod,
): Promise<Identity> {
  const signInPromise = client.signIn(nativeMethod ? {returnTo, iiMethod:nativeMethod} : returnTo ? { returnTo } : undefined);

  const recoveredFromStoredSession = (async (): Promise<Identity | null> => {
    if (typeof document === "undefined") return null;
    await new Promise<void>((resolve) => {
      if (document.visibilityState === "visible") {
        resolve();
        return;
      }
      const onVisible = () => {
        if (document.visibilityState === "visible") {
          document.removeEventListener("visibilitychange", onVisible);
          resolve();
        }
      };
      document.addEventListener("visibilitychange", onVisible);
    });
    // Our tab is back in front. II stores its session near the end of the
    // ceremony, so give it a few seconds to appear.
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      if (client.isAuthenticated()) return client.getIdentity();
      await new Promise((r) => setTimeout(r, 300));
    }
    return null;
  })();

  const settled = await Promise.race([
    signInPromise.then(
      (identity) => ({ kind: "signed-in" as const, identity }),
      (error) => ({ kind: "failed" as const, error }),
    ),
    recoveredFromStoredSession.then((identity) =>
      identity ? ({ kind: "recovered" as const, identity }) : ({ kind: "no-stored-session" as const }),
    ),
  ]);

  if (settled.kind === "signed-in") return settled.identity;
  if (settled.kind === "recovered") {
    console.warn("[InternetIdentity] Sign-in channel did not answer; using the stored Internet Identity session.");
    // The original promise may reject later (channel closed) — swallow it so
    // it never surfaces as an unhandled rejection.
    void signInPromise.catch(() => undefined);
    return settled.identity;
  }
  if (settled.kind === "failed") {
    if (client.isAuthenticated()) {
      console.warn("[InternetIdentity] Sign-in failed after II stored a session; recovering.", settled.error);
      return client.getIdentity();
    }
    throw settled.error;
  }
  // No stored session appeared within the window — keep waiting for the
  // real answer (desktop popup still open, or a slow connection).
  try {
    return await signInPromise;
  } catch (error) {
    if (client.isAuthenticated()) {
      console.warn("[InternetIdentity] Sign-in failed after II stored a session; recovering.", error);
      return client.getIdentity();
    }
    throw error;
  }
}

/**
 * Set when the member explicitly signs out. While set, the silent resume
 * path must NOT adopt the stored delegation again — otherwise sign-out
 * immediately re-signs the member in (the delegation outlives the click)
 * and the auth screen hangs on "Finishing sign in…". Cleared only by an
 * explicit tap on "Continue with Internet Identity".
 */
let signOutRequested = false;

/**
 * DEV-only recovery for a delegation that Ignite's account registry has
 * revoked. Never reauthorizes a denied principal or changes server state.
 * A second press must reach the Internet Identity chooser rather than
 * reusing the same rejected browser delegation indefinitely.
 */
export function shouldClearRevokedDevInternetIdentitySession(origin: string, error: unknown): boolean {
  const reason = error instanceof Error ? error.message : String(error);
  if (!reason.includes("Identity revoked; surviving-account relink required")) return false;
  return origin === DEV_FRONTEND_II_ORIGIN ||
    DEV_LOVABLE_ORIGIN_SET.has(origin) ||
    resolveDerivationOriginFor(origin) === DEV_FRONTEND_II_ORIGIN;
}

async function provisionWithRevokedDevRecovery(
  identity: Identity, principal: string, target: IcpTargetConfig, adultConfirmed?: true,
): Promise<void> {
  try {
    await provisionInternetIdentityAccount(identity, principal, target, adultConfirmed);
  } catch (error) {
    if (typeof window === "undefined" ||
        !shouldClearRevokedDevInternetIdentitySession(window.location.origin, error)) throw error;

    // Fail closed: do not call account link/rekey/revoke APIs. Drop only this
    // browser's rejected signer session, then re-warm before the next tap.
    const rejectedClient = activeClient;
    let delegationCleared = false;
    try {
      await signOutInternetIdentity();
      delegationCleared = true;
    } catch (signOutError) {
      console.warn("[InternetIdentity] DEV sign-out cleanup failed; retrying delegation disposal directly.", signOutError);
      // Local agent/PII cleanup may fail when a network chunk is unavailable.
      // Still remove the rejected AuthClient delegation; never re-use it.
      try {
        await rejectedClient?.signOut();
        rejectedClient?.dispose?.();
        delegationCleared = true;
      } catch (fallbackError) {
        console.warn("[InternetIdentity] Could not clear rejected DEV delegation.", fallbackError);
      }
    }
    try {
      const raw = localStorage.getItem("ignite_icp_internet_identity_session");
      if (raw && (JSON.parse(raw) as InternetIdentitySession).principal === principal) {
        localStorage.removeItem("ignite_icp_internet_identity_session");
      }
    } catch {
      localStorage.removeItem("ignite_icp_internet_identity_session");
    }
    try {
      await warmInternetIdentityAuthClient();
    } catch (warmError) {
      console.warn("[InternetIdentity] Could not pre-warm the next sign-in after clearing the rejected delegation.", warmError);
    }
    throw new Error(
      `Ignite DEV rejected Internet Identity principal ${principal} because that identity is revoked. ` +
      (delegationCleared
        ? "The saved sign-in was cleared on this device. Tap Continue securely again and select a DIFFERENT "
        : "The browser could not clear that sign-in. Open Ignite in a fresh private browser window and select a DIFFERENT ") +
      "Internet Identity account (not just another passkey for the same account). " +
      "Existing account data and permissions were not changed.",
    );
  }
}

export async function signInWithInternetIdentity(returnTo?: string, acceptedRelease?: string, method?: IiMethod, googleWindow = false): Promise<InternetIdentitySession> {
  setSignInCheckpoint("start");
  // An explicit tap always re-arms the silent resume path.
  signOutRequested = false;
  const warmed = getWarmedAuthClient() ?? (await getAuthClient());
  const {target} = warmed;
  let client = warmed.client;
  if (method !== iiMethod(method)) throw Error("Invalid Internet Identity provider");
  if (method && client.isAuthenticated()) throw Error("Sign out before changing sign-in methods.");
  if (acceptedRelease !== undefined && !client.isAuthenticated()) {
    throw new Error("Your Internet Identity session ended. Sign in again before confirming your age.");
  }
  const web = webClients.get(client);
  // Only an explicit Android web retry may bypass the same-tab redirect.
  if (googleWindow && (!web || method !== "google" || !/Android/i.test(navigator.userAgent))) {
    throw new Error("Google window recovery is unavailable on this device.");
  }
  if (!client.isAuthenticated() && !googleWindow && prefersRedirectSignIn()) {
    await startRedirectSignIn(target, returnTo, method);
  }
  if (!client.isAuthenticated() && web && (googleWindow || web.method !== method)) {
    const next = web.create(method, googleWindow);
    client.dispose?.();
    activeClient = client = next;
  }
  const identity = client.isAuthenticated()
    ? await client.getIdentity()
    : await signInWithStoredSessionRecovery(client, returnTo, web ? undefined : method);
  const principal = identity.getPrincipal();
  if (principal.isAnonymous() || principal.toText() === "2vxsx-fae") {
    throw new Error("Internet Identity returned an anonymous principal.");
  }
  const principalText = principal.toText();
  setSignInCheckpoint("account");
  markStage("identity_complete");
  if (acceptedRelease !== undefined) {
    if (completingProfileAgreement) throw new Error("Profile setup is already in progress.");
    completingProfileAgreement = true;
    try {
      const { readIcpProfileLegalRelease, recordIcpProfileTerms } = await import("./legalTerms");
      const current = await readIcpProfileLegalRelease(target);
      if (current.release !== acceptedRelease) {
        throw new Error("The legal documents have changed. Review the current version to continue.");
      }
      const requireSameIdentity = async () => {
        const currentIdentity = await client.getIdentity();
        if (signOutRequested || activeClient !== client || !client.isAuthenticated() ||
            currentIdentity.getPrincipal().toText() !== principalText) {
          throw new Error("Your Internet Identity session changed. Please sign in again.");
        }
      };
      await requireSameIdentity();
      await provisionWithRevokedDevRecovery(identity, principalText, target, true);
      await requireSameIdentity();
      await recordIcpProfileTerms(identity, current.version, target);
      await requireSameIdentity();
      pendingAdultConfirmation = null;
    } finally {
      completingProfileAgreement = false;
    }
  } else {
    await provisionWithRevokedDevRecovery(identity, principalText, target);
  }
  setSignInCheckpoint(null);
  markStage("account_ready");
  observePrivateProfilePrincipal(principalText);
  return { principal: principalText, provider: "internet-identity" };
}

/**
 * Adopts an Internet Identity session the auth client already holds, without
 * ever opening a window. Returns null when there is none.
 *
 * Why: on phones the II ceremony runs in a separate tab, and the app's tab
 * can be reloaded (Chrome discards background tabs) or lose the reply on the
 * way back — yet the auth client has already stored the delegation. The app
 * only marked itself signed in after `signIn()` resolved, so members landed
 * back on the sign-in screen and had to tap again (which then took the
 * `isAuthenticated()` fast path). Call this on load and when the tab returns.
 */
export async function resumeInternetIdentitySession(): Promise<InternetIdentitySession | null> {
  // The member tapped sign out and hasn't explicitly signed back in —
  // never undo that by adopting the still-stored delegation.
  if (signOutRequested || completingProfileAgreement) return null;
  const { client, target } = getWarmedAuthClient() ?? (await getAuthClient());
  // getIdentity() waits for the client's async restore from storage.
  const identity = await client.getIdentity();
  if (!client.isAuthenticated()) return null;
  const principal = identity.getPrincipal();
  if (principal.isAnonymous() || principal.toText() === "2vxsx-fae") return null;
  const principalText = principal.toText();
  setSignInCheckpoint("account");
  markStage("identity_complete");
  await provisionWithRevokedDevRecovery(identity, principalText, target);
  setSignInCheckpoint(null);
  markStage("account_ready");
  observePrivateProfilePrincipal(principalText);
  return { principal: principalText, provider: "internet-identity" };
}

/**
 * The identity of the currently signed-in Internet Identity session, or null
 * when signed out (or when the auth client has not been constructed yet).
 * Feature repositories routed to ICP use this to authenticate canister calls.
 */
export async function getCurrentInternetIdentity(): Promise<Identity | null> {
  if (signOutRequested) return null;
  if (!activeClient) {
    // Cold start: home/chat screens can ask for the identity before the
    // warm-up effect has finished building the auth client. When this device
    // holds a stored sign-in, wait for that shared warm-up once (bounded)
    // instead of answering "signed out" and forcing callers into
    // fail-and-retry loops — those retries stacked up to ~13s of dead time
    // on cold chat opens. With no stored sign-in there is nothing to wait
    // for, so answer null immediately.
    let hasStoredSession = false;
    try {
      hasStoredSession = !!localStorage.getItem("ignite_icp_internet_identity_session");
    } catch { /* storage blocked */ }
    if (hasStoredSession) {
      try {
        await Promise.race([
          warmInternetIdentityAuthClient(),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("Internet Identity warm-up timed out")), 20000),
          ),
        ]);
      } catch { /* no client yet — fall through */ }
    }
    if (!activeClient) return null;
  }
  try {
    // getIdentity() waits for the client's async restore from storage;
    // checking isAuthenticated() first can answer "no" during that window and
    // make a perfectly valid session look expired.
    const client = activeClient;
    const identity = await client.getIdentity();
    if (signOutRequested || activeClient !== client || !client.isAuthenticated()) return null;
    const principal = identity.getPrincipal();
    if (principal.isAnonymous() || principal.toText() === "2vxsx-fae") return null;
    observePrivateProfilePrincipal(principal.toText());
    return identity;
  } catch {
    return null;
  }
}

/**
 * Like getCurrentInternetIdentity, but only answers null after the session is
 * still missing across several checks. The auth client briefly reports
 * "not signed in" while it re-mints its short-lived session or re-reads
 * storage after another tab wrote it; treating that blip as sign-out dropped
 * active members back through sign-in.
 */
export async function getCurrentInternetIdentityConfirmed(attempts = 4, delayMs = 1500): Promise<Identity | null> {
  for (let i = 0; i < attempts; i++) {
    const identity = await getCurrentInternetIdentity();
    if (identity) return identity;
    if (signOutRequested) return null;
    if (i < attempts - 1) await new Promise((r) => setTimeout(r, delayMs));
  }
  return null;
}

/**
 * Distinguishes a session that has really ended (expired, revoked, signed
 * out, or held only by another origin) from one this device just cannot act
 * on for a moment (client still waking, delegation being re-minted, identity
 * swapped mid-call). Only "ended" justifies dropping the member back to the
 * sign-in screen; "unknown" must be retried, never treated as sign-out.
 */
export async function getInternetIdentitySessionHealth(): Promise<IcpSessionHealth> {
  if (signOutRequested) return "ended";
  let hasStoredSession = false;
  try {
    hasStoredSession = !!localStorage.getItem("ignite_icp_internet_identity_session");
  } catch { /* storage blocked */ }
  if (!activeClient) {
    if (!hasStoredSession) return "ended";
    try {
      await Promise.race([
        warmInternetIdentityAuthClient(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("warm-up timed out")), 20000)),
      ]);
    } catch { /* fall through */ }
    if (!activeClient) return "unknown";
  }
  const client = activeClient as InternetIdentityAuthClient & { getStatus?: () => { state: string } };
  const statusOf = () => {
    try { return client.getStatus?.().state; } catch { return undefined; }
  };
  try {
    await client.getIdentity();
  } catch {
    // SessionNotHeldError etc. Decide from the record, not the throw.
    const state = statusOf();
    if (state === "expired" || state === "signed-out" || state === "signed-in-elsewhere") return "ended";
    return "unknown";
  }
  const state = statusOf();
  if (state !== undefined) {
    if (state === "signed-in") return "active";
    if (state === "expired" || state === "signed-out" || state === "signed-in-elsewhere") return "ended";
    return "unknown";
  }
  // Clients without getStatus (native bridge): isAuthenticated is authoritative
  // once getIdentity has finished restoring.
  return client.isAuthenticated() ? "active" : "ended";
}

export async function signOutInternetIdentity(): Promise<void> {
  pendingAdultConfirmation = null;
  setSignInCheckpoint(null);
  // Block the silent resume path FIRST, before any await: the auth hook
  // clears its session state right after calling us, and a resume racing
  // in between must find this flag already set.
  signOutRequested = true;
  retirePrivateProfileSession();
  const client = activeClient;
  activeClient = undefined;
  activeTarget = undefined;
  // The cached warm-up promise is already resolved; without clearing it the
  // next warm-up call returns instantly with no client, the button looks
  // ready, and the first tap after sign-out loses its click ("The sign-in
  // window couldn't open in time").
  warmupPromise = undefined;
  const [{ clearLiveAgentCache }, { clearPiiVetKeyCache }, { wipeGroupOwnerCache }] = await Promise.all([
    import("./icpAgent"),
    import("./piiVetKeys"),
    import("./groupDispatch"),
  ]);
  clearLiveAgentCache();
  clearPiiVetKeyCache();
  wipeGroupOwnerCache();
  try { localStorage.removeItem("ignite_query_cache_v1"); } catch { /* ignore */ }
  try { await client?.signOut(); }
  finally {
    if (opencloudEnvironment() === 'opencloud-dev' && (await import('@capacitor/core')).Capacitor.isNativePlatform()) {
      const { clearDevNativeVetKeyCache } = await import('./devNativeVetKeyCache');
      await clearDevNativeVetKeyCache();
    }
  }
  client?.dispose?.();
}

export function resetInternetIdentityAuthForTests(): void {
  signOutRequested = false;
  pendingAdultConfirmation = null;
  completingProfileAgreement = false;
  activeClient?.dispose?.();
  activeClient = undefined;
  activeTarget = undefined;
  warmupPromise = undefined;
  accountProvisionerOverride = undefined;
  void Promise.all([import("./icpAgent"), import("./piiVetKeys")]).then(
    ([{ clearLiveAgentCache }, { clearPiiVetKeyCache }]) => {
      clearLiveAgentCache();
      clearPiiVetKeyCache();
    },
  );
}

