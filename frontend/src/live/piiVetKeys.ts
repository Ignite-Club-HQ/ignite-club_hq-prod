import {
  DerivedPublicKey,
  EncryptedVetKey,
  IbeCiphertext,
  IbeIdentity,
  IbeSeed,
  TransportSecretKey,
  VetKey,
} from "@icp-sdk/vetkeys";
import { connectLivePiiAccessControl } from "./domains";
import type { FeatureBackendContext } from "./featureRouter";
import type { PrivateProfileAudience } from './privateProfileAudience';
import { unwrapCandid } from "./features/candid";
import { readSharedVetKeyMaterialsConcurrently } from "./sharedVetKeyReadParallel";
import { clearDeviceCachedPhotos, forgetStoredClubKey, loadAuthorizedDevicePiiKey, loadStoredClubKey, storeAuthorizedDevicePiiKey, storeClubKey } from "./deviceMediaCache";
import { usesProtectedPiiDeviceCache } from './protectedPiiDeviceCache';
import { prodVetKeyRecoveryEnabled } from './opencloudEnvironment';
import { devNativeVetKeyCacheEnabled, devNativeVetKeySlot, readVerifiedNativeVetKey, type NativeVetKeySlot } from './devNativeVetKeyCache';
import { devPiiRecovery } from './devPiiRecovery';
import { capturePrivateProfileSession, onPrivateProfileSessionRetired, PRIVATE_PROFILE_DISPLAY_LIFETIME_MS } from './privateProfileSession';

/**
 * Client-side vetKeys (IBE) cryptography for pii_access_control.
 *
 * The canister holds no key material: writers encrypt offline under the
 * canister's IBE public key (fetched once per canister, also derivable
 * offline from the subnet master key), readers fetch their vetKey through
 * the canister's authorization-gated relay and decrypt locally. All
 * cryptography happens here — the Motoko side only relays encrypted keys.
 *
 * The IBE identity for a record is `pii_id ++ "\u001F" ++ field_id` (unit
 * separator); it must stay byte-identical with ibeIdentity in
 * backend/pii_access_control/src/main.mo.
 *
 * Ordinary record reads retain vetKeys on device for 30 days and in memory
 * for the session; fresh verification and other-person audience reads do not.
 * Own-name reads may explicitly opt in with retainOwnKey. Each derivation is a paid
 * vetkd_derive_key call on the canister. In-memory caches are cleared on
 * sign-out via clearPiiVetKeyCache; device key copies survive so the next
 * sign-in opens without re-deriving, and stay removable through the explicit
 * "remove saved copies" action (clearStoredDeviceKeys).
 */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function readDeviceKey(canister: string, principal: string, slot: string) {
  return usesProtectedPiiDeviceCache(canister) ? loadAuthorizedDevicePiiKey(canister, principal, slot) : loadStoredClubKey(canister, principal, slot);
}

function saveDeviceKey(canister: string, principal: string, slot: string, key: VetKey) {
  const bytes = key.serialize();
  if (usesProtectedPiiDeviceCache(canister)) {
    void storeAuthorizedDevicePiiKey(canister, principal, slot, bytes).finally(() => bytes.fill(0));
  } else storeClubKey(canister, principal, slot, bytes);
}

/** IBE identity bytes for a record. Mirrors ibeIdentity in main.mo. */
export function piiIbeIdentity(piiId: string, fieldId: string): Uint8Array {
  return textEncoder.encode(`${piiId}${fieldId}`);
}

/** Canister relay caps a vetKey batch at 25 (each derivation costs cycles). */
const VETKEY_BATCH_SIZE = 25;

let verificationKeyCache: { canisterId: string; key: DerivedPublicKey } | null = null;
const vetKeyCache = new Map<string, VetKey>();
type PendingPiiKeyBatch = Promise<{
  verificationKey: DerivedPublicKey;
  transport: TransportSecretKey;
  keys: (Uint8Array | number[])[][];
}>;
let pendingRetainedPiiKeys = new WeakMap<FeatureBackendContext['identity'], Map<string, PendingPiiKeyBatch>>();
let piiKeyGeneration = 0;

/** Drops all in-session key material and cached photo bytes — call on
 * sign-out / identity switch. Device key copies keep their 30-day life so a
 * returning sign-in does not re-derive them; clearStoredDeviceKeys removes
 * those copies explicitly. */
export function clearPiiVetKeyCache(): void {
  piiKeyGeneration++;
  verificationKeyCache = null;
  vetKeyCache.clear();
  pendingRetainedPiiKeys = new WeakMap();
  clubNameKeyCache.clear();
  appAdminNameKeyCache.clear();
  clubMediaKeyCache.clear();
  sharedKeyCache.clear();
  clubMediaLockSupported.clear();
  void import("./mediaDecrypt").then(m => m.clearIcpPhotoResolutionCache());
  void clearDeviceCachedPhotos();
}

// ==================== Per-club photo key ====================

/** Field id of media blobs — must equal MEDIA_BLOB_PII_FIELD. */
const CLUB_MEDIA_FIELD = "blob";
const clubMediaKeyCache = new Map<string, {
  pending: Promise<VetKey>;
  identity: FeatureBackendContext['identity'];
  expiresAt: number;
}>();
const clubMediaLockSupported = new Map<string, Promise<boolean>>();

