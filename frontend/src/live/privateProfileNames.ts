import { opencloudEnvironment } from './opencloudEnvironment';
import { Principal } from "@icp-sdk/core/principal";
import { IbeCiphertext, type VetKey } from "@icp-sdk/vetkeys";
import type { FeatureBackendContext } from "./featureRouter";
import { connectLivePiiAccessControl } from "./domains";
import { encryptPiiText, fetchPiiVetKeys, fetchClubNameVetKey, fetchAppAdminNameVetKey, prewarmPiiVerificationKey, clubNamePiiId, appAdminNamePiiId, appAdminNameGeneration, CLUB_NAME_SCHEME_PREFIX, APP_ADMIN_NAME_SCHEME_PREFIX } from "./piiVetKeys";
import { readVersionedClubNames, saveVersionedClubName, versionedClubNameScope } from "./versionedClubNames";
import { unwrapCandid } from "./features/candid";
import type { PrivateProfileAuthorityResolver } from "./privateProfileAuthority";
import type { PrivateProfileAudience } from './privateProfileAudience';
import { capturePrivateProfileSession, onPrivateProfileSessionRetired } from './privateProfileSession';
import { privateProfileSearchRehearsalEnabled } from './privateProfileSearchMode';
import { isLoopbackRehearsalHost } from './accountReadAdapter.mjs';
import { privateClubNameDisplaysEnabled } from './privateClubNameDisplayMode';
import { clubNameDisplaysActive, devClubNameReleaseTarget } from './devCrossGroupTeamNameRoute';

/** Dormant reference contract: publishing a reference requires the separately
 * approved identity/search cutover. The original key authority is immutable. */
const PREFIX = "pii-display-name:v1:";
const FIELD = "display_name";
/** The person's own session has not yet saved their name for this club. */
export const NAME_NOT_SHARED_YET = 'Club name copy not saved yet.';
const BATCH_SIZE = 100;
const READ_TIMEOUT_MS = 6000;
const SCOPED_NAME_READ_TIMEOUT_MS = 120_000;
// Covers a training session or match. Reuse still needs newly authorised, matching ciphertext.
const CLUB_NAME_FALLBACK_TTL_MS = 60 * 60_000;
const MAX_RECENT_CLUB_NAMES = 512;
type RecentClubName = { name: string; ciphertext: Uint8Array; expiresAt: number };
type ClubNameReads = {
  recent: Map<string, RecentClubName>;
  pending: Map<string, Promise<VetKey | undefined>>;
};
let recentClubNames = new WeakMap<FeatureBackendContext['identity'], ClubNameReads>();
let verifiedOwnNames = new WeakMap<FeatureBackendContext['identity'], { route: string; verified: VerifiedOwnName }>();
onPrivateProfileSessionRetired(() => {
  recentClubNames = new WeakMap();
  verifiedOwnNames = new WeakMap();
});

function ownNameRoute(ctx: FeatureBackendContext): string {
  return JSON.stringify([ctx.identity.getPrincipal().toText(), ctx.target.host, ctx.target.networkKind, ctx.target.canisterIds.pii_access_control]);
}

function matchingNameCiphertext(current: Uint8Array | number[], saved: Uint8Array): boolean {
  return current.length === saved.length && current.every((byte, index) => byte === saved[index]);
}

function rememberVerifiedOwnName(ctx: FeatureBackendContext, verified: VerifiedOwnName): void {
  if (!opencloudEnvironment() || !devClubNameReleaseTarget(ctx.target)) return;
  verifiedOwnNames.set(ctx.identity, { route: ownNameRoute(ctx), verified });
}

function findVerifiedOwnName(ctx: FeatureBackendContext, subject: string, current: Uint8Array | number[]): VerifiedOwnName | undefined {
  if (subject !== ctx.identity.getPrincipal().toText()) return;
  const saved = verifiedOwnNames.get(ctx.identity);
  if (saved?.route === ownNameRoute(ctx) && matchingNameCiphertext(current, saved.verified.ciphertext)) return saved.verified;
}

/** Called only after the canister has authorised the exact audience and
 * returned the current ciphertext. Reuse a display result, never a grant or
 * another person's key. Restrict this to pinned OpenCloud club reads. */
function clubFallbackCache(ctx: FeatureBackendContext, audience: PrivateProfileAudience | undefined, field: string) {
  if (field !== FIELD || audience?.kind !== 'club' || !opencloudEnvironment()
    || !devClubNameReleaseTarget(ctx.target)) return;
  let entries = recentClubNames.get(ctx.identity);
  if (!entries) {
    entries = { recent: new Map(), pending: new Map() };
    recentClubNames.set(ctx.identity, entries);
  }
  const slot = JSON.stringify([
    ctx.identity.getPrincipal().toText(), ctx.target.host, ctx.target.canisterIds.pii_access_control,
    audience.authority.toText(), audience.resource, audience.profile_revision.toString(),
  ]);
  const { recent: names, pending } = entries;
  return {
    read(subject: string, ciphertext: Uint8Array | number[]) {
      const key = JSON.stringify([slot, subject]);
      const stored = names.get(key);
      if (!stored) return;
      if (stored.expiresAt <= Date.now() || !matchingNameCiphertext(ciphertext, stored.ciphertext)) {
        names.delete(key);
        return;
      }
      return stored.name;
    },
    save(subject: string, ciphertext: Uint8Array | number[], name: string) {
      if (!name || ciphertext.length === 0 || ciphertext.length > 4096) return;
      const key = JSON.stringify([slot, subject]);
      names.delete(key);
      if (names.size >= MAX_RECENT_CLUB_NAMES) {
        const oldest = names.keys().next().value;
        if (oldest !== undefined) names.delete(oldest);
      }
      names.set(key, { name, ciphertext: Uint8Array.from(ciphertext), expiresAt: Date.now() + CLUB_NAME_FALLBACK_TTL_MS });
    },
    async fetchKeys(subjects: string[], fetch: (ids: string[], guard: () => void) => Promise<Map<string, VetKey>>) {
      // Each reader has already fetched its own authorised original ciphertext.
      // Overlapping rosters share only pending requests for subjects in the same audience.
      const requested = subjects.map(subject => ({ subject, key: JSON.stringify([slot, subject]) }));
      const reused = new Set(requested.filter(({ key }) => pending.has(key)).map(({ key }) => key));
      const missing = requested.filter(({ key }) => !reused.has(key));
      const assertSession = capturePrivateProfileSession();
      const fetchBatch = (ids: string[]) => {
        let retired = false;
        const guard = () => {
          if (retired) throw new Error('Private name fallback retired.');
          assertSession();
        };
        return boundedAuthorityCheck(() => {
          guard();
          return fetch(ids, guard);
        }, 'Private team-name vetkey timed out.', SCOPED_NAME_READ_TIMEOUT_MS)
          .finally(() => { retired = true; });
      };
      if (missing.length) {
        const work = fetchBatch(missing.map(({ subject }) => subject));
        for (const { subject, key } of missing) {
          const pendingKey = work.then(keys => keys.get(subject));
          pending.set(key, pendingKey);
          const remove = () => { if (pending.get(key) === pendingKey) pending.delete(key); };
          void pendingKey.then(remove, remove);
        }
      }
      const keys = new Map<string, VetKey>();
      const retry: string[] = [];
      await Promise.all(requested.map(async ({ subject, key }) => {
        try {
          const vetkey = await pending.get(key);
          if (vetkey) keys.set(subject, vetkey);
        } catch (error) {
          // The other batch can fail because of a subject outside this roster.
          if (!reused.has(key)) throw error;
          retry.push(subject);
        }
      }));
      if (retry.length) {
        for (const [subject, vetkey] of await fetchBatch(retry)) keys.set(subject, vetkey);
      }
      return keys;
    },
  };
}

