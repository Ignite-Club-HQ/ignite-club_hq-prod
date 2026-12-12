import type { Identity } from "@icp-sdk/core/agent";
import type { Profile as CanisterProfile } from "../lab/bindings/identity_access/declarations/identity_access.did.js";
import { connectLiveIdentityAccessClientWithIdentity, isLiveIdentityAccessConfigured } from "./identityAccess";
import { getActiveIcpTarget, type IcpTargetConfig } from "./targetRegistry";
import { cacheIcpIdentityProfile, getCachedIcpIdentityProfile, type IcpIdentityProfile } from "./identityProfileCache";
import { privateProfileSearchRehearsalEnabled } from './privateProfileSearchMode';
import { isLoopbackRehearsalHost } from './accountReadAdapter.mjs';
import { capturePrivateProfileSession } from './privateProfileSession';
import { opencloudEnvironment } from './opencloudEnvironment';

/**
 * Resolves the "current user" profile for an Internet Identity session from
 * the identity_access canister — the ICP-only replacement for the Supabase
 * `profiles` row. No Supabase access happens here: name, avatar reference and
 * role grants all come from the canister, keyed by the caller's principal.
 *
 * Results are cached via identityProfileCache so the auth provider can render
 * instantly on repeat visits and refresh in the background, mirroring the
 * Supabase auth provider's cached-profile behaviour. This module pulls in the
 * ICP agent SDK — import it dynamically, never statically.
 */

export type { IcpIdentityProfile } from "./identityProfileCache";

/**
 * Fetches the caller's profile and role grants from the identity_access
 * canister. A missing profile (first sign-in after account provisioning) is
 * reported via `profileMissing`, not thrown — the UI routes to profile
 * completion. Canister/network failures DO throw so the caller can surface
 * them rather than silently rendering a fabricated identity.
 */
export interface SaveIcpIdentityProfileInput {
  displayName: string;
  avatarRef?: string | null;
}

/**
 * Saves display name / avatar to the identity_access canister via
 * `set_profile`, then updates the local identity profile cache (preserving
 * previously known role grants) so the UI reflects the change immediately.
 */
