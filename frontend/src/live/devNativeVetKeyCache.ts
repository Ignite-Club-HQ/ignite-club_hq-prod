import { Capacitor } from '@capacitor/core';
import type { Identity } from '@icp-sdk/core/agent';
import { DelegationIdentity, isDelegationValid } from '@icp-sdk/core/identity';
import { VetKey, verifyBlsSignature, type DerivedPublicKey } from '@icp-sdk/vetkeys';
import { opencloudEnvironment, prodVetKeyRecoveryEnabled } from './opencloudEnvironment';
import { baseProdPii, isAutomaticProdTarget } from './chatAuthorities';
import { capturePrivateProfileSession, onPrivateProfileSessionRetired } from './privateProfileSession';

const DEV_HOST = 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net';
const DEV_IDENTITY = 'h5lly-yyaaa-aaac5-aadqq-cai';
const BASE_RELAY = 'ekzhk-jaaaa-aaac5-aadya-cai';
const DEV_RELAYS = new Set([BASE_RELAY, 'fjvom-5yaaa-aaac5-aad6q-cai']);
const DEV_CLUB_AUTHORITIES = new Map([
  [BASE_RELAY, 'him2v-zqaaa-aaac5-aadta-cai'],
  ['fjvom-5yaaa-aaac5-aad6q-cai', 'ed2mw-7iaaa-aaac5-aadzq-cai'],
]);
const PROD_CLUB_AUTHORITIES = new Map([
  [baseProdPii, 'fndr2-iyaaa-aaac5-aaeda-cai'],
  ['hm2fd-mqaaa-aaac5-aaeoq-cai', 'ggvhz-oaaaa-aaac5-aaejq-cai'],
]);
const LEGACY_DM_STORE_KEY = 'ignite.opencloud-dev.session-vetkeys.v1';
const DM_STORE_KEY = 'ignite.opencloud-dev.device-dm-recovery.v1';
const PII_RECOVERY_STORE_KEY = 'ignite.opencloud-dev.device-pii-recovery.v1';
const PII_STORE_KEY = 'ignite.opencloud-dev.device-pii-vetkeys.v1';
const CHILD_NAME_STORE_KEY = 'ignite.opencloud-dev.device-child-name-vetkeys.v1';
// Non-secret reset marker. Drop it synchronously on logout even if the OS
// vault is unavailable or the WebView closes before deletion finishes.
const RESET_MARKER = 'ignite.opencloud-dev.device-pii-reset.v1';
const MAX_ROWS = 16;
const IO_TIMEOUT_MS = 1_500;
const KEY_RESTORE_TIMEOUT_MS = 3_000;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const RECOVERY_AGE_MS = 180 * 24 * 60 * 60 * 1000;

type Purpose = { kind: 'dm-sign-in' } |
  { kind: 'pii-recovery' } |
  { kind: 'club-name'; authority: string; club: string } |
  { kind: 'club-child-names'; club: string } |
  { kind: 'legacy-child-name'; child: string } |
  { kind: 'club-photo'; club: string } |
  { kind: 'own-display-name' };
type Target = Parameters<typeof isAutomaticProdTarget>[0];
type Entry = { id: string; key: string; expiresAt: number };
type SessionVault = { session: string; entries: Entry[] };
export type NativeVetKeySlot = {
  read: () => Promise<Uint8Array | undefined>;
  save: (key: VetKey) => Promise<void>;
  assertActive?: () => Promise<void>;
};

export function devNativeVetKeyCacheEnabled(): boolean {
  return Capacitor.isNativePlatform() && ['ios', 'android'].includes(Capacitor.getPlatform()) &&
    (opencloudEnvironment() === 'opencloud-dev' || prodVetKeyRecoveryEnabled());
}

export function activeDelegationId(identity?: Identity | null): string | undefined {
  if (!(identity instanceof DelegationIdentity)) return undefined;
  const principal = identity.getPrincipal();
  const chain = identity.getDelegation();
  if (principal.isAnonymous() || !chain.delegations.length || !isDelegationValid(chain)) return undefined;
  return JSON.stringify([principal.toText(), chain.toJSON()]);
}

// Keep read/modify/write ordering for each vault. An unrelated roster batch
// must not use up the read budget for the account's DM or PII recovery key.
const queuedByStore = new Map<string, Promise<unknown>>();
let clearGeneration = 0;
let identityModule: Promise<typeof import('./internetIdentityAuth')> | undefined;
let storageModule: Promise<typeof import('@aparajita/capacitor-secure-storage')> | undefined;
function loadStorage() {
  return storageModule ??= import('@aparajita/capacitor-secure-storage').catch(error => {
    storageModule = undefined;
    throw error;
  });
}