async function prepareOwnField(ctx: FeatureBackendContext, value: string): Promise<string> {
  const authority = ctx.target.canisterIds.pii_access_control;
  if (!authority) throw new Error("Private profile authority is not configured.");
  const subject = canonicalPrincipal(ctx.identity.getPrincipal().toText());
  const identity = ctx.identity;
  const target = JSON.stringify(ctx.target);
  const sessionActive = capturePrivateProfileSession();
  const active = () => {
    sessionActive();
    if (ctx.identity !== identity || ctx.identity.getPrincipal().toText() !== subject || JSON.stringify(ctx.target) !== target) throw new Error("Private profile write identity or authority changed.");
  };
  canonicalPrincipal(authority);
  const ciphertext = await encryptPiiText(ctx, subject, FIELD, value);
  active();
  const { actor } = await connectLivePiiAccessControl(ctx.target, ctx.identity);
  active();
  await unwrapCandid(actor.register_pii(subject, FIELD, ciphertext, ctx.identity.getPrincipal()), "Save private profile field");
  active();
  let verified: VerifiedOwnName | undefined;
  const values = await readNames(ctx, [subject], FIELD, active, undefined, true, undefined, undefined,
    evidence => { verified = evidence; });
  active();
  if (values.get(subject) !== value) throw new Error("Private profile readback was not confirmed.");
  if (ctx.target.networkKind === 'cloud_engine') {
    active();
    await refreshPrivateOwnAdminName(ctx, value, active, verified);
    active();
  }
  return privateProfileNameReference(authority, subject);
}

function canonicalPrincipal(value: string): string {
  const principal = Principal.fromText(value);
  if (principal.isAnonymous() || principal.toText() !== value) {
    throw new Error("Invalid private profile identity.");
  }
  return value;
}

export function privateProfileNameReference(authority: string, subject: string): string {
  return `${PREFIX}${canonicalPrincipal(authority)}:${canonicalPrincipal(subject)}`;
}

function parseReference(value: string): { authority: string; subject: string } | null {
  const parts = value.slice(PREFIX.length).split(":");
  if (parts.length !== 2) return null;
  try {
    return { authority: canonicalPrincipal(parts[0]), subject: canonicalPrincipal(parts[1]) };
  } catch {
    return null;
  }
}

/** Own-profile reopening is required data, not optional roster enrichment.
 * Preserve the original owner/authority and give key derivation time to
 * finish on a device without a saved key copy; never turn a denied read into
 * an absent profile. */
export async function readPrivateOwnProfileName(ctx: FeatureBackendContext, reference: string, options: {
  scheduleBackfill?: boolean;
  deferMaintenance?: (run: () => void) => void;
} = {}): Promise<string> {
  const ref = reference.startsWith(PREFIX) ? parseReference(reference) : null;
  if (!ref || ref.authority !== ctx.target.canisterIds.pii_access_control) throw new Error('Saved private-name authority does not match the configured original authority.');
  const activeSession = capturePrivateProfileSession();
  const identity = ctx.identity;
  const caller = identity.getPrincipal().toText();
  const target = JSON.stringify(ctx.target);
  const active = () => {
    activeSession();
    if (ctx.identity !== identity || identity.getPrincipal().toText() !== caller || JSON.stringify(ctx.target) !== target) throw new Error('Private profile read cancelled or changed.');
  };
  // Account aliases are authorized by the existing original PII service;
  // do not invent a new key subject or rewrite a saved reference here.
  let retired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const guard = () => { if (retired) throw new Error('Private profile read retired.'); active(); };
  try {
    // Overlap the (public) verification-key load with the ciphertext read;
    // a first unlock on this device otherwise pays both one after another.
    try { (await import('./piiVetKeys')).prewarmPiiVerificationKey(ctx); } catch { /* optional warm-up */ }
    let verified: VerifiedOwnName | undefined;
    const captureOwnName = ref.subject === caller &&
      opencloudEnvironment() !== null && ctx.target.networkKind === 'cloud_engine'
      ? (value: VerifiedOwnName) => { verified = value; }
      : undefined;
    const names = await Promise.race([
      readNames(ctx, [ref.subject], FIELD, guard, undefined, ref.subject === caller, undefined, undefined, captureOwnName),
      new Promise<never>((_, reject) => { timer = setTimeout(() => { retired = true; reject(new Error('Private display name unlock timed out.')); }, 30000); }),
    ]);
    guard();
    const name = names.get(ref.subject);
    if (!name) throw new Error('Private display name could not be unlocked yet.');
    if (ref.subject === caller) {
      const { rememberOwnPrivateName } = await import('./ownPrivateName');
      guard();
      const maintain = () => {
        active();
        rememberOwnPrivateName(caller, name);
        if (options.scheduleBackfill !== false) {
          scheduleOwnClubNameCopyPass(ctx, caller, name, verified);
          scheduleOwnAdminNameBackfill(ctx, caller, name, verified);
        }
      };
      if (options.deferMaintenance) options.deferMaintenance(maintain);
      else maintain();
      if (verified) rememberVerifiedOwnName(ctx, verified);
    }
    return name;
  } finally { retired = true; clearTimeout(timer); }
}

/** Strict preparation only; does not publish the reference or erase plaintext.
 * No automatic retry after an unknown write. Always encrypt under the supplied
 * original authority and write only the authenticated caller's own name. */
export async function preparePrivateOwnProfileName(
  ctx: FeatureBackendContext,
  name: string,
): Promise<string> {
  const value = name.trim();
  if (!value || new TextEncoder().encode(value).length > 512) {
    throw new Error("A display name of at most 512 bytes is required.");
  }
  return prepareOwnField(ctx, value);
}

/** Explicit rehearsal preparation only; does not publish a profile reference.
 * The original person-key record is retained for non-club audiences. */
export async function preparePrivateOwnClubName(ctx: FeatureBackendContext, club: string, name: string): Promise<void> {
  const value = name.trim();
  if (!value || new TextEncoder().encode(value).length > 512) throw new Error('A display name of at most 512 bytes is required.');
  const piiId = clubNamePiiId(club);
  const identity = ctx.identity;
  const principal = canonicalPrincipal(identity.getPrincipal().toText());
  const target = JSON.stringify(ctx.target);
  const sessionActive = capturePrivateProfileSession();
  const active = () => {
    sessionActive();
    if (ctx.identity !== identity || identity.getPrincipal().toText() !== principal || JSON.stringify(ctx.target) !== target) throw new Error('Club name preparation changed.');
  };
  const ciphertext = await encryptPiiText(ctx, piiId, FIELD, value);
  active();
  const { actor } = await connectLivePiiAccessControl(ctx.target, identity);
  active();
  const api = actor as unknown as {
    register_private_club_name: (subject: Principal, club: string, bytes: Uint8Array) => Promise<{ Ok: unknown } | { Err: string }>;
    read_private_club_name_preparation: (subject: Principal, club: string) => Promise<{ Ok: { ciphertext: number[] | Uint8Array; master_key_id: string } } | { Err: string }>;
  };
  await unwrapCandid(api.register_private_club_name(identity.getPrincipal(), club, ciphertext), 'Prepare private club name');
  active();
  const row = await unwrapCandid(api.read_private_club_name_preparation(identity.getPrincipal(), club), 'Verify private club name');
  active();
  if (row.master_key_id !== `${CLUB_NAME_SCHEME_PREFIX}${club}` || row.ciphertext.length !== ciphertext.length || ciphertext.some((b, i) => row.ciphertext[i] !== b)) throw new Error('Club name preparation readback mismatch.');
}