const clubNameKeyCache = new Map<string, Promise<VetKey>>();
const appAdminNameKeyCache = new Map<string, Promise<{ generation: bigint; key: VetKey }>>();
export const CLUB_NAME_SCHEME_PREFIX = 'vetkey-club-names-v1:';
export const APP_ADMIN_NAME_SCHEME_PREFIX = 'vetkey-app-admin-names-v1:';
export const APP_ADMIN_NAME_FIELD = 'app_admin_display_name';
export function appAdminNamePiiId(generation: bigint): string {
  if (generation < 1n) throw new Error('Invalid app-admin name generation.');
  return `appadminnames:${generation}`;
}
export function appAdminNameGeneration(masterKeyId: string): bigint | null {
  if (!masterKeyId.startsWith(APP_ADMIN_NAME_SCHEME_PREFIX)) return null;
  const value = masterKeyId.slice(APP_ADMIN_NAME_SCHEME_PREFIX.length);
  return /^(0|[1-9]\d*)$/.test(value) && value !== '0' ? BigInt(value) : null;
}
export function clubNamePiiId(club: string): string {
  if (!club || club.length > 64 || club.includes('\u001f') || club.includes('/')) throw new Error('Invalid club name scope.');
  return `clubnames:${club}`;
}

/** Separate from photo/email keys. Caller must freshly authorize ciphertext
 * before using this cache; possession is never an application access grant.
 * Retained keys cannot be withdrawn from a previously authorized device. */
export async function fetchClubNameVetKey(
  ctx: FeatureBackendContext, ids: string[], audience: PrivateProfileAudience, assertActive: () => void,
): Promise<VetKey> {
  if (audience.kind !== 'club' || !ids.length || ids.length > 25 || new Set(ids).size !== ids.length) throw new Error('Exact bounded club name audience required.');
  const piiId = clubNamePiiId(audience.resource);
  const identity = ctx.identity;
  const principal = identity.getPrincipal().toText();
  const target = JSON.stringify(ctx.target);
  const scope = { ...audience };
  const subjects = [...ids];
  const generation = piiKeyGeneration;
  const active = () => {
    assertActive();
    if (generation !== piiKeyGeneration || ctx.identity !== identity || identity.getPrincipal().toText() !== principal || JSON.stringify(ctx.target) !== target) throw new Error('Club name key context changed.');
  };
  active();
  const { actor, canisterId } = await connectLivePiiAccessControl(ctx.target, identity);
  active();
  const cid = canisterId.toText();
  const slot = `private-club-name:${ctx.target.host}:${piiId}`;
  const cacheId = `${target}|${principal}|${scope.authority.toText()}|${piiId}`;
  let pending = clubNameKeyCache.get(cacheId);
  if (!pending) {
    pending = (async () => {
      const nativeSlot = devNativeVetKeySlot(identity, ctx.target, cid, { kind: 'club-name', authority: scope.authority.toText(), club: scope.resource });
      const protectedNative = !!nativeSlot && prodVetKeyRecoveryEnabled();
      const stored = protectedNative ? null : await readDeviceKey(cid, principal, slot);
      active();
      if (stored) {
        try { return VetKey.deserialize(stored); } catch { forgetStoredClubKey(cid, principal, slot); }
      }
      const input = piiIbeIdentity(piiId, 'display_name');
      const verificationKey = async () => (await getPiiVerificationKey(ctx)).key;
      if (nativeSlot) {
        const saved = await readVerifiedNativeVetKey(nativeSlot, verificationKey, input);
        active();
        if (saved) return saved;
      }
      const recovery = devPiiRecovery(ctx, cid, actor, { club_name: { club: scope.resource, authority: scope.authority } },
        input, verificationKey, { ids: subjects, profile_revision: scope.profile_revision });
      const restored = await recovery?.restore();
      active();
      if (restored) { void nativeSlot?.save(restored); return restored; }
      // A club shares ONE name key, and both prerequisites are independent:
      // begin its authenticated relay while the public verification key loads.
      // The protected read of each club-name ciphertext remains mandatory.
      const transport = TransportSecretKey.random();
      const [{ key: verification }, bytes] = await readSharedVetKeyMaterialsConcurrently(
        () => getPiiVerificationKey(ctx),
        () => unwrapCandid((actor as unknown as {
          get_private_profile_club_name_vetkey: (ids: string[], scope: PrivateProfileAudience, transport: Uint8Array) => Promise<{ Ok: Uint8Array | number[] } | { Err: string }>;
        }).get_private_profile_club_name_vetkey(subjects, scope, transport.publicKeyBytes()), 'Unlock club names'),
      );
      active();
      const key = EncryptedVetKey.deserialize(Uint8Array.from(bytes)).decryptAndVerify(transport, verification, input);
      active();
      if (!protectedNative) saveDeviceKey(cid, principal, slot, key);
      void nativeSlot?.save(key);
      void recovery?.save(key);
      return key;
    })();
    if (clubNameKeyCache.size >= 64) {
      const oldest = clubNameKeyCache.keys().next().value;
      if (oldest !== undefined) clubNameKeyCache.delete(oldest);
    }
    clubNameKeyCache.set(cacheId, pending);
    void pending.catch(() => { if (clubNameKeyCache.get(cacheId) === pending) clubNameKeyCache.delete(cacheId); });
  }
  const key = await pending;
  active();
  return key;
}