export async function saveIcpIdentityProfile(
  identity: Identity,
  principal: string,
  input: SaveIcpIdentityProfileInput,
  target: IcpTargetConfig = getActiveIcpTarget(),
): Promise<IcpIdentityProfile & { privateNameMaintained?: true }> {
  if (!isLiveIdentityAccessConfigured(target)) {
    throw new Error(`Identity access canister is not configured for ICP target ${target.alias}.`);
  }
  const { client } = await connectLiveIdentityAccessClientWithIdentity(target, identity);
  let stage = 'session';
  try {
    if (target.networkKind === 'cloud_engine' && privateProfileSearchRehearsalEnabled()) {
      throw Error('Encrypted name saving must be verified before this server can be used.');
    }
    let nameToSave = input.displayName;
    let privateNameMaintained = false;
    let repairClubNames: (() => void) | undefined;
    const sessionActive = capturePrivateProfileSession();
    const savedTarget = JSON.stringify(target);
    const caller = identity.getPrincipal().toText();
    if (principal !== caller) throw Error('Profile save account does not match the signed-in identity.');
    const active = () => {
      sessionActive();
      if (identity.getPrincipal().toText() !== caller || JSON.stringify(target) !== savedTarget) throw Error('Profile save identity or target changed.');
    };
    // Production requires the authenticated canister capability. Missing or
    // unreleased capabilities fail closed, never restore plaintext saving.
    // When the canister has not switched secure saving on, it accepts a plain
    // name itself (and refuses one once released), so the canister — not the
    // browser — decides; only that exact refusal falls through to a plain save.
    stage = 'authority';
    let authorityText: string | null = null;
    if (!privateProfileSearchRehearsalEnabled()) {
      active();
      try {
        authorityText = (await client.readSecureNameAuthority()).toText();
      } catch (error) {
        if (target.networkKind === 'cloud_engine') {
          console.warn('[profile] Engine secure-name authority unavailable', error);
          throw Error('Encrypted name saving is not ready on these servers. Please try again after setup is complete.');
        }
        if (!(error instanceof Error && error.message === 'Secure personal-name saving is not released')) throw error;
      }
      active();
    }
    if (!privateProfileSearchRehearsalEnabled() && authorityText !== null) {
      const authority = authorityText;
      if (authority !== target.canisterIds.pii_access_control) throw Error('The original secure name authority is not configured in this app; no name was changed.');
      const { preparePrivateOwnProfileName, privateProfileNameReference, readPrivateOwnProfileName } = await import('./privateProfileNames');
      stage = 'encrypted-name';
      // Avatar-only and unchanged-name saves must not replace the original
      // ciphertext: register_pii deliberately invalidates every club/admin
      // copy when the original changes. Confirm the existing plaintext first
      // and retain its exact reference when the name has not changed.
      let currentProfile: CanisterProfile | null = null;
      try {
        currentProfile = await client.getProfile();
      } catch (error) {
        if (!/profile not set/i.test(String(error instanceof Error ? error.message : error))) throw error;
      }
      active();
      const existingReference = currentProfile?.display_name === privateProfileNameReference(authority, caller)
        ? currentProfile.display_name : null;
      const previousName = existingReference
        ? await readPrivateOwnProfileName({ identity, target }, existingReference, { scheduleBackfill: false })
        : null;
      active();
      nameToSave = existingReference && previousName === input.displayName.trim()
        ? existingReference
        : await preparePrivateOwnProfileName({ identity, target }, input.displayName);
      active();
      const { refreshPrivateOwnClubNames, schedulePrivateOwnClubNameBackfill } = await import('./privateProfileNames');
      const [{ privateClubNameDisplaysEnabled }, { clubNameDisplaysActive }] = await Promise.all([
        import('./privateClubNameDisplayMode'), import('./devCrossGroupTeamNameRoute'),
      ]);
      // Club-readable copy is best-effort: the own name is already saved and
      // verified; a club copy failure must not fail the whole save. Queue a
      // fresh readback/reconcile pass so a transient failure does not leave
      // every club surface showing "Unknown User" until the next sign-in.
      if (privateClubNameDisplaysEnabled() || clubNameDisplaysActive(target)) {
        if (opencloudEnvironment() === 'opencloud-dev' && target.alias === 'opencloud-dev') {
          if (previousName !== input.displayName.trim()) {
            repairClubNames = () => schedulePrivateOwnClubNameBackfill({ identity, target }, caller, input.displayName.trim());
          }
        } else try {
          await refreshPrivateOwnClubNames({ identity, target }, input.displayName, async () => {
            const { getLiveMyRoleGrants } = await import('./features/membership');
            const grants = await getLiveMyRoleGrants({ identity, target });
            active();
            return grants.flatMap(grant => grant.club ?? []);
          }, active);
        } catch (error) {
          console.warn('[profile] club name copy not refreshed; reconciliation queued', error);
          schedulePrivateOwnClubNameBackfill({ identity, target }, caller, input.displayName);
        }
      }
      active();
      privateNameMaintained = true;
    } else if (privateProfileSearchRehearsalEnabled()) {
      if (!isLoopbackRehearsalHost(target.host)) throw Error('Private profile save requires a loopback rehearsal target.');
      active();
      const current = await client.getProfile();
      active();
      if (current?.display_name?.startsWith('pii-display-name:')) {
        const { preparePrivateOwnProfileName, refreshPrivateOwnClubNames, privateProfileNameReference, hydratePrivateProfileNames } = await import('./privateProfileNames');
        const parts = current.display_name.split(':');
        const originalAuthority = parts.length === 4 ? parts[2] : '';
        const expected = privateProfileNameReference(originalAuthority, caller);
        if (current.display_name !== expected) throw Error('Original private name authority must be verified before saving.');
        let context = { identity, target };
        let confirm = async () => { active(); };
        if (originalAuthority !== target.canisterIds.pii_access_control) {
          const [{ readPrivateProfileEvidence }, { createLivePrivateProfileAuthorityResolver }] = await Promise.all([
            import('./privateProfileEvidence'), import('./privateProfileAuthority'),
          ]);
          const evidence = await readPrivateProfileEvidence(context);
          active();
          if (!evidence) throw Error('Verified original private name authority evidence is required.');
          const lease = await createLivePrivateProfileAuthorityResolver(context, evidence)(originalAuthority);
          active();
          context = lease.context;
          if (context.identity !== identity || context.target.host !== target.host || context.target.canisterIds.pii_access_control !== originalAuthority) throw Error('Original private name route changed.');
          confirm = async () => { active(); await lease.confirm(); active(); };
        }
        const [previousName] = await hydratePrivateProfileNames(context, [current]);
        active();
        await confirm();
        if (!previousName?.display_name) throw Error('Original private name could not be verified.');
        if (previousName.display_name !== input.displayName.trim()) {
          nameToSave = await preparePrivateOwnProfileName(context, input.displayName);
          active();
          await confirm();
          await refreshPrivateOwnClubNames(context, input.displayName, async () => {
            const { getLiveMyRoleGrants } = await import('./features/membership');
            const grants = await getLiveMyRoleGrants(context);
            active();
            return grants.flatMap(grant => grant.club ?? []);
          }, active);
          active();
        } else nameToSave = expected;
        await confirm();
        privateNameMaintained = true;
      }
    }
    stage = 'publication';
    const canisterProfile = await client.setProfile(nameToSave, input.avatarRef ?? undefined);
    active();
    if (privateNameMaintained && canisterProfile?.display_name !== nameToSave) throw Error('Secure profile publication was not confirmed; check before retrying.');
    repairClubNames?.();
    stage = 'local-profile';
    const previous = getCachedIcpIdentityProfile(principal);
    const resolved: IcpIdentityProfile = {
      accountId: principal,
      displayName: privateNameMaintained ? input.displayName.trim() : canisterProfile?.display_name ?? input.displayName,
      avatarRef: canisterProfile?.avatar_ref?.[0] ?? input.avatarRef ?? null,
      roles: previous?.roles ?? [],
      profileMissing: false,
    };
    // Cache the unlocked own name on this device (per account, wiped on
    // sign-out) so returning to the app shows the name immediately instead
    // of a placeholder while the guarded unlock replays in the background.
    cacheIcpIdentityProfile(principal, resolved);
    if (privateNameMaintained) (await import('./ownPrivateName')).rememberOwnPrivateName(caller, input.displayName);
    return privateNameMaintained ? { ...resolved, privateNameMaintained: true } : resolved;
  } catch (error) {
    if (target.alias === 'opencloud-dev') throw new Error(`DEV profile save failed [${stage}].`);
    throw error;
  } finally {
    client.dispose();
  }
}

