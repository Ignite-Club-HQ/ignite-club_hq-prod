import {
  emailAuthClubNames,
  getBackendRoutingConfig,
  isEmailAuthAllowlistActive,
  resolveBackendForCountry,
  type BackendProvider,
} from "./backendRouting";
import { getActiveIcpTarget } from "./targetRegistry";
import { getCurrentCountry } from "./userCountry";
import { opencloudEnvironment } from "./opencloudEnvironment";
import { readPendingAuthMethod, readSuccessfulAuthMethod, selectPendingAuthMethod } from "@/lib/authExperience";

/**
 * Decides which sign-in screen `/auth` shows — Supabase (email/password +
 * Google) or Internet Identity — from the app-admin placement settings
 * (`backend_routing_config` in `public.app_settings`), the visitor's country,
 * and whether any ICP canisters are actually configured.
 *
 * Deliberately separate from `resolveLocalAuthMode` in `./localRuntimeMode`:
 * that alias answers "fixture/lab data branch or not" for ~100+ call sites
 * and must stay `false` in the live build, whereas this answers only the
 * auth-screen question and is allowed to flip with infrastructure settings.
 *
 * Pure with respect to the module graph: imports only Supabase-free live
 * modules (same cycle rule as `icpAdminOverrides.ts` / `backendRouting.ts`).
 */

/** True when at least one ICP canister ID is configured for the active target. */
export function isIcpAuthAvailable(): boolean {
  try {
    return Object.keys(getActiveIcpTarget().canisterIds).length > 0;
  } catch {
    return false;
  }
}


/**
 * The backend the current visitor should authenticate against, combining the
 * saved routing config, their country (profile override, else IP, else
 * unknown), and canister availability. Inherits the safety net from
 * `resolveBackendForCountry`: ICP is never returned before canisters exist.
 */
const AUTH_CHOICE_KEY = "ignite.authChoice";
const PENDING_CHOICE_KEY = "ignite.authChoicePending";
let pendingChoice: BackendProvider | null = null;
let authEntryReady = false;
/** Anonymous placement settings must finish before default secure presentation. */
export function markAuthEntryReady(): void { authEntryReady = true; }

/**
 * The `?auth=` testing override is only honoured on the blockchain copy's own
 * addresses (the ICP frontend canister) and on localhost for development.
 * Everywhere else — the main site and any custom domain — the country routing
 * rules decide the sign-in screen with no way around them.
 */
export function isAuthChoiceOverrideOrigin(hostname?: string): boolean {
  const host = (hostname ?? window.location.hostname).toLowerCase();
  if (host === "localhost" || host === "127.0.0.1") return true;
  return (
    host.endsWith(".icp0.io") ||
    host.endsWith(".icp.net") ||
    host.endsWith(".ic0.app") ||
    host.endsWith(".raw.icp0.io") ||
    host.endsWith(".raw.icp.net")
  );
}

/**
 * Device-level sign-in choice from `?auth=email` / `?auth=icp` (persisted so
 * the whole app — not just /auth — stays on that system after the redirect).
 * Lets the on-chain copy run in Supabase mode even when routing would pick ICP,
 * and vice versa. `?auth=auto` clears the choice and follows routing again.
 * Ignored entirely on origins where the override is not allowed.
 */
const AUTH_CHOICE_EVENT = "ignite:auth-choice-changed";

/**
 * Notifies listeners (App's provider picker) that the device sign-in choice
 * changed. Without this, tapping "Sign in with Internet Identity instead"
 * re-renders /auth (inside the router) but not App (outside it), leaving the
 * old provider mounted behind the new screen — the passkey button then runs
 * the wrong sign-in system.
 */
function notifyAuthChoiceChanged(): void {
  try {
    window.dispatchEvent(new Event(AUTH_CHOICE_EVENT));
  } catch {
    /* ignore */
  }
}

/** Subscribe to device sign-in choice changes; returns an unsubscribe. */
export function subscribeAuthChoice(cb: () => void): () => void {
  try {
    window.addEventListener(AUTH_CHOICE_EVENT, cb);
    return () => window.removeEventListener(AUTH_CHOICE_EVENT, cb);
  } catch {
    return () => undefined;
  }
}

export function readAuthChoice(): BackendProvider | null {
  try {
    pendingChoice = readPendingAuthMethod();
    if (pendingChoice) return pendingChoice;
    // The URL override stays restricted to the blockchain copy / localhost
    // (see isAuthChoiceOverrideOrigin). A choice made by tapping a card on the
    // sign-in screen is stored directly and honoured everywhere: it is the app
    // itself offering the two paths, not someone routing around the rules, and
    // the post-auth club check is what actually enforces them.
    if (isAuthChoiceOverrideOrigin()) {
      const param = new URLSearchParams(window.location.search).get("auth");
      if (param === "email" || param === "supabase") return "supabase";
      else if (param === "icp") return "icp";
      // `?auth=auto` forgets the device choice so routing decides again — the
      // only other wipe is the club-backend enforcement switch.
      else if (param === "auto" || param === "default") return null;
    }
    // Preserve old active-session routing, but never promote an old tap into
    // a successfully used device preference.
    const old = localStorage.getItem(AUTH_CHOICE_KEY);
    if (hasSupabaseSessionStored() || hasInternetIdentitySessionStored()) {
      if (old === "supabase" || old === "icp") return old;
    }
    return pendingChoice ?? readSuccessfulAuthMethod();
  } catch {
    return pendingChoice ?? readSuccessfulAuthMethod();
  }
}