/** One current app-admin name key per PII canister and signed-in admin.
 * Ciphertext reads still authorize every refresh server-side. This cache only
 * avoids repeating paid derivation across pages/searches; it is never persisted.
 */
export async function fetchAppAdminNameVetKey(
  ctx: FeatureBackendContext,
  ids: string[],
  audience: PrivateProfileAudience,
  assertActive: () => void,
  expectedGeneration?: bigint,
): Promise<{ generation: bigint; key: VetKey }> {
  if (audience.kind !== 'app_admin' || audience.resource !== 'all' || !ids.length || ids.length > 25 || new Set(ids).size !== ids.length) throw new Error('Exact bounded app-admin name audience required.');
  const identity = ctx.identity;
  const principal = identity.getPrincipal().toText();
  const target = JSON.stringify(ctx.target);
  const scope = { ...audience };
  const subjects = [...ids];
  const generation = piiKeyGeneration;
  const active = () => {
    assertActive();
    if (generation !== piiKeyGeneration || ctx.identity !== identity || identity.getPrincipal().toText() !== principal || JSON.stringify(ctx.target) !== target) throw new Error('App-admin name key context changed.');
  };
  active();
  const cacheId = `${target}|${principal}|${scope.authority.toText()}`;
  let pending = appAdminNameKeyCache.get(cacheId);
  if (pending) {
    const current = await pending;
    active();
    if (expectedGeneration === undefined || current.generation === expectedGeneration) return current;
    if (current.generation > expectedGeneration) throw new Error('App-admin name key generation changed; retry the authorized read.');
    // Several views may observe the same rotation. Keep the replacement a
    // concurrent caller already started after the previous key resolved.
    const replacement = appAdminNameKeyCache.get(cacheId);
    pending = replacement === pending ? undefined : replacement;
  }
  if (!pending) {
    const request = (async () => {
      const { actor } = await connectLivePiiAccessControl(ctx.target, identity);
      active();
      const transport = TransportSecretKey.random();
      const [{ key: verification }, reply] = await readSharedVetKeyMaterialsConcurrently(
        () => getPiiVerificationKey(ctx),
        () => unwrapCandid(actor.get_private_profile_app_admin_name_vetkey(subjects, scope, transport.publicKeyBytes()), 'Unlock app-admin names'),
      );
      active();
      const key = EncryptedVetKey.deserialize(Uint8Array.from(reply.encrypted_key)).decryptAndVerify(transport, verification, piiIbeIdentity(appAdminNamePiiId(reply.generation), 'display_name'));
      return { generation: reply.generation, key };
    })();
    appAdminNameKeyCache.set(cacheId, request);
    void request.catch(() => { if (appAdminNameKeyCache.get(cacheId) === request) appAdminNameKeyCache.delete(cacheId); });
    pending = request;
  }
  const current = await pending;
  active();
  if (expectedGeneration !== undefined && current.generation !== expectedGeneration) {
    throw new Error('App-admin name key generation changed; retry the authorized read.');
  }
  return current;
}

/** pii id whose IBE identity locks every photo of a club. Mirrors main.mo. */
export function clubMediaPiiId(clubId: string): string {
  return `clubmedia:${clubId}`;
}

/** Club id from a `clubs/<clubId>/...` storage path, else null. */
export function clubIdFromMediaPath(path: string): string | null {
  return /^clubs\/([^/]+)\//.exec(path)?.[1] ?? null;
}

/**
 * True when the deployed pii_access_control supports the per-club photo key
 * (older canisters lack club_media_lock_version). Checked once per session.
 */
export function isClubMediaLockSupported(ctx: FeatureBackendContext): Promise<boolean> {
  const scope = `${ctx.target.host}|${ctx.target.canisterIds.pii_access_control ?? ""}`;
  let supported = clubMediaLockSupported.get(scope);
  if (!supported) {
    supported = (async () => {
      try {
        const { actor } = await connectLivePiiAccessControl(ctx.target, ctx.identity);
        await (actor as unknown as { club_media_lock_version: () => Promise<bigint> }).club_media_lock_version();
        return true;
      } catch {
        return false;
      }
    })();
    clubMediaLockSupported.set(scope, supported);
  }
  return supported;
}

/** Encrypts photo bytes to the club's shared photo identity. */
export function encryptClubMedia(ctx: FeatureBackendContext, clubId: string, bytes: Uint8Array): Promise<Uint8Array> {
  return encryptPiiValue(ctx, clubMediaPiiId(clubId), CLUB_MEDIA_FIELD, bytes);
}

/**
 * The caller's club photo key — one paid derivation per club per session,
 * concurrent callers share the in-flight request. Failures are not cached.
 */