const legacyNameConversions = new Map<string, Promise<void>>();

/** Existing plaintext profiles predate secure-name saving. App admins can
 * still read those directly, but ordinary club readers correctly require an
 * encrypted club copy. Convert the caller's OWN unchanged name through the
 * normal verified save path after sign-in; never convert another person or
 * publish plaintext. The profile reference is published only after the
 * original ciphertext readback and club-copy maintenance have completed. */
function scheduleLegacyPlaintextNameConversion(
  identity: Identity,
  principal: string,
  displayName: string,
  avatarRef: string | null,
  target: IcpTargetConfig,
): void {
  const name = displayName.trim();
  if (!name || name.startsWith('pii-display-name:') || privateProfileSearchRehearsalEnabled()) return;
  const slot = `${target.host}|${principal}`;
  if (legacyNameConversions.has(slot)) return;
  const sessionActive = capturePrivateProfileSession();
  const pending = (async () => {
    const { clubNameDisplaysActive } = await import('./devCrossGroupTeamNameRoute');
    if (!clubNameDisplaysActive(target)) return;
    // Check the release before calling the general save helper: on legacy
    // targets its exact "not released" fallback is a plaintext save, which
    // would be a pointless write rather than the required conversion.
    const { client } = await connectLiveIdentityAccessClientWithIdentity(target, identity);
    try {
      const authority = await client.readSecureNameAuthority();
      sessionActive();
      if (authority.toText() !== target.canisterIds.pii_access_control || identity.getPrincipal().toText() !== principal) return;
    } finally { client.dispose(); }
    sessionActive();
    await saveIcpIdentityProfile(identity, principal, { displayName: name, avatarRef }, target);
  })().catch(error => {
    console.warn('[profile] legacy secure-name conversion deferred', error);
  }).finally(() => { legacyNameConversions.delete(slot); });
  legacyNameConversions.set(slot, pending);
}