function serialize<T>(store: string, work: () => Promise<T>): Promise<T> {
  const next = (queuedByStore.get(store) ?? Promise.resolve()).then(work);
  const tail = next.catch(() => undefined);
  queuedByStore.set(store, tail);
  void tail.then(() => { if (queuedByStore.get(store) === tail) queuedByStore.delete(store); });
  return next;
}

async function withinBudget<T>(work: Promise<T>, budgetMs = IO_TIMEOUT_MS): Promise<T | undefined> {
  let timeout: number | undefined;
  try {
    return await Promise.race([work, new Promise<undefined>(resolve => { timeout = window.setTimeout(resolve, budgetMs); })]);
  } finally { if (timeout !== undefined) window.clearTimeout(timeout); }
}

export async function clearDevNativeVetKeyCache(): Promise<void> {
  if (!devNativeVetKeyCacheEnabled()) return;
  clearGeneration++;
  const scope = (key: string) => prodVetKeyRecoveryEnabled() ? key.replace('opencloud-dev', 'opencloud-prod') : key;
  try { localStorage.removeItem(scope(RESET_MARKER)); } catch { /* OS deletion remains queued. */ }
  const stores = [LEGACY_DM_STORE_KEY, DM_STORE_KEY, PII_RECOVERY_STORE_KEY, PII_STORE_KEY, CHILD_NAME_STORE_KEY].map(scope);
  await withinBudget(Promise.allSettled(stores.map(store => serialize(store, async () => {
    const { SecureStorage } = await loadStorage();
    await SecureStorage.remove(store, false);
  }))));
}

onPrivateProfileSessionRetired(() => { void clearDevNativeVetKeyCache(); });

function readEntries(value: unknown, session: string, now: number): Entry[] {
  if (!value || typeof value !== 'object' || !('session' in value) || value.session !== session ||
      !('entries' in value) || !Array.isArray(value.entries) || value.entries.length > MAX_ROWS) return [];
  return value.entries.filter((entry): entry is Entry => entry && typeof entry.id === 'string' &&
    entry.id.length <= 256 && typeof entry.key === 'string' && /^[A-Za-z0-9+/]{64}$/.test(entry.key) &&
    Number.isSafeInteger(entry.expiresAt) && entry.expiresAt > now);
}

/** A prompt-free OS vault for narrowly scoped OpenCloud keys. The same signed-in
 * account can reuse a copy after renewal. Individual DM keys are never saved. */