export function fetchClubMediaVetKey(ctx: FeatureBackendContext, clubId: string): Promise<VetKey> {
  const cacheKey = `${ctx.target.host}|${ctx.target.canisterIds.pii_access_control ?? ""}|${ctx.identity.getPrincipal().toText()}|${clubId}`;
  const checkLive = devNativeVetKeyCacheEnabled();
  const identity = ctx.identity;
  const existing = clubMediaKeyCache.get(cacheKey);
  if (existing && (!checkLive || (existing.identity === identity && existing.expiresAt > Date.now()))) return existing.pending;
  const generation = piiKeyGeneration;
  const assertSession = capturePrivateProfileSession();
  const active = () => {
    if (generation !== piiKeyGeneration) throw new Error("Photo account changed during unlock");
    if (checkLive) assertSession();
  };
  async function unlock(): Promise<VetKey> {
    const { actor, canisterId } = await connectLivePiiAccessControl(ctx.target, ctx.identity);
    active();
    const cid = canisterId.toText();
    const principal = ctx.identity.getPrincipal().toText();
    const input = piiIbeIdentity(clubMediaPiiId(clubId), CLUB_MEDIA_FIELD);
    const verification = async () => (await getPiiVerificationKey(ctx)).key;
    const nativeSlot = devNativeVetKeySlot(identity, ctx.target, cid, { kind: 'club-photo', club: clubId });
    const protectedNative = !!nativeSlot && prodVetKeyRecoveryEnabled();
    if (nativeSlot) {
      // Reuse a verified in-memory key for the next access check. Only a
      // cold device needs to read and verify the OS-stored copy.
      const saved = existing?.identity === identity
        ? await existing.pending
        : await readVerifiedNativeVetKey(nativeSlot, verification, input);
      active();
      if (saved) {
        if (!await actor.read_dev_cached_pii_audience_access('club_media', clubId)) throw new Error('Club photo access changed');
        await nativeSlot.assertActive?.();
        active();
        return saved;
      }
    }
    // Device-stored key (30 days) skips the slow, paid derivation.
    const stored = protectedNative ? null : await readDeviceKey(cid, principal, clubId);
    if (stored) {
      try {
        if (usesProtectedPiiDeviceCache(cid) && !await actor.read_dev_cached_pii_audience_access('club_media', clubId)) throw new Error('Club photo access changed');
        active();
        try { return VetKey.deserialize(stored); }
        catch { forgetStoredClubKey(cid, principal, clubId); }
      } finally { stored.fill(0); }
    }
    const recovery = devPiiRecovery(ctx, cid, actor, { club_photo: clubId }, input, verification);
    const restored = await recovery?.restore();
    active();
    if (restored) { void nativeSlot?.save(restored); return restored; }
    const verificationKey = await verification();
    active();
    const transport = TransportSecretKey.random();
    const encrypted = await unwrapCandid(actor.get_club_media_vetkey(clubId, transport.publicKeyBytes()), "Fetch club photo key");
    await nativeSlot?.assertActive?.();
    active();
    const key = EncryptedVetKey.deserialize(Uint8Array.from(encrypted)).decryptAndVerify(
      transport, verificationKey, input,
    );
    if (!protectedNative) saveDeviceKey(cid, principal, clubId, key);
    void nativeSlot?.save(key);
    void recovery?.save(key);
    return key;
  }
  const request = { identity, expiresAt: Infinity, pending: unlock() };
  clubMediaKeyCache.set(cacheKey, request);
  void request.pending.then(
    () => { request.expiresAt = Date.now() + PRIVATE_PROFILE_DISPLAY_LIFETIME_MS; },
    () => { if (clubMediaKeyCache.get(cacheKey) === request) clubMediaKeyCache.delete(cacheKey); },
  );
  return request.pending;
}

/**
 * Decrypts a club photo with the shared club key; returns null when the
 * bytes were not locked to the club (older per-photo lock) so the caller
 * can fall back to decryptPiiValue.
 */
export async function tryDecryptClubMedia(
  ctx: FeatureBackendContext,
  clubId: string,
  ciphertext: Uint8Array,
): Promise<Uint8Array | null> {
  if (!(await isClubMediaLockSupported(ctx))) return null;
  let key: VetKey;
  try {
    key = await fetchClubMediaVetKey(ctx, clubId);
  } catch {
    return null;
  }
  try {
    return IbeCiphertext.deserialize(ciphertext).decrypt(key);
  } catch {
    return null;
  }
}

/** Unlocks a saved (still-encrypted) club photo with the key already saved on
 * this device. No network call, no paid derivation; null when no key is saved
 * (expired or the member was removed), so the caller re-reads with authorization. */
export function decryptClubMediaWithSavedKey(piiCanisterId: string, principal: string, clubId: string, ciphertext: Uint8Array): Uint8Array | null {
  const stored = loadStoredClubKey(piiCanisterId, principal, clubId);
  if (!stored) return null;
  try { return IbeCiphertext.deserialize(ciphertext).decrypt(VetKey.deserialize(stored)); } catch { return null; }
}