/** Maintain the owner's dedicated app-admin copy on OpenCloud. No canister sees
 * plaintext. Existing current copies need neither a personal derivation nor a
 * rewrite; missing/stale copies are repaired automatically after sign-in. */
export async function refreshPrivateOwnAdminName(
  ctx: FeatureBackendContext,
  name: string,
  assertSaveActive: () => void = () => {},
  verified?: VerifiedOwnName,
): Promise<void> {
  if (ctx.target.networkKind !== 'cloud_engine') return;
  const value = name.trim();
  if (!value || new TextEncoder().encode(value).length > 512) throw new Error('A display name of at most 512 bytes is required.');
  const identity = ctx.identity;
  const subject = canonicalPrincipal(identity.getPrincipal().toText());
  const target = JSON.stringify(ctx.target);
  const sessionActive = capturePrivateProfileSession();
  const active = () => {
    assertSaveActive();
    sessionActive();
    if (ctx.identity !== identity || identity.getPrincipal().toText() !== subject || JSON.stringify(ctx.target) !== target) throw new Error('Admin-name maintenance changed.');
  };
  active();
  const { actor } = await connectLivePiiAccessControl(ctx.target, identity);
  active();
  const api = actor as unknown as {
    read_private_app_admin_name_lifecycle: (subject: Principal, original: Uint8Array) => Promise<{ Ok: { generation: bigint; copy: [] | [{ ciphertext: number[] | Uint8Array; master_key_id: string; pii_id: string; field_id: string }] } } | { Err: string }>;
    refresh_private_app_admin_name_lifecycle: (subject: Principal, original: Uint8Array, ciphertext: Uint8Array) => Promise<{ Ok: { generation: bigint; copy: [] | [{ ciphertext: number[] | Uint8Array; master_key_id: string; pii_id: string; field_id: string }] } } | { Err: string }>;
  };
  const originals = await unwrapCandid(actor.get_encrypted_pii_batch([subject], FIELD, 'profile_display', 'Maintain app-admin name copy'), 'Read original private name');
  active();
  const original = originals[0];
  if (originals.length !== 1 || !original || original.pii_id !== subject || original.field_id !== FIELD || original.master_key_id !== 'vetkey-ibe-v1') throw new Error('Exact original private name required.');
  const originalBytes = Uint8Array.from(original.ciphertext);
  if (!originalBytes.length || originalBytes.length > 4096) throw new Error('Bounded original private name required.');
  const prepared = await unwrapCandid(api.read_private_app_admin_name_lifecycle(identity.getPrincipal(), originalBytes), 'Check app-admin name copy');
  active();
  const expectedScheme = `vetkey-app-admin-names-v1:${prepared.generation}`;
  const existing = prepared.copy[0];
  if (existing) {
    if (existing.pii_id !== subject || existing.field_id !== FIELD || !appAdminNameGeneration(existing.master_key_id)) throw new Error('Admin-name copy binding changed.');
    if (existing.master_key_id === expectedScheme) return;
  }
  await confirmOwnName(ctx, subject, originalBytes, value, active, verified);
  active();
  const ciphertext = await encryptPiiText(ctx, appAdminNamePiiId(prepared.generation), FIELD, value);
  active();
  const saved = await unwrapCandid(api.refresh_private_app_admin_name_lifecycle(identity.getPrincipal(), originalBytes, ciphertext), 'Refresh app-admin name copy');
  active();
  if (saved.generation !== prepared.generation) throw new Error('Admin-name key generation changed.');
  const copy = saved.copy[0];
  if (!copy || copy.pii_id !== subject || copy.field_id !== FIELD || copy.master_key_id !== expectedScheme || copy.ciphertext.length !== ciphertext.length || ciphertext.some((b, i) => copy.ciphertext[i] !== b)) throw new Error('Admin-name maintenance readback mismatch.');
}

/** Normal-save connection under the dedicated club-display release. Original replacement
 * already invalidates old copies. Each refresh compares its saved original
 * atomically, so concurrent edits cannot attach stale copies to a new name.
 * Club discovery supplies current destinations, never reader grants. */
export async function refreshPrivateOwnClubNames(
  ctx: FeatureBackendContext,
  name: string,
  discoverClubs: () => Promise<readonly string[]>,
  assertSaveActive: () => void = () => {},
): Promise<void> {
  return refreshOwnClubNameCopies(ctx, name, discoverClubs, assertSaveActive);
}

type VerifiedOwnName = { name: string; ciphertext: Uint8Array };

/** A verified plaintext is reusable only against the identical, freshly
 * authorised original. Maintenance never treats a supplied name as proof. */
async function confirmOwnName(ctx: FeatureBackendContext, subject: string, original: Uint8Array,
  value: string, active: () => void, verified?: VerifiedOwnName): Promise<void> {
  const proof = verified ?? findVerifiedOwnName(ctx, subject, original);
  if (proof) {
    if (proof.name !== value || !matchingNameCiphertext(original, proof.ciphertext)) {
      throw new Error('Original private name changed.');
    }
    return;
  }
  const keys = await fetchPiiVetKeys(ctx, [subject], FIELD, { fresh: true, retainOwnKey: true, assertActive: active });
  active();
  const key = keys.get(subject);
  if (!key) throw new Error('Original private name unavailable.');
  const clear = IbeCiphertext.deserialize(original).decrypt(key);
  try {
    if (new TextDecoder('utf-8', { fatal: true }).decode(clear) !== value) throw new Error('Original private name changed.');
  } finally { clear.fill(0); }
}