export function devNativeVetKeySlot(identity: Identity, target: Target, relay: string, purpose: Purpose): NativeVetKeySlot | undefined {
  if (!devNativeVetKeyCacheEnabled() || !(identity instanceof DelegationIdentity)) return undefined;
  const prod = prodVetKeyRecoveryEnabled();
  if (prod) {
    if (!isAutomaticProdTarget(target) || !PROD_CLUB_AUTHORITIES.has(relay) || purpose.kind === 'dm-sign-in') return undefined;
  } else if (target.host !== DEV_HOST || target.canisterIds.identity_access !== DEV_IDENTITY || !DEV_RELAYS.has(relay)) return undefined;
  const clubAuthorities = prod ? PROD_CLUB_AUTHORITIES : DEV_CLUB_AUTHORITIES;
  const recovery = purpose.kind === 'dm-sign-in' || purpose.kind === 'pii-recovery';
  if (recovery ? relay !== (prod ? baseProdPii : BASE_RELAY) : target.canisterIds.pii_access_control !== relay) return undefined;
  if (purpose.kind === 'club-name' && clubAuthorities.get(relay) !== purpose.authority) return undefined;
  if (purpose.kind === 'club-child-names' && clubAuthorities.get(relay) !== target.canisterIds.club_domain) return undefined;
  if (purpose.kind === 'legacy-child-name' && (clubAuthorities.get(relay) !== target.canisterIds.club_domain ||
    !/^child-[a-zA-Z0-9_-]{1,120}$/.test(purpose.child))) return undefined;
  if ('club' in purpose &&
      (!purpose.club || purpose.club.length > 64 || purpose.club.includes('/') || purpose.club.includes('\u001f'))) return undefined;

  const principal = identity.getPrincipal();
  const delegation = activeDelegationId(identity);
  if (!delegation) return undefined;
  const active = capturePrivateProfileSession();
  const id = JSON.stringify([relay, purpose]);
  const storeKey = purpose.kind === 'dm-sign-in' ? DM_STORE_KEY
    : purpose.kind === 'pii-recovery' ? PII_RECOVERY_STORE_KEY
    : purpose.kind === 'legacy-child-name' ? CHILD_NAME_STORE_KEY : PII_STORE_KEY;
  const store = prod ? storeKey.replace('opencloud-dev', 'opencloud-prod') : storeKey;
  const resetMarker = prod ? RESET_MARKER.replace('opencloud-dev', 'opencloud-prod') : RESET_MARKER;

  async function assertActive(): Promise<void> {
    active();
    // Batch readers may check several child keys while the auth module loads.
    const { getCurrentInternetIdentity } = await (identityModule ??= import('./internetIdentityAuth').catch(error => {
      identityModule = undefined;
      throw error;
    }));
    if (activeDelegationId(await getCurrentInternetIdentity()) !== delegation) throw new Error('Encryption session retired');
    active();
  }

  function sessionId(write: boolean): Promise<string> | undefined {
    let reset = localStorage.getItem(resetMarker);
    if (!reset && write) {
      reset = crypto.randomUUID();
      localStorage.setItem(resetMarker, reset);
    }
    if (!reset) return undefined;
    return (async () => {
      const encoded = new TextEncoder().encode(JSON.stringify([target.host, target.canisterIds.identity_access, principal.toText(), reset]));
      const hash = await crypto.subtle.digest('SHA-256', encoded);
      return btoa(String.fromCharCode(...new Uint8Array(hash)));
    })();
  }

  return {
    assertActive,
    read: () => {
      const generation = clearGeneration;
      const retryRestore = recovery || purpose.kind === 'legacy-child-name';
      return withinBudget(serialize(store, async () => {
        await assertActive();
        const { SecureStorage } = await loadStorage();
        await assertActive();
        if (generation !== clearGeneration) return;
        const session = await sessionId(false);
        if (!session) return;
        const value = await SecureStorage.get(store, false, false).catch(async error => {
          if (!retryRestore) throw error;
          // A transient vault error is different from a completed read with no key.
          await assertActive();
          if (generation !== clearGeneration) return;
          return SecureStorage.get(store, false, false);
        });
        const entries = readEntries(value, session, Date.now());
        await assertActive();
        if (generation !== clearGeneration) return;
        const row = entries.find(entry => entry.id === id);
        return row && row.expiresAt > Date.now() ? Uint8Array.from(atob(row.key), byte => byte.charCodeAt(0)) : undefined;
      }).catch(() => undefined), retryRestore ? KEY_RESTORE_TIMEOUT_MS : IO_TIMEOUT_MS);
    },
    save: key => {
      const generation = clearGeneration;
      return serialize(store, async () => {
        await assertActive();
        const { SecureStorage, KeychainAccess } = await loadStorage();
        await assertActive();
        if (generation !== clearGeneration) return;
        const session = await sessionId(true);
        if (!session) return;
        const now = Date.now();
        const expiresAt = now + (recovery ? RECOVERY_AGE_MS : MAX_AGE_MS);
        const existing = await SecureStorage.get(store, false, false).catch(() => null);
        const entries = readEntries(existing, session, now).filter(entry => entry.id !== id);
        await assertActive();
        if (generation !== clearGeneration || expiresAt <= Date.now()) return;
        const bytes = Uint8Array.from(key.serialize());
        let record: SessionVault;
        try {
          if (bytes.length !== 48) return;
          record = { session, entries: [...entries.slice(-(MAX_ROWS - 1)), { id, key: btoa(String.fromCharCode(...bytes)), expiresAt }] };
        } finally { bytes.fill(0); }
        await SecureStorage.set(store, record, false, false, KeychainAccess.whenPasscodeSetThisDeviceOnly);
      }).catch(() => undefined);
    },
  };
}


export async function readVerifiedNativeVetKey(
  slot: NativeVetKeySlot | undefined,
  verification: () => Promise<DerivedPublicKey>,
  input: Uint8Array,
  { propagateVerificationReadError = false } = {},
): Promise<VetKey | undefined> {
  const bytes = await slot?.read();
  if (!bytes) return undefined;
  try {
    let publicKey: DerivedPublicKey;
    try {
      publicKey = await verification();
    } catch (error) {
      if (propagateVerificationReadError) throw error;
      return undefined;
    }
    try {
      if (verifyBlsSignature(publicKey, input, bytes)) {
        await slot?.assertActive?.();
        return VetKey.deserialize(bytes);
      }
    } catch { /* A stale or invalid cache can be replaced by the normal relay. */ }
    return undefined;
  } finally { bytes.fill(0); }
}