async function getPiiVerificationKey(
  ctx: FeatureBackendContext,
): Promise<{ canisterId: string; key: DerivedPublicKey }> {
  const { actor, canisterId } = await connectLivePiiAccessControl(ctx.target, ctx.identity);
  const id = canisterId.toText();
  if (verificationKeyCache && verificationKeyCache.canisterId === id) {
    return verificationKeyCache;
  }
  // The verification key is PUBLIC (it only verifies derived keys) and fixed
  // per canister, but fetching it is a slow update call plus a management
  // canister round trip. Keep a device copy so sign-in never waits on it twice.
  const storageKey = `${VERIFICATION_KEY_STORAGE_PREFIX}${ctx.target.host}|${id}`;
  try {
    const stored = localStorage.getItem(storageKey);
    if (stored) {
      const key = DerivedPublicKey.deserialize(Uint8Array.from(atob(stored), (c) => c.charCodeAt(0)));
      verificationKeyCache = { canisterId: id, key };
      return verificationKeyCache;
    }
  } catch { /* fall through to a network read */ }
  const inFlight = verificationKeyInFlight.get(storageKey);
  if (inFlight) return inFlight;
  const request = (async () => {
    const bytes = Uint8Array.from(await actor.pii_vetkey_verification_key());
    const key = DerivedPublicKey.deserialize(bytes);
    verificationKeyCache = { canisterId: id, key };
    try { localStorage.setItem(storageKey, btoa(String.fromCharCode(...bytes))); } catch { /* best effort */ }
    return verificationKeyCache;
  })().finally(() => verificationKeyInFlight.delete(storageKey));
  verificationKeyInFlight.set(storageKey, request);
  return request;
}

const VERIFICATION_KEY_STORAGE_PREFIX = "ignite_pii_verification_key:";
const verificationKeyInFlight = new Map<string, Promise<{ canisterId: string; key: DerivedPublicKey }>>();

/** Starts loading the public verification key early so a first unlock can
 * overlap it with the ciphertext read. Never throws. */
export function prewarmPiiVerificationKey(ctx: FeatureBackendContext): void {
  void getPiiVerificationKey(ctx).catch(() => {});
}

/**
 * Encrypts a PII value offline (IBE under the canister's derived public
 * key). No authorization is needed to encrypt — access control is enforced
 * at key-derivation time when someone tries to read.
 */
export async function encryptPiiValue(
  ctx: FeatureBackendContext,
  piiId: string,
  fieldId: string,
  plaintext: Uint8Array,
): Promise<Uint8Array> {
  const { key } = await getPiiVerificationKey(ctx);
  const ciphertext = IbeCiphertext.encrypt(
    key,
    IbeIdentity.fromBytes(piiIbeIdentity(piiId, fieldId)),
    plaintext,
    IbeSeed.random(),
  );
  return ciphertext.serialize();
}

/**
 * Fetches (and caches) the caller's vetKeys for the given records through
 * the canister's gated relay. Records the caller cannot read come back
 * null canister-side and are simply absent from the returned map.
 */