async function refreshOwnClubNameCopies(
  ctx: FeatureBackendContext,
  name: string,
  discoverClubs: () => Promise<readonly string[]>,
  assertSaveActive: () => void,
  verified?: VerifiedOwnName,
): Promise<void> {
  // The universal release also prepares each current club copy when the
  // account owner saves their own name. A new club join without an existing
  // copy remains fail-closed until the owner-authorised refresh completes.
  if (!privateClubNameDisplaysEnabled() && !devClubNameReleaseTarget(ctx.target) &&
      !(import.meta.env.IGNITE_LIVE_SHARED_CLUB_NAMES === '1' && ctx.target.provider === 'icp')) return;
  if (privateProfileSearchRehearsalEnabled() && !isLoopbackRehearsalHost(ctx.target.host)) throw new Error('Private name maintenance requires a loopback rehearsal target.');
  const value = name.trim();
  if (!value || new TextEncoder().encode(value).length > 512) throw new Error('A display name of at most 512 bytes is required.');
  const identity = ctx.identity;
  const subject = canonicalPrincipal(identity.getPrincipal().toText());
  const target = JSON.stringify(ctx.target);
  const sessionActive = capturePrivateProfileSession();
  const active = () => {
    assertSaveActive();
    sessionActive();
    if (ctx.identity !== identity || identity.getPrincipal().toText() !== subject || JSON.stringify(ctx.target) !== target) throw new Error('Private name maintenance changed.');
  };
  active();
  const supplied = [...await discoverClubs()];
  active();
  if (supplied.length > 100 || supplied.some(club => typeof club !== 'string' || !club || club.length > 64 || club.includes('\u001f') || club.includes('/'))) throw new Error('Bounded exact club names required.');
  const clubs = [...new Set(supplied)];
  if (!clubs.length) return;
  const { actor } = await connectLivePiiAccessControl(ctx.target, identity);
  active();
  const originals = await unwrapCandid(actor.get_encrypted_pii_batch([subject], FIELD, 'profile_display', 'Verify own name maintenance'), 'Read original private name');
  active();
  const original = originals[0];
  if (originals.length !== 1 || !original || original.pii_id !== subject || original.field_id !== FIELD || original.master_key_id !== 'vetkey-ibe-v1') throw new Error('Exact original private name required.');
  const originalBytes = Uint8Array.from(original.ciphertext);
  if (!originalBytes.length || originalBytes.length > 4096) throw new Error('Bounded original private name required.');
  const confirmOriginal = () => confirmOwnName(ctx, subject, originalBytes, value, active, verified);
  if (versionedClubNameScope(ctx, clubs[0])) {
    await confirmOriginal();
    active();
    const results = await Promise.allSettled(clubs.map(async club => {
      const scope = versionedClubNameScope(ctx, club);
      if (!scope) throw new Error('Versioned club name scope changed.');
      await saveVersionedClubName(ctx, scope, originalBytes, value, active);
    }));
    active();
    const failure = results.find(result => result.status === 'rejected');
    if (failure?.status === 'rejected') throw failure.reason;
    return;
  }
  // Inspect saved copies FIRST. Re-encrypting a club name is randomized:
  // sending a new ciphertext for an already saved copy must be rejected by
  // the receiver's create-only rule. Skipping verified, existing copies also
  // avoids an unnecessary paid person-key derivation on returning sign-ins.
  // These are authenticated owner-only reads, NOT a bulk roster disclosure.
  const current = new Map<string, Uint8Array>();
  const missing: string[] = [];
  // One club refusing (moved group, removed membership, transient network)
  // must never stop the person's OTHER clubs from receiving their name copy.
  // Session/identity changes still abort everything via active().
  const failedClubs = new Map<string, unknown>();
  const perClub = async (club: string, run: () => Promise<void>) => {
    try { await run(); } catch (error) { active(); failedClubs.set(club, error); }
  };
  // A dropped connection or slow reply must not leave a club without the
  // name until some later pass: retry the SAME request in place. Reads are
  // side-effect free and the create-only write accepts identical bytes, so
  // repeating it can never attach a different name.
  const steady = async <T,>(op: () => Promise<T>): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      try { return await op(); } catch (error) {
        active();
        const message = error instanceof Error ? error.message : String(error);
        if (attempt >= OWN_CLUB_NAME_IN_PLACE_RETRY_MS.length || PERMANENT_CLUB_NAME_REFUSAL.test(message)) throw error;
        await new Promise(resolve => setTimeout(resolve, OWN_CLUB_NAME_IN_PLACE_RETRY_MS[attempt]));
        active();
      }
    }
  };
  let cursor = 0;
  const checkCopy = async () => {
    while (cursor < clubs.length) {
      const club = clubs[cursor++];
      active();
      await perClub(club, async () => {
        const result = await steady(() => unwrapCandid(
          actor.read_private_club_name_lifecycle(identity.getPrincipal(), club, [originalBytes]),
          'Check own encrypted club-name copy',
        ));
        active();
        if (result.length > 1) throw new Error('Unexpected club-name copy count.');
        const row = result[0];
        if (!row) {
          missing.push(club);
          return;
        }
        const ciphertext = Uint8Array.from(row.ciphertext);
        if (row.pii_id !== subject || row.field_id !== FIELD ||
          row.master_key_id !== `${CLUB_NAME_SCHEME_PREFIX}${club}` ||
          ciphertext.length === 0 || ciphertext.length > 4096) {
          throw new Error('Own club-name copy binding changed.');
        }
        current.set(club, ciphertext);
      });
    }
  };
  const finish = () => {
    if (failedClubs.size) {
      const first = [...failedClubs.values()][0];
      throw new Error(`Club name copy not saved for ${failedClubs.size} of ${clubs.length} club(s): ${first instanceof Error ? first.message : String(first)}`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, clubs.length) }, () => checkCopy()));
  active();
  // Zero new encryption, zero writes and zero fresh paid vetKD derivations
  // when all clubs already have a correctly bound encrypted name copy.
  if (missing.length === 0) return finish();
  // The original must decrypt to the exact owner-supplied name BEFORE
  // creating any missing copies. A saved copy is never a reason to infer
  // plaintext or forge a personal key for someone else.
  await confirmOriginal();
  let nextMissing = 0;
  const fillCopy = async () => {
    while (nextMissing < missing.length) {
      const club = missing[nextMissing++];
      active();
      await perClub(club, async () => {
        const ciphertext = await encryptPiiText(ctx, clubNamePiiId(club), FIELD, value);
        active();
        // Create-only writes pin the same original bytes. A transient
        // refusal in one club can retry without delaying the other copies.
        await steady(() => unwrapCandid(actor.refresh_private_club_name_lifecycle(identity.getPrincipal(), club, originalBytes, ciphertext), 'Refresh private club name'));
        active();
        current.set(club, ciphertext);
      });
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, missing.length) }, () => fillCopy()));
  // Verify both pre-existing and newly written copies still match the
  // exact expected bytes. Do not expose private names or keys in errors.
  for (const club of clubs) {
    if (failedClubs.has(club)) continue;
    active();
    await perClub(club, async () => {
      const result = await unwrapCandid(actor.read_private_club_name_lifecycle(identity.getPrincipal(), club, [originalBytes]), 'Verify refreshed private name');
      active();
      const row = result[0];
      const ciphertext = current.get(club);
      if (result.length !== 1 || !row || !ciphertext || row.pii_id !== subject ||
        row.field_id !== FIELD || row.master_key_id !== `${CLUB_NAME_SCHEME_PREFIX}${club}` ||
        row.ciphertext.length !== ciphertext.length ||
        ciphertext.some((b, i) => row.ciphertext[i] !== b)) {
        throw new Error('Private name maintenance readback mismatch.');
      }
    });
  }
  finish();
}