export async function fetchIcpIdentityProfile(
  identity: Identity,
  principal: string,
  target: IcpTargetConfig = getActiveIcpTarget(),
): Promise<IcpIdentityProfile> {
  if (identity.getPrincipal().toText() !== principal) throw new Error('Profile read account does not match the signed-in identity.');
  if (!isLiveIdentityAccessConfigured(target)) {
    throw new Error(`Identity access canister is not configured for ICP target ${target.alias}.`);
  }
  // Sign-in speed: when this device already knows the account's saved
  // private-name reference (a pointer, not the name), start the required
  // guarded name read alongside the profile read instead of after it. The
  // result is used only if the profile confirms the exact same reference.
  const refHintKey = `${PRIVATE_NAME_REF_HINT_PREFIX}${target.host}|${principal}`;
  let hintedRef: string | null = null;
  try { hintedRef = localStorage.getItem(refHintKey); } catch { /* ignore */ }
  const namesModule = hintedRef?.startsWith("pii-display-name:") ? import("./privateProfileNames") : null;
  let maintainConfirmedName: (() => void) | undefined;
  const speculative = namesModule
    ? namesModule.then(({ readPrivateOwnProfileName }) => readPrivateOwnProfileName({ identity, target }, hintedRef as string, {
      deferMaintenance: (run) => { maintainConfirmedName = run; },
    }))
    : null;
  speculative?.catch(() => {});
  const { client } = await connectLiveIdentityAccessClientWithIdentity(target, identity);
  try {
    const [profileResult, roles] = await Promise.allSettled([
      client.getProfile(),
      client.myRoles(),
    ]);
    if (roles.status === "rejected") throw roles.reason;
    let canisterProfile: CanisterProfile | null = null;
    if (profileResult.status === "fulfilled") {
      canisterProfile = profileResult.value;
    } else if (!/profile not set/i.test(String(profileResult.reason?.message ?? profileResult.reason))) {
      throw profileResult.reason;
    }
    let displayName: string | null = canisterProfile?.display_name ?? null;
    const savedRef = canisterProfile?.display_name?.startsWith("pii-display-name:") ? canisterProfile.display_name : null;
    try {
      if (savedRef) localStorage.setItem(refHintKey, savedRef);
      else localStorage.removeItem(refHintKey);
    } catch { /* ignore */ }
    if (savedRef) {
      const { readPrivateOwnProfileName } = await (namesModule ?? import("./privateProfileNames"));
      if (speculative && hintedRef === savedRef) {
        displayName = await speculative;
        maintainConfirmedName?.();
      } else {
        displayName = await readPrivateOwnProfileName({ identity, target }, savedRef);
      }
    }
    const resolved: IcpIdentityProfile = {
      accountId: principal,
      displayName,
      avatarRef: canisterProfile?.avatar_ref?.[0] ?? null,
      roles: roles.value,
      profileMissing: !canisterProfile,
    };
    // Cache the unlocked own name on this device (per account, wiped on
    // sign-out) so returning to the app shows the name immediately.
    cacheIcpIdentityProfile(principal, resolved);
    if (canisterProfile && displayName && !savedRef) {
      scheduleLegacyPlaintextNameConversion(identity, principal, displayName, resolved.avatarRef, target);
    }
    return resolved;
  } finally {
    client.dispose();
  }
}

/**
 * Persists the caller's theme preference ("light" | "dark") on the
 * identity_access canister so it follows the Internet Identity account
 * across devices, mirroring the Supabase `profiles.theme_preference` column.
 */
export async function setIcpThemePreference(
  identity: Identity,
  theme: "light" | "dark" | null,
  target: IcpTargetConfig = getActiveIcpTarget(),
): Promise<void> {
  if (!isLiveIdentityAccessConfigured(target)) return;
  const { client } = await connectLiveIdentityAccessClientWithIdentity(target, identity);
  try {
    await client.setThemePreference(theme);
  } finally {
    client.dispose();
  }
}

/** Reads the caller's canister-stored theme preference, if any. */
export async function getIcpThemePreference(
  identity: Identity,
  target: IcpTargetConfig = getActiveIcpTarget(),
): Promise<"light" | "dark" | null> {
  if (!isLiveIdentityAccessConfigured(target)) return null;
  const { client } = await connectLiveIdentityAccessClientWithIdentity(target, identity);
  try {
    const profile = await client.getProfile();
    const raw = profile?.theme_preference?.[0];
    return raw === "dark" || raw === "light" ? raw : null;
  } catch {
    return null;
  } finally {
    client.dispose();
  }
}

/** Marks the club-switcher coach-mark seen on the identity_access canister. */
export async function setIcpClubSwitcherHintSeen(
  identity: Identity,
  target: IcpTargetConfig = getActiveIcpTarget(),
): Promise<void> {
  if (!isLiveIdentityAccessConfigured(target)) return;
  const { client } = await connectLiveIdentityAccessClientWithIdentity(target, identity);
  try {
    await client.setClubSwitcherHintSeen();
  } finally {
    client.dispose();
  }
}

/** Reads whether the club-switcher coach-mark has already been dismissed. */
export async function getIcpClubSwitcherHintSeen(
  identity: Identity,
  target: IcpTargetConfig = getActiveIcpTarget(),
): Promise<boolean> {
  if (!isLiveIdentityAccessConfigured(target)) return true; // fail closed — never nag on an unknown state
  const { client } = await connectLiveIdentityAccessClientWithIdentity(target, identity);
  try {
    const profile = await client.getProfile();
    return (profile?.club_switcher_hint_seen_at?.length ?? 0) > 0;
  } catch {
    return true;
  } finally {
    client.dispose();
  }
}

/** Device hint holding the account's saved private-name REFERENCE (never the
 * name), so the next sign-in can start the name read in parallel. Kept across
 * sign-out like the retained own-name key; it opens nothing by itself. */
const PRIVATE_NAME_REF_HINT_PREFIX = "ignite_icp_private_name_ref:";