export async function fetchPiiVetKeys(
  ctx: FeatureBackendContext,
  piiIds: string[],
  fieldId: string,
  options: { fresh?: boolean; assertActive?: () => void; audience?: PrivateProfileAudience; retainOwnKey?: boolean; authorizedLegacyChildNames?: boolean } = {},
): Promise<Map<string, VetKey>> {
  const generation = piiKeyGeneration;
  const active = () => {
    options.assertActive?.();
    if (generation !== piiKeyGeneration) throw new Error('PII key session changed');
  };
  if (options.audience) {
    if (fieldId !== 'display_name') throw new Error('Private-name audiences cannot unlock another field.');
    options = { ...options, fresh: true, audience: { ...options.audience } };
  }
  // Record keys (children, guests, Player of the Match, own name) are kept on
  // device for 30 days so reopening the app skips the paid derivation; the
  // ciphertext itself is still re-read through an authorized read every time.
  // Audience-scoped reads of another person's name never reuse or store a copy.
  const retain = !options.audience && (options.retainOwnKey === true || !options.fresh);
  const identity = ctx.identity;
  active();
  const out = new Map<string, VetKey>();
  const { actor, canisterId } = await connectLivePiiAccessControl(ctx.target, ctx.identity);
  active();
  const cid = canisterId.toText();
  const principal = ctx.identity.getPrincipal().toText();
  // Legacy per-photo/file ciphertext has no separate fresh access check on
  // the byte route. Keep its keys in memory on DEV rather than restoring them.
  const preserve = retain && !(usesProtectedPiiDeviceCache(cid) && (fieldId === 'blob' || !options.retainOwnKey));
  // Device-stored keys (30 days, kept through sign-out) skip the paid
  // derivation — previously every app open re-derived every visible name.
  const memoryKey = (id: string) => `${ctx.target.host}|${cid}|${principal}|${fieldId}\u001f${id}`;
  const storeKey = (id: string) => `pii:${fieldId}:${id}`;
  const ownNameSlot = preserve && options.retainOwnKey === true && fieldId === 'display_name' &&
    piiIds.length > 0 && piiIds.every(id => id === principal)
    ? devNativeVetKeySlot(ctx.identity, ctx.target, cid, { kind: 'own-display-name' }) : undefined;
  const ownNameInput = piiIbeIdentity(principal, 'display_name');
  const verification = async () => (await getPiiVerificationKey(ctx)).key;
  const recovery = ownNameSlot ? devPiiRecovery(ctx, cid, actor, { own_display_name: null }, ownNameInput, verification) : undefined;
  // The vault text reader opts in only for rows returned by a fresh authorized
  // ciphertext read. A retained key never authorizes fetching a child record.
  const nativeChildSlots = new Map<string, NativeVetKeySlot>();
  if (fieldId === 'name' && retain && !options.fresh && options.authorizedLegacyChildNames && devNativeVetKeyCacheEnabled()) {
    for (const child of new Set(piiIds)) {
      if (vetKeyCache.has(memoryKey(child))) continue;
      const slot = devNativeVetKeySlot(ctx.identity, ctx.target, cid, { kind: 'legacy-child-name', child });
      if (slot) nativeChildSlots.set(child, slot);
    }
  }
  const childNameSession = nativeChildSlots.values().next().value;
  if (childNameSession) {
    await childNameSession.assertActive?.();
    active();
  }
  // Private profile reads re-read their ciphertext every time; a retained key
  // copy only skips the derivation step, never the authorized read.
  if (preserve || nativeChildSlots.size) await Promise.all([...new Set(piiIds)].map(async id => {
    const memKey = memoryKey(id);
    if (vetKeyCache.has(memKey)) return;
    const childSlot = nativeChildSlots.get(id);
    if (childSlot) {
      const saved = await readVerifiedNativeVetKey(childSlot, verification, piiIbeIdentity(id, fieldId));
      active();
      if (saved) { vetKeyCache.set(memKey, saved); return; }
    }
    if (!preserve) return;
    if (ownNameSlot) {
      const saved = await readVerifiedNativeVetKey(ownNameSlot, verification, ownNameInput);
      active();
      if (saved) { vetKeyCache.set(memKey, saved); return; }
    }
    const stored = prodVetKeyRecoveryEnabled() && (ownNameSlot || childSlot)
      ? null : await readDeviceKey(cid, principal, storeKey(id));
    active();
    if (stored) {
      try { vetKeyCache.set(memKey, VetKey.deserialize(stored)); return; }
      catch { forgetStoredClubKey(cid, principal, storeKey(id)); }
    }
    const restored = await recovery?.restore();
    active();
    if (restored) {
      vetKeyCache.set(memKey, restored);
      void ownNameSlot?.save(restored);
    }
  }));
  if (childNameSession) {
    await childNameSession.assertActive?.();
    active();
  }
  const missing = [...new Set(piiIds)].filter((id) => (options.fresh && !retain) || !vetKeyCache.has(memoryKey(id)));
  if (missing.length === 0) {
    for (const id of piiIds) { const key = vetKeyCache.get(memoryKey(id)); if (key) out.set(id, key); }
    return out;
  }

  // The PUBLIC verification key and transport-bound encrypted vetKeys are
  // independent. On a cold device these were sequential consensus calls,
  // delaying child-name unlock. Start the public read once and overlap it with
  // the first authorised relay batch; decrypt only after BOTH succeed.
  // No additional derivations, persistent key grants or bridge are introduced.
  const verificationRequest = getPiiVerificationKey(ctx);

  for (let start = 0; start < missing.length; start += VETKEY_BATCH_SIZE) {
    active();
    const chunk = missing.slice(start, start + VETKEY_BATCH_SIZE);
    // A duplicate cold read of retained keys may share the pending relay.
    // Every caller still checks its own session before any verified key is used.
    // Fresh audience reads always use their own authorisation and transport.
    const requestKeys = async () => {
      const transport = TransportSecretKey.random();
      const [{ key: verificationKey }, keys] = await readSharedVetKeyMaterialsConcurrently(
        () => verificationRequest,
        () => unwrapCandid(
          options.audience
            ? actor.get_private_profile_name_vetkeys_batch(chunk, options.audience, transport.publicKeyBytes())
            : actor.get_encrypted_pii_vetkeys_batch(chunk, fieldId, transport.publicKeyBytes()),
          "Fetch PII vetKeys",
        ),
      );
      return { verificationKey, transport, keys };
    };
    let request: PendingPiiKeyBatch;
    if (retain) {
      let batches = pendingRetainedPiiKeys.get(identity);
      if (!batches) {
        batches = new Map();
        pendingRetainedPiiKeys.set(identity, batches);
      }
      const pending = batches;
      const batchId = JSON.stringify([ctx.target.host, cid, fieldId, chunk]);
      const existing = pending.get(batchId);
      if (existing) request = existing;
      else {
        const batch = requestKeys();
        request = batch;
        pending.set(batchId, batch);
        const release = () => { if (pending.get(batchId) === batch) pending.delete(batchId); };
        void batch.then(release, release);
      }
    } else request = requestKeys();
    const { verificationKey, transport, keys } = await request;
    await ownNameSlot?.assertActive?.();
    if (childNameSession) await childNameSession.assertActive?.();
    active();
    if (keys.length !== chunk.length) throw new Error("Invalid PII key response length.");
    for (let i = 0; i < chunk.length; i++) {
      const entry = keys[i];
      if (!entry || entry.length === 0) continue; // no access / not registered
      if (retain && vetKeyCache.has(memoryKey(chunk[i]))) continue;
      const childSlot = nativeChildSlots.get(chunk[i]);
      const vetKey = EncryptedVetKey.deserialize(Uint8Array.from(entry[0])).decryptAndVerify(
        transport,
        verificationKey,
        piiIbeIdentity(chunk[i], fieldId),
      );
      if (options.fresh && !retain) out.set(chunk[i], vetKey);
      else {
        vetKeyCache.set(memoryKey(chunk[i]), vetKey);
        if (preserve && !(prodVetKeyRecoveryEnabled() && (ownNameSlot || childSlot))) {
          saveDeviceKey(cid, principal, storeKey(chunk[i]), vetKey);
        }
        void ownNameSlot?.save(vetKey);
        void recovery?.save(vetKey);
        void childSlot?.save(vetKey);
      }
    }
  }

  active();
  if (options.fresh && !retain) return out;
  for (const id of piiIds) {
    const cached = vetKeyCache.get(memoryKey(id));
    if (cached) out.set(id, cached);
  }
  return out;
}