async function readNames(ctx: FeatureBackendContext, subjects: string[], field = FIELD, active: () => void = () => {}, audience?: PrivateProfileAudience, retainOwnKey = false, phase: (value: 'ciphertext' | 'vetkey' | 'decrypt' | 'confirm') => void = () => {}, onNameError?: (subject: string, error: unknown) => void, onOwnFallback?: (name: VerifiedOwnName) => void, retrySharedCopy = true): Promise<Map<string, string>> {
  active();
  const v2Scope = audience?.kind === 'club' && field === FIELD ? versionedClubNameScope(ctx, audience.resource) : undefined;
  // The versioned reader independently authorizes the whole requested club
  // batch and only returns copies that match their current originals.
  const out = v2Scope && audience && v2Scope.authority.toText() === audience.authority.toText()
    ? await readVersionedClubNames(ctx, subjects, audience, active) : new Map<string, string>();
  active();
  const missing = subjects.filter(subject => !out.has(subject));
  if (!missing.length) return out;

  const { actor } = await connectLivePiiAccessControl(ctx.target, ctx.identity);
  active();
  if (audience?.kind === 'app_admin') prewarmPiiVerificationKey(ctx);
  const rows = await unwrapCandid(
    audience ? actor.get_private_profile_names_batch(missing, audience) : actor.get_encrypted_pii_batch(missing, field, "profile_display", "Read authorized personal details"),
    "Read private display names",
  );
  active();
  const wanted = new Set(missing);
  if (rows.some(row => row.field_id !== field || !wanted.has(row.pii_id)) || new Set(rows.map(row => row.pii_id)).size !== rows.length) throw new Error("Invalid private profile response.");
  if (!rows.length) return out;
  if (audience && rows.length !== missing.length) throw new Error('Private-name audience did not authorize every candidate.');
  const fallbackCache = rows.some(row => row.master_key_id === 'vetkey-ibe-v1')
    ? clubFallbackCache(ctx, audience, field) : undefined;
  const validRows = rows.filter(row => {
    if (row.master_key_id !== 'vetkey-ibe-v1') return true;
    // Own-name proof can serve a roster only after this exact club read has
    // authorised and returned the same original ciphertext.
    const own = field === FIELD && (fallbackCache || (!audience && retainOwnKey))
      ? findVerifiedOwnName(ctx, row.pii_id, row.ciphertext) : undefined;
    const name = own?.name ?? fallbackCache?.read(row.pii_id, row.ciphertext);
    if (!name) return true;
    if (onOwnFallback && row.pii_id === ctx.identity.getPrincipal().toText()) {
      onOwnFallback({ name, ciphertext: Uint8Array.from(row.ciphertext) });
    }
    out.set(row.pii_id, name);
    return false;
  });
  if (!validRows.length) return out;
  const clubRows = validRows.filter(row => row.master_key_id?.startsWith('vetkey-club-names-'));
  if (clubRows.length && (!audience || audience.kind !== 'club' || field !== FIELD || clubRows.some(row => row.master_key_id !== `${CLUB_NAME_SCHEME_PREFIX}${audience.resource}`))) throw new Error('Invalid club name key scope.');
  const adminRows = validRows.filter(row => row.master_key_id?.startsWith(APP_ADMIN_NAME_SCHEME_PREFIX));
  const adminGeneration = adminRows.length ? appAdminNameGeneration(adminRows[0].master_key_id) : null;
  if (adminRows.length && (!audience || audience.kind !== 'app_admin' || field !== FIELD || !adminGeneration || adminRows.some(row => appAdminNameGeneration(row.master_key_id) !== adminGeneration))) throw new Error('Invalid app-admin name key scope.');
  const individualRows = validRows.filter(row => !clubRows.includes(row) && !adminRows.includes(row));
  if (audience?.kind === 'app_admin') console.info('[admin-names] authorized name batch', {
    sharedCopies: adminRows.length, personalFallbacks: individualRows.length,
  });
  // A team has no independently derived member-name key after cutover.
  if (clubNameDisplaysActive(ctx.target) && audience?.kind === 'team') {
    throw new Error('Team member names must be read under their owning club key.');
  }
  // Prefer one shared key per club. If an existing member has not yet
  // received a club copy, the server may return their original display-name
  // ciphertext after the SAME exact club authorization; unlock that name
  // with its original display-name key instead of showing Unknown User.
  // Team audiences still require their owning club, and no other field or
  // relationship receives this fallback.
  if (individualRows.length || clubRows.length || adminRows.length) phase('vetkey');
  const partialAdmin = audience?.kind === 'app_admin' && !!onNameError;
  const keyRead = async <T>(ids: string[], label: string, read: (guard: () => void) => Promise<T>, timeoutMs: number): Promise<T | undefined> => {
    if (!partialAdmin) return read(active);
    let retired = false;
    const guard = () => {
      if (retired) throw new Error(`${label} read retired.`);
      active();
    };
    try {
      // A missing personal copy must not strand current shared names. A held
      // task is retired before it can decrypt/cache a late reply.
      return await boundedAuthorityCheck(() => read(guard), `${label} stage timed out.`, timeoutMs);
    } catch (error) {
      active();
      ids.forEach(id => onNameError?.(id, error));
      return undefined;
    } finally { retired = true; }
  };
  // Independent shared and personal requests overlap; a refused fallback
  // never discards an already authorized shared copy in partial admin mode.
  const individualIds = individualRows.map(row => row.pii_id);
  const readIndividual = (ids: string[], guard: () => void) => fetchPiiVetKeys(ctx, ids, field, {
    fresh: true, assertActive: guard,
    ...(audience ? { audience } : {}), ...(retainOwnKey && !audience ? { retainOwnKey: true } : {}),
  });
  const individualKeyRead = !individualIds.length ? undefined
    : fallbackCache && individualRows.every(row => row.master_key_id === 'vetkey-ibe-v1')
      ? fallbackCache.fetchKeys(individualIds, readIndividual)
      : keyRead(individualIds, 'Personal-name fallback', guard => readIndividual(individualIds, guard), 20_000);
  const [individualKeys, clubKey, adminKey] = await Promise.all([
    individualKeyRead?.catch(async error => {
      // Owner repair can publish a shared copy while a roster is loading.
      // Re-select these rows through fresh club authorisation before retrying
      // a personal key. Preserve names resolved by the original shared batch.
      if (!retrySharedCopy || audience?.kind !== 'club' ||
          !String(error).includes('Existing club name copy requires shared-key relay')) throw error;
      active();
      const replaced = await readNames(ctx, individualIds, field, active, audience, retainOwnKey, phase, onNameError, onOwnFallback, false);
      active();
      for (const [id, name] of replaced) out.set(id, name);
      return new Map<string, VetKey>();
    }),
    clubRows.length && audience
      ? fetchClubNameVetKey(ctx, clubRows.map(row => row.pii_id), audience, active)
      : undefined,
    adminRows.length && audience && adminGeneration
      ? keyRead(adminRows.map(row => row.pii_id), 'Shared admin-name key', guard => fetchAppAdminNameVetKey(ctx, adminRows.map(row => row.pii_id), audience, guard, adminGeneration), 120_000)
      : undefined,
  ]);
  const keys = individualKeys ?? new Map();
  if (!partialAdmin && audience && !validRows.every(row => out.has(row.pii_id) || keys.has(row.pii_id) ||
      (clubKey && clubRows.includes(row)) || (adminKey && adminRows.includes(row)))) throw new Error('Private-name keys were not authorized.');
  active();
  phase('decrypt');
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (const row of validRows) {
    const key = clubRows.includes(row) ? clubKey : adminRows.includes(row) ? adminKey?.key : keys.get(row.pii_id);
    if (!key) continue;
    try {
      const name = decoder.decode(IbeCiphertext.deserialize(Uint8Array.from(row.ciphertext)).decrypt(key));
      out.set(row.pii_id, name);
      if (row.master_key_id === 'vetkey-ibe-v1') {
        fallbackCache?.save(row.pii_id, row.ciphertext, name);
        if (onOwnFallback && row.pii_id === ctx.identity.getPrincipal().toText()) {
          onOwnFallback({ name, ciphertext: Uint8Array.from(row.ciphertext) });
        }
      }
    } catch {
      // A malformed/wrong-key record is never displayed as ciphertext or a ref.
    }
  }
  // Paul 2026-11-17: removal must be prompt, not immediate. The ciphertext
  // read and key derivation above are each membership-checked by the server,
  // so we no longer pay for a second full re-read after decryption; a removed
  // member loses names on their next unlock.
  return out;
}