/**
 * Records the sign-in method picked on the choice screen and tells the app to
 * remount the auth provider with it. Pass null to forget the choice and let
 * routing decide again (this is what "use a different method" does).
 */
export function setAuthMethodChoice(provider: BackendProvider | null): void {
  pendingChoice = provider;
  selectPendingAuthMethod(provider);
  try {
    sessionStorage.removeItem(PENDING_CHOICE_KEY);
    localStorage.removeItem(AUTH_CHOICE_KEY);
    // Only the sign-in screen calls this, so nobody is signed in. A leftover
    // email session on the device would otherwise outrank the tap
    // (isSignedInWithEmail) and the secure tab would appear to do nothing.
  } catch {
    /* storage unavailable — the screen still renders, routing decides */
  }
  notifyAuthChoiceChanged();
}

function hasSupabaseSessionStored(): boolean {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith("sb-") && k.endsWith("-auth-token") && localStorage.getItem(k)) return true;
    }
  } catch { /* ignore */ }
  return false;
}

export function hasInternetIdentitySessionStored(): boolean {
  try {
    const raw = localStorage.getItem("ignite_icp_internet_identity_session");
    const parsed = raw ? (JSON.parse(raw) as { principal?: unknown }) : null;
    return typeof parsed?.principal === "string" && parsed.principal.length > 0;
  } catch {
    return false;
  }
}

/**
 * True when the person is currently signed in with email (Supabase): a
 * Supabase session is stored and either this device chose email
 * (?auth=email) or there is no Internet Identity session. The actual
 * signed-in system always decides where their data is read from — a club
 * pin to ICP can't serve someone without an Internet Identity.
 */
let mountedAuthProvider: BackendProvider | null = null;

/**
 * Called by the mounted auth provider (Supabase AuthProvider or
 * IcpAuthProvider). The mounted provider is the truth about how the person
 * signed in — a leftover Internet Identity record on the device from an
 * earlier sign-in must not pull an email user's pages onto the canisters.
 */
export function markMountedAuthProvider(provider: BackendProvider): void {
  mountedAuthProvider = provider;
}

/** True when the mounted auth provider is Internet Identity. */
export function isIcpProviderMounted(): boolean {
  return mountedAuthProvider === "icp";
}

export function isSignedInWithEmail(): boolean {
  if (mountedAuthProvider === "icp") return false;
  if (!hasSupabaseSessionStored()) return false;
  if (mountedAuthProvider === "supabase") return true;
  if (readAuthChoice() === "supabase") return true;
  return !hasInternetIdentitySessionStored();
}

export function resolveAuthBackend(): BackendProvider {
  const choice = readAuthChoice();
  // An explicit signed-out choice must also change the mounted provider;
  // retain the other system's recoverable session instead of deleting it.
  if (pendingChoice) return pendingChoice;
  if (choice) return choice;
  if (isSignedInWithEmail()) return "supabase";
  // Placement defaults choose a sign-in method for visitors, not a new
  // backend for an already-restored II account. Native resume usually has
  // no ?auth=icp URL, so forgetting this session mounted the email provider
  // while strict transport correctly refused its membership reads.
  if (hasInternetIdentitySessionStored()) return "icp";
  // Unknown devices start with secure access without assuming a new account.
  if (shouldOfferAuthMethodChoice() || (authEntryReady && window.location.pathname === "/auth" && isIcpAuthAvailable())) return "icp";
  const config = getBackendRoutingConfig();
  const { country } = getCurrentCountry();
  // The sign-in screen follows the visitor's country only (club pins retired).
  return resolveBackendForCountry(config, country, isIcpAuthAvailable());
}

/** Standalone OpenCloud routing is pinned and a saved II session still
 * has to be restored by the auth provider. Geo is for visitor placement. */
export function canResumeOpenCloudWithoutCountry(pathname: string): boolean {
  return pathname !== "/auth" && !!opencloudEnvironment() &&
    hasInternetIdentitySessionStored() && resolveAuthBackend() === "icp";
}

/** These public OpenCloud routes resolve forms or invitations by their own
 * identifiers. The visitor's IP country is not needed to choose their owner. */
export function isOpenCloudPublicEntryWithoutCountry(pathname: string): boolean {
  if (!opencloudEnvironment()) return false;
  return /^\/(?:eoi(?:-embed)?\/[^/]+\/[^/]+|eoi-complete\/[^/]+|join\/(?:p\/)?[^/]+|join-club\/[^/]+|i\/[^/]+)\/?$/i.test(pathname);
}

/** True when `/auth` should show the Internet Identity passkey screen. */
export function useIcpAuthScreen(): boolean {
  return resolveAuthBackend() === "icp";
}

/**
 * True when `/auth` must ask which sign-in method to use instead of picking
 * one: the email allowlist is armed (so email is a restricted path for named
 * clubs) and secure sign-in is actually available. With either missing there
 * is only one real choice, so the screen just shows it.
 */
export function shouldOfferAuthMethodChoice(): boolean {
  return isIcpAuthAvailable() && isEmailAuthAllowlistActive(getBackendRoutingConfig());
}

/** Club names the email path is for — the choice screen's label. */
export function authMethodEmailClubNames(): string[] {
  return emailAuthClubNames(getBackendRoutingConfig());
}