/** Decrypts one IBE ciphertext with the caller's vetKey for that record. */
export async function decryptPiiValue(
  ctx: FeatureBackendContext,
  piiId: string,
  fieldId: string,
  ciphertext: Uint8Array,
): Promise<Uint8Array> {
  const keys = await fetchPiiVetKeys(ctx, [piiId], fieldId);
  const vetKey = keys.get(piiId);
  if (!vetKey) throw new Error("No vetKey for PII record (no access or not registered)");
  return IbeCiphertext.deserialize(ciphertext).decrypt(vetKey);
}

/** Convenience: encrypt a UTF-8 string field. */
export async function encryptPiiText(
  ctx: FeatureBackendContext,
  piiId: string,
  fieldId: string,
  text: string,
): Promise<Uint8Array> {
  return encryptPiiValue(ctx, piiId, fieldId, textEncoder.encode(text));
}

/** Convenience: decrypt a UTF-8 string field. */
export async function decryptPiiText(
  ctx: FeatureBackendContext,
  piiId: string,
  fieldId: string,
  ciphertext: Uint8Array,
): Promise<string> {
  return textDecoder.decode(await decryptPiiValue(ctx, piiId, fieldId, ciphertext));
}

// ==================== Shared audience keys ====================
// Children's names (club), guest/fill-in/POTM names (team) and
// role-restricted Vault files (role audience) share one key per audience
// instead of one paid key per record. Ciphertext carries a marker naming its
// audience; the canister re-checks membership before and after derivation.

export type SharedAudienceKind = 'clubchildren' | 'teamnames' | 'vaultrole';
export type SharedAudience = { kind: SharedAudienceKind; scope: string; club: string };

const SHARED_MAGIC = textEncoder.encode('IGSK1\n');
const SHARED_FIELD = 'shared';
const sharedKeyCache = new Map<string, {
  identity: FeatureBackendContext['identity']; expiresAt: number; pending: Promise<VetKey>;
}>();
onPrivateProfileSessionRetired(() => sharedKeyCache.clear());

/** Canonical Vault role audience: "<club>|<team or empty>|<sorted roles>". */
export function vaultRoleScope(club: string, team: string | null | undefined, roles: readonly string[]): string {
  const clean = [...new Set(roles.map(r => r.trim()).filter(Boolean))].sort();
  return `${club}|${team ?? ''}|${clean.join(',')}`;
}

function validAudience(a: SharedAudience): boolean {
  return ['clubchildren', 'teamnames', 'vaultrole'].includes(a.kind) && !!a.scope && a.scope.length <= 512
    && !!a.club && a.club.length <= 64 && !a.club.includes('\u001f') && !/[:\n]/.test(a.club) && !/\n/.test(a.scope);
}

export function sharedAudiencePiiId(a: SharedAudience): string {
  return `${a.kind}:${a.scope}`;
}

/** Wraps ciphertext with its audience marker. */
export function wrapSharedCiphertext(a: SharedAudience, ciphertext: Uint8Array): Uint8Array {
  const head = textEncoder.encode(JSON.stringify({ k: a.kind, s: a.scope, c: a.club }) + '\n');
  const out = new Uint8Array(SHARED_MAGIC.length + head.length + ciphertext.length);
  out.set(SHARED_MAGIC, 0); out.set(head, SHARED_MAGIC.length); out.set(ciphertext, SHARED_MAGIC.length + head.length);
  return out;
}

/** Audience + inner ciphertext, or null for per-record ciphertext. */
export function parseSharedCiphertext(bytes: Uint8Array): { audience: SharedAudience; ciphertext: Uint8Array } | null {
  if (bytes.length < SHARED_MAGIC.length + 3) return null;
  for (let i = 0; i < SHARED_MAGIC.length; i++) if (bytes[i] !== SHARED_MAGIC[i]) return null;
  const end = bytes.indexOf(10, SHARED_MAGIC.length);
  if (end < 0 || end - SHARED_MAGIC.length > 700) return null;
  try {
    const j = JSON.parse(textDecoder.decode(bytes.subarray(SHARED_MAGIC.length, end))) as { k: SharedAudienceKind; s: string; c: string };
    const audience: SharedAudience = { kind: j.k, scope: j.s, club: j.c };
    if (!validAudience(audience)) return null;
    return { audience, ciphertext: bytes.subarray(end + 1) };
  } catch { return null; }
}

/** Device slot; begins with the club id so pruneStoredClubKeys drops it on leaving. */
export function sharedKeySlot(a: SharedAudience): string {
  return `shared:${a.club}:${a.kind}:${a.scope}`;
}