async function boundedRead(ctx: FeatureBackendContext, subjects: string[], active: () => void, audience?: PrivateProfileAudience, onStep?: (step: 'ciphertext' | 'vetkey' | 'decrypt' | 'confirm') => void, onNameError?: (subject: string, error: unknown) => void, onOwnFallback?: (name: VerifiedOwnName) => void): Promise<Map<string, string>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retired = false;
  let phase: 'ciphertext' | 'vetkey' | 'decrypt' | 'confirm' = 'ciphertext';
  const guard = () => {
    if (retired) throw new Error("Private profile read retired.");
    active();
  };
  try {
    return await Promise.race([
      readNames(ctx, subjects, FIELD, guard, audience, false, next => { if (!retired) { phase = next; onStep?.(next); } }, onNameError, onOwnFallback),
      new Promise<Map<string, string>>((resolve, reject) => {
        // Cross-group team names require PII -> Identity -> Club double
        // verification and a fresh vetKey. A timed-out *pinned DEV team*
        // audience must report TIMEOUT rather than silently appearing as an
        // unverified empty name set; never disclose ciphertext or IDs.
        // Keep other routes' existing deadlines and neutral failure behavior.
        const sharedClubName = clubNameDisplaysActive(ctx.target) && audience?.kind === 'club';
        const devTeam = audience?.kind === 'team' &&
          ctx.target.canisterIds.identity_access === 'mq2sj-fiaaa-aaaal-qxlqa-cai';
        const crossGroupDevName = devTeam || sharedClubName || audience?.kind === 'app_admin';
        timer = setTimeout(() => {
          retired = true;
          if (crossGroupDevName) reject(new Error(`Private team-name ${phase} timed out.`));
          else resolve(new Map());
        }, crossGroupDevName ? SCOPED_NAME_READ_TIMEOUT_MS : READ_TIMEOUT_MS);
      }),
    ]);
  } catch (error) {
    if (audience) throw error;
    return new Map();
  } finally {
    retired = true;
    clearTimeout(timer);
  }
}

async function boundedAuthorityCheck<T>(read: () => Promise<T>, timeoutLabel = 'Private profile authority check timed out.', timeoutMs = READ_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(timeoutLabel)), timeoutMs); }),
    ]);
  } finally { clearTimeout(timer); }
}

/** Display enrichment and owner-only repair of a missing club copy. No grants
 * or guessed group searches. Legacy names take the zero-network path unchanged.
 * Foreign authorities require the explicit rehearsal resolver; existing readers
 * never scan groups or use the reference itself as location authorization. */