export async function encryptSharedValue(ctx: FeatureBackendContext, a: SharedAudience, plaintext: Uint8Array): Promise<Uint8Array> {
  if (!validAudience(a)) throw new Error('Invalid shared audience.');
  const { key } = await getPiiVerificationKey(ctx);
  const ct = IbeCiphertext.encrypt(key, IbeIdentity.fromBytes(piiIbeIdentity(sharedAudiencePiiId(a), SHARED_FIELD)), plaintext, IbeSeed.random());
  return wrapSharedCiphertext(a, ct.serialize());
}

/** One paid derivation per audience per 30 days on this device. */
export function fetchSharedAudienceVetKey(ctx: FeatureBackendContext, a: SharedAudience): Promise<VetKey> {
  if (!validAudience(a)) return Promise.reject(new Error('Invalid shared audience.'));
  const identity = ctx.identity;
  const principal = identity.getPrincipal().toText();
  const relay = ctx.target.canisterIds.pii_access_control ?? '';
  const slot = sharedKeySlot(a);
  const nativeSlot = a.kind === 'clubchildren' && a.scope === a.club
    ? devNativeVetKeySlot(identity, ctx.target, relay, { kind: 'club-child-names', club: a.club }) : undefined;
  const protectedNative = !!nativeSlot && prodVetKeyRecoveryEnabled();
  const cacheKey = JSON.stringify([ctx.target.host, relay, principal, slot, nativeSlot ? ctx.target.canisterIds.club_domain : null]);
  const existing = sharedKeyCache.get(cacheKey);
  if (existing && (!nativeSlot || (existing.identity === identity && existing.expiresAt > Date.now()))) return existing.pending;

  const generation = piiKeyGeneration;
  const assertSession = capturePrivateProfileSession();
  function active() {
    if (generation !== piiKeyGeneration) throw new Error('Shared audience key session changed');
    if (nativeSlot) assertSession();
  }

  async function unlock() {
    const { actor, canisterId } = await connectLivePiiAccessControl(ctx.target, ctx.identity);
    const cid = canisterId.toText();
    active();
    const input = piiIbeIdentity(sharedAudiencePiiId(a), SHARED_FIELD);
    const verification = async () => (await getPiiVerificationKey(ctx)).key;
    if (nativeSlot) {
      if (cid !== relay) throw new Error('Shared audience authority changed');
      await nativeSlot.assertActive?.();
      active();
      const saved = existing?.identity === identity ? await existing.pending
        : await readVerifiedNativeVetKey(nativeSlot, verification, input);
      active();
      if (saved) {
        if (!await actor.read_dev_cached_pii_audience_access(a.kind, a.scope)) throw new Error('Shared audience access changed');
        await nativeSlot.assertActive?.();
        active();
        return saved;
      }
    }
    const stored = protectedNative ? null : await readDeviceKey(cid, principal, slot);
    if (stored) {
      try {
        if (usesProtectedPiiDeviceCache(cid) && !await actor.read_dev_cached_pii_audience_access(a.kind, a.scope)) throw new Error('Shared audience access changed');
        await nativeSlot?.assertActive?.();
        active();
        try { return VetKey.deserialize(stored); }
        catch { forgetStoredClubKey(cid, principal, slot); }
      } finally { stored.fill(0); }
    }
    await nativeSlot?.assertActive?.();
    active();
    const transport = TransportSecretKey.random();
    // These calls are independent: the encrypted vetKey is bound to the
    // transport public key, while the PII canister's verification key is
    // PUBLIC. Previously waiting for the latter before requesting the vetKey
    // added a full remote round trip on a cold device.
    const [publicKey, bytes] = await readSharedVetKeyMaterialsConcurrently(
      verification,
      () => unwrapCandid((actor as unknown as {
        get_shared_audience_vetkey: (k: string, s: string, t: Uint8Array) => Promise<{ Ok: Uint8Array | number[] } | { Err: string }>;
      }).get_shared_audience_vetkey(a.kind, a.scope, transport.publicKeyBytes()), 'Unlock shared details'),
    );
    await nativeSlot?.assertActive?.();
    active();
    const key = EncryptedVetKey.deserialize(Uint8Array.from(bytes)).decryptAndVerify(transport, publicKey, input);
    if (!protectedNative) saveDeviceKey(cid, principal, slot, key);
    void nativeSlot?.save(key);
    return key;
  }
  if (sharedKeyCache.size >= 128 && !existing) {
    const oldest = sharedKeyCache.keys().next().value;
    if (oldest !== undefined) sharedKeyCache.delete(oldest);
  }
  const request = { identity, expiresAt: Infinity, pending: unlock() };
  sharedKeyCache.set(cacheKey, request);
  void request.pending.then(() => {
    if (nativeSlot) request.expiresAt = Date.now() + PRIVATE_PROFILE_DISPLAY_LIFETIME_MS;
  }, () => { if (sharedKeyCache.get(cacheKey) === request) sharedKeyCache.delete(cacheKey); });
  return request.pending;
}

/** Decrypts marker-wrapped ciphertext; null when not shared or not permitted. */
export async function tryDecryptShared(ctx: FeatureBackendContext, bytes: Uint8Array): Promise<Uint8Array | null> {
  const parsed = parseSharedCiphertext(bytes);
  if (!parsed) return null;
  try {
    const key = await fetchSharedAudienceVetKey(ctx, parsed.audience);
    return IbeCiphertext.deserialize(parsed.ciphertext).decrypt(key);
  } catch { return null; }
}