export async function hydratePrivateProfileNames<T extends { display_name: string | null; principal?: Principal }>(
  ctx: FeatureBackendContext,
  profiles: readonly T[],
  options: { signal?: AbortSignal; resolveAuthority?: PrivateProfileAuthorityResolver; audience?: PrivateProfileAudience; partialNames?: boolean; onStep?: (step: import('@/lib/nameUnlockProgress').NameUnlockStep) => void } = {},
): Promise<Array<Omit<T, "display_name"> & { display_name: string | null; name_error?: string }>> {
  // Retain the exact rows whose references were authorized. A caller changing
  // its array during an await must not attach a retained name to another row.
  profiles = profiles.map(profile => ({ ...profile }));
  options = { ...options, ...(options.audience ? { audience: { ...options.audience } } : {}) };
  let retired = false;
  const sessionActive = capturePrivateProfileSession();
  const identity = ctx.identity;
  const principal = identity.getPrincipal().toText();
  const target = JSON.stringify(ctx.target);
  const active = () => {
    sessionActive();
    if (retired || options.signal?.aborted || ctx.identity !== identity || identity.getPrincipal().toText() !== principal || JSON.stringify(ctx.target) !== target) {
      throw new Error("Private profile read cancelled or changed.");
    }
  };
  active();
  const references = profiles.map(profile => {
    if (!profile.display_name?.startsWith("pii-display-name:")) return undefined;
    if (!profile.display_name.startsWith(PREFIX)) return null;
    const ref = parseReference(profile.display_name);
    // A server profile may not display somebody else's private reference.
    if (ref && profile.principal && profile.principal.toText() !== ref.subject) return null;
    return ref;
  });
  const byAuthority = new Map<string, Set<string>>();
  for (const ref of references) {
    if (!ref || (!options.resolveAuthority && ref.authority !== ctx.target.canisterIds.pii_access_control)) continue;
    const subjects = byAuthority.get(ref.authority) ?? new Set<string>();
    subjects.add(ref.subject);
    byAuthority.set(ref.authority, subjects);
  }
  const names = new Map<string, Map<string, string>>();
  // Partial mode (team rosters): one original source failing, or one person
  // without a club copy, must not blank everybody else. Each unnamed person
  // carries a diagnostic instead of a silent placeholder.
  const partial = Boolean(options.audience && options.partialNames);
  const failures = new Map<string, unknown>();
  const subjectFailures = new Map<string, unknown>();
  // Cross-group routes (pinned DEV team, or the club-key release) do several
  // consensus checks across groups; 6s is too short for a cold route.
  const devTeam = (options.audience?.kind === 'team' &&
    ctx.target.canisterIds.identity_access === 'mq2sj-fiaaa-aaaal-qxlqa-cai')
    || (options.audience?.kind === 'club' && clubNameDisplaysActive(ctx.target))
    || options.audience?.kind === 'app_admin';
  const batchSize = options.audience ? 25 : BATCH_SIZE;
  const jobs = [...byAuthority].flatMap(([authority, ids]) => {
    const subjects = [...ids];
    return Array.from({ length: Math.ceil(subjects.length / batchSize) }, (_, index) => ({ authority, subjects: subjects.slice(index * batchSize, (index + 1) * batchSize) }));
  });
  // A global four-request ceiling, not four requests per group. Original-key
  // routes are checked again after all encryption/service awaits.
  const leases = new Map<string, Promise<Awaited<ReturnType<PrivateProfileAuthorityResolver>>>>();
  const routeGuards = new Map<string, () => void>();
  const ownerFallbacks = new Map<string, { route: FeatureBackendContext; club: string; verified: VerifiedOwnName }>();
  const readJob = async ({ authority, subjects }: typeof jobs[number]) => {
    try {
      active();
      let pendingLease = leases.get(authority);
      if (!pendingLease) {
        const resolve = options.resolveAuthority;
        pendingLease = (async () => {
          options.onStep?.('route');
          const lease = resolve ? await boundedAuthorityCheck(() => resolve(authority),
            devTeam ? 'Private team-name route opening timed out.' : undefined, devTeam ? 20_000 : undefined) : { context: ctx, confirm: async () => {} };
          active();
          if (lease.context.identity !== identity || lease.context.target.host !== ctx.target.host || lease.context.target.networkKind !== ctx.target.networkKind || lease.context.target.canisterIds.pii_access_control !== authority) throw new Error("Invalid original private profile route.");
          const routeTarget = JSON.stringify(lease.context.target);
          routeGuards.set(authority, () => {
            active();
            if (lease.context.identity !== identity || JSON.stringify(lease.context.target) !== routeTarget) throw new Error("Original private profile route changed.");
          });
          return lease;
        })();
        leases.set(authority, pendingLease);
      }
      const lease = await pendingLease;
      const route = lease.context;
      const routeActive = () => {
        active();
        routeGuards.get(authority)?.();
      };
      options.onStep?.('ciphertext');
      const audience = options.audience;
      const onOwnFallback = audience?.kind === 'club' && route.target.networkKind === 'cloud_engine' && opencloudEnvironment() !== null &&
        devClubNameReleaseTarget(route.target) && audience.authority.toText() === route.target.canisterIds.club_domain &&
        !versionedClubNameScope(route, audience.resource)
        ? (verified: VerifiedOwnName) => ownerFallbacks.set(authority, { route, club: audience.resource, verified })
        : undefined;
      let part: Map<string, string>;
      try {
        part = await boundedRead(route, subjects, routeActive, options.audience, options.onStep,
          partial && options.audience?.kind === 'app_admin'
            ? (subject, error) => { active(); subjectFailures.set(`${authority}\u0000${subject}`, error); }
            : undefined, onOwnFallback);
      } catch (error) {
        // Partial mode: the server refuses a whole batch when any one subject
        // fails (e.g. a moved or unfinished account). Re-ask for each person
        // separately so one refusal cannot blank everybody else. Each retry is
        // still fully authorized server-side; nothing is widened.
        if (!partial || subjects.length < 2) throw error;
        part = new Map<string, string>();
        for (let start = 0; start < subjects.length; start += 4) {
          await Promise.all(subjects.slice(start, start + 4).map(async subject => {
            try {
              const one = await boundedRead(route, [subject], routeActive, options.audience, options.onStep, undefined, onOwnFallback);
              const name = one.get(subject);
              if (name) part.set(subject, name);
            } catch (single) {
              subjectFailures.set(`${authority}\u0000${subject}`, single);
            }
          }));
          active();
        }
      }
      if (options.audience && !partial && part.size !== subjects.length) throw new Error('Private-name audience is incomplete or unavailable.');
      active();
      const group = names.get(authority) ?? new Map<string, string>();
      for (const [id, name] of part) group.set(id, name);
      names.set(authority, group);
    } catch (error) {
      if (partial) { failures.set(authority, error); names.delete(authority); return; }
      if (options.audience) throw error; /* Display-only reads remain neutral. */
    }
  };
  try {
    for (let start = 0; start < jobs.length; start += 4) await Promise.all(jobs.slice(start, start + 4).map(readJob));
    await Promise.all([...leases].map(async ([authority, pendingLease]) => {
      try {
        const lease = await pendingLease;
        active(); routeGuards.get(authority)?.();
        options.onStep?.('closing');
        await boundedAuthorityCheck(lease.confirm,
          devTeam ? 'Private team-name route closing timed out.' : undefined, devTeam ? 20_000 : undefined);
        active(); routeGuards.get(authority)?.();
      } catch (error) {
        if (partial) failures.set(authority, error);
        else if (options.audience) throw error;
        names.delete(authority);
      }
    }));
  } catch (error) {
    // A refused parallel batch retires sibling work before its late reply can
    // start fresh key derivations or contribute to a replacement request.
    retired = true;
    names.clear();
    throw error;
  }
  active();
  if (!partial && options.audience && references.some(ref => ref === null || (ref && !names.get(ref.authority)?.has(ref.subject)))) {
    throw new Error('Private-name authority is unverified or unavailable.');
  }
  for (const [authority, repair] of ownerFallbacks) {
    if (names.get(authority)?.get(principal) === repair.verified.name) {
      queueOwnRosterNameCopy(repair.route, repair.club, repair.verified);
    }
  }
  if (partial) {
    return profiles.map((profile, index) => {
      const ref = references[index];
      if (ref === undefined) return profile;
      const name = ref ? names.get(ref.authority)?.get(ref.subject) : undefined;
      if (name) return { ...profile, display_name: name };
      const failure = ref ? (failures.get(ref.authority) ?? subjectFailures.get(`${ref.authority}\u0000${ref.subject}`)) : undefined;
      const name_error = ref === null ? 'Private-name reference does not match this member.'
        : failure !== undefined ? (failure instanceof Error ? failure.message : String(failure))
        : NAME_NOT_SHARED_YET;
      return { ...profile, display_name: null, name_error };
    });
  }
  return profiles.map((profile, index) => {
    const ref = references[index];
    if (ref === undefined) return profile;
    const name = ref ? names.get(ref.authority)?.get(ref.subject) : undefined;
    return { ...profile, display_name: name ?? null };
  });
}
// A roster read can repair only the signed-in member's own missing copy.
// The repair uses the exact already-decrypted original, checks current
// membership through the existing owner discovery path, and writes via
// the original PII canister's create-only, original-byte-bound endpoint.
let pendingRosterNameCopies = new WeakMap<FeatureBackendContext['identity'], Set<string>>();
onPrivateProfileSessionRetired(() => { pendingRosterNameCopies = new WeakMap(); });

function queueOwnRosterNameCopy(ctx: FeatureBackendContext, club: string, verified: VerifiedOwnName): void {
  const session = capturePrivateProfileSession();
  let pending = pendingRosterNameCopies.get(ctx.identity);
  if (!pending) {
    pending = new Set();
    pendingRosterNameCopies.set(ctx.identity, pending);
  }
  const slot = JSON.stringify([ctx.target.host, ctx.target.canisterIds.pii_access_control, club]);
  if (pending.has(slot)) return;
  const copies = pending;
  copies.add(slot);
  void refreshOwnClubNameCopies(ctx, verified.name, async () => {
    const clubs = await discoverOwnNameClubs(ctx);
    return clubs.includes(club) ? [club] : [];
  }, session, verified).catch(() => {
    // Keep the displayed name and let the ordinary owner repair retry.
  }).finally(() => { copies.delete(slot); });
}

async function discoverOwnNameClubs(ctx: FeatureBackendContext): Promise<string[]> {
  const [{ getLiveMyRoleGrants }, { grantClubId }] = await Promise.all([
    import('./features/membership'), import('./crossGroupClubs'),
  ]);
  const grants = (await getLiveMyRoleGrants(ctx)) as unknown as Parameters<typeof grantClubId>[0][];
  return [...new Set(grants.map(grantClubId).filter((club): club is string => !!club))];
}

const ownAdminNameBackfills = new Map<string, ReturnType<typeof setTimeout>>();
onPrivateProfileSessionRetired(() => {
  for (const timer of ownAdminNameBackfills.values()) clearTimeout(timer);
  ownAdminNameBackfills.clear();
});
/** In-flight passes; `rerun` records a request (e.g. a club join) that arrived
 * after discovery began, so it is never dropped. */
const ownClubNameBackfills = new Map<string, { started: boolean; rerun: boolean; name: string; verified?: VerifiedOwnName }>();
/** In-place repeats of one owner request when the network drops it. */
export const OWN_CLUB_NAME_IN_PLACE_RETRY_MS = [750, 2500, 6000] as const;
/** Server refusals that repeating the identical request cannot change. */
const PERMANENT_CLUB_NAME_REFUSAL = /never overwrite|Original name changed|Name owner required|released name target|not released|moved|forbidden|denied|not a member|fenced|Bounded|binding changed|copy count|lifecycle lock|cancelled|changed\./i;

/** Existing OpenCloud accounts need no manual name re-entry: after their own
 * original name unlocks, create the shared admin copy once in the background. */
function scheduleOwnAdminNameBackfill(ctx: FeatureBackendContext, caller: string, name: string, verified?: VerifiedOwnName): void {
  if (ctx.target.networkKind !== 'cloud_engine') return;
  const slot = ownNameRoute(ctx);
  const active = capturePrivateProfileSession();
  const prior = ownAdminNameBackfills.get(slot);
  if (prior !== undefined) clearTimeout(prior);
  const timer = setTimeout(() => {
    if (ownAdminNameBackfills.get(slot) !== timer) return;
    void Promise.resolve().then(() => {
      active();
      if (ctx.identity.getPrincipal().toText() !== caller || ownNameRoute(ctx) !== slot) return;
      return refreshPrivateOwnAdminName(ctx, name, active, verified);
    }).catch(error => {
      console.warn('[profile] app-admin name backfill skipped', error);
    }).finally(() => {
      if (ownAdminNameBackfills.get(slot) === timer) ownAdminNameBackfills.delete(slot);
    });
  }, 1500);
  ownAdminNameBackfills.set(slot, timer);
}

/** Last-resort schedule if a whole pass still fails after in-place repeats
 * (for example the phone was offline). Cheap when nothing is missing. */
export const OWN_CLUB_NAME_RETRY_MS = [30_000, 120_000, 600_000] as const;
/** Returning to the app re-checks copies at most this often. */
export const OWN_CLUB_NAME_RESUME_RECHECK_MS = 15 * 60_000;
let lastOwnClubBackfill: { ctx: FeatureBackendContext; caller: string; name: string; at: number; verified?: VerifiedOwnName } | undefined;
const ownClubRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();
let ownClubHooksBound = false;

function ownClubNameBackfillEnabled(ctx: FeatureBackendContext): boolean {
  return privateClubNameDisplaysEnabled() || devClubNameReleaseTarget(ctx.target) ||
    (import.meta.env.IGNITE_LIVE_SHARED_CLUB_NAMES === '1' && ctx.target.provider === 'icp');
}

function bindOwnClubNameHooks(): void {
  if (ownClubHooksBound) return;
  ownClubHooksBound = true;
  onPrivateProfileSessionRetired(() => {
    lastOwnClubBackfill = undefined;
    ownClubNameBackfills.clear();
    for (const timer of ownClubRetryTimers.values()) clearTimeout(timer);
    ownClubRetryTimers.clear();
  });
  // Joining a club (invite, join link, new club) must share the person's
  // name with that club without needing another sign-in.
  void import('./roleGrantsMemo').then(({ onRoleGrantsChanged }) => {
    // Every change is honoured: a pass already running picks it up as a
    // follow-up pass instead of being skipped.
    onRoleGrantsChanged(() => {
      const last = lastOwnClubBackfill;
      if (!last) return;
      runOwnClubNameBackfill(last.ctx, last.caller, last.name, 0, last.verified ? 0 : 250, last.verified);
    });
  }).catch(() => {});
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      const last = lastOwnClubBackfill;
      if (document.visibilityState !== 'visible' || !last) return;
      if (Date.now() - last.at < OWN_CLUB_NAME_RESUME_RECHECK_MS) return;
      runOwnClubNameBackfill(last.ctx, last.caller, last.name, 0, 1500, last.verified);
    });
  }
}

function runOwnClubNameBackfill(ctx: FeatureBackendContext, caller: string, name: string, attempt: number, delayMs: number, verified?: VerifiedOwnName): void {
  // In-flight rather than permanent account suppression: a later sign-in may
  // include a newly joined club. Source-qualified identity prevents Group 1
  // and Group 2 sessions from suppressing one another.
  const slot = `${ctx.target.host}|${ctx.target.canisterIds.pii_access_control}|${caller}`;
  lastOwnClubBackfill = { ctx, caller, name, verified, at: Date.now() };
  const inFlight = ownClubNameBackfills.get(slot);
  if (inFlight) {
    if (inFlight.started) inFlight.rerun = true;
    else {
      inFlight.verified = verified ?? (inFlight.name === name ? inFlight.verified : undefined);
      inFlight.name = name;
    }
    return;
  }
  const pendingRetry = ownClubRetryTimers.get(slot);
  if (pendingRetry) { clearTimeout(pendingRetry); ownClubRetryTimers.delete(slot); }
  const pass = { started: false, rerun: false, name, verified };
  ownClubNameBackfills.set(slot, pass);
  const sessionActive = capturePrivateProfileSession();
  setTimeout(() => {
    if (ownClubNameBackfills.get(slot) !== pass) return;
    pass.started = true;
    void refreshOwnClubNameCopies(ctx, pass.name, () => discoverOwnNameClubs(ctx), sessionActive, pass.verified).catch(error => {
      console.warn('[profile] club name backfill skipped', error);
      // A changed sign-in never retries; the new session schedules its own.
      try { sessionActive(); } catch { return; }
      if (ctx.identity.getPrincipal().toText() !== caller) return;
      const wait = OWN_CLUB_NAME_RETRY_MS[attempt];
      if (wait === undefined) return;
      const timer = setTimeout(() => {
        ownClubRetryTimers.delete(slot);
        // A retry still compares the freshly authorised original to the
        // verified bytes. A changed original waits for the next owner read.
        runOwnClubNameBackfill(ctx, caller, pass.name, attempt + 1, 0, pass.verified);
      }, wait);
      ownClubRetryTimers.set(slot, timer);
    }).finally(() => {
      if (ownClubNameBackfills.get(slot) !== pass) return;
      ownClubNameBackfills.delete(slot);
      if (!pass.rerun) return;
      try { sessionActive(); } catch { return; }
      const last = lastOwnClubBackfill;
      if (last && last.caller === caller) runOwnClubNameBackfill(last.ctx, last.caller, last.name, 0, 0, last.verified);
    });
  }, delayMs);
}

/** Best-effort: copy the caller's own unlocked name to every club they belong
 * to, retrying failed passes, and again after joining a club or returning to
 * the app. Copies that already exist cost reads only. Never blocks or throws. */
export function schedulePrivateOwnClubNameBackfill(ctx: FeatureBackendContext, caller: string, name: string): void {
  scheduleOwnClubNameCopyPass(ctx, caller, name);
}

function scheduleOwnClubNameCopyPass(ctx: FeatureBackendContext, caller: string, name: string, verified?: VerifiedOwnName): void {
  if (!ownClubNameBackfillEnabled(ctx)) return;
  bindOwnClubNameHooks();
  const saved = verifiedOwnNames.get(ctx.identity);
  const current = verified ?? (saved?.route === ownNameRoute(ctx) && saved.verified.name === name ? saved.verified : undefined);
  runOwnClubNameBackfill(ctx, caller, name, 0, current ? 0 : 500, current);
}
