import { Capacitor } from '@capacitor/core';
import type { Identity } from '@icp-sdk/core/agent';
import { DelegationIdentity, isDelegationValid } from '@icp-sdk/core/identity';
import { VetKey, verifyBlsSignature, type DerivedPublicKey } from '@icp-sdk/vetkeys';
import { opencloudEnvironment } from './opencloudEnvironment';
import { capturePrivateProfileSession, onPrivateProfileSessionRetired } from './privateProfileSession';

const DEV_HOST = 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net';
const DEV_IDENTITY = 'h5lly-yyaaa-aaac5-aadqq-cai';
const BASE_RELAY = 'ekzhk-jaaaa-aaac5-aadya-cai';
const DEV_RELAYS = new Set([BASE_RELAY, 'fjvom-5yaaa-aaac5-aad6q-cai']);
const DEV_CLUB_AUTHORITIES = new Map([
  [BASE_RELAY, 'him2v-zqaaa-aaac5-aadta-cai'],
  ['fjvom-5yaaa-aaac5-aad6q-cai', 'ed2mw-7iaaa-aaac5-aadzq-cai'],
]);
const STORE_KEY = 'ignite.opencloud-dev.session-vetkeys.v1';
const PII_STORE_KEY = 'ignite.opencloud-dev.device-pii-vetkeys.v1';
// Non-secret reset marker. Drop it synchronously on logout even if the OS
// vault is unavailable or the WebView closes before deletion finishes.
const PII_RESET_MARKER = 'ignite.opencloud-dev.device-pii-reset.v1';
const MAX_ROWS = 16;
const IO_TIMEOUT_MS = 1_500;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

type Purpose = { kind: 'dm-sign-in' } |
  { kind: 'club-name'; authority: string; club: string } |
  { kind: 'club-photo'; club: string } |
  { kind: 'own-display-name' };
type Target = { host: string; canisterIds: Record<string, string> };
type Entry = { id: string; key: string; expiresAt: number };
type SessionVault = { session: string; entries: Entry[] };
export type NativeVetKeySlot = {
  read: () => Promise<Uint8Array | undefined>;
  save: (key: VetKey) => Promise<void>;
  assertActive?: () => Promise<void>;
};

export function devNativeVetKeyCacheEnabled(): boolean {
  return Capacitor.isNativePlatform() && ['ios', 'android'].includes(Capacitor.getPlatform()) &&
    opencloudEnvironment() === 'opencloud-dev';
}

let queued: Promise<unknown> = Promise.resolve();
function serialize<T>(work: () => Promise<T>): Promise<T> {
  const next = queued.then(work);
  queued = next.catch(() => undefined);
  return next;
}

async function withinBudget<T>(work: Promise<T>): Promise<T | undefined> {
  let timeout: number | undefined;
  try {
    return await Promise.race([work, new Promise<undefined>(resolve => { timeout = window.setTimeout(resolve, IO_TIMEOUT_MS); })]);
  } finally { if (timeout !== undefined) window.clearTimeout(timeout); }
}

export async function clearDevNativeVetKeyCache(): Promise<void> {
  if (!devNativeVetKeyCacheEnabled()) return;
  try { localStorage.removeItem(PII_RESET_MARKER); } catch { /* OS deletion remains queued. */ }
  await withinBudget(serialize(async () => {
    const { SecureStorage } = await import('@aparajita/capacitor-secure-storage');
    await Promise.allSettled([SecureStorage.remove(STORE_KEY, false), SecureStorage.remove(PII_STORE_KEY, false)]);
  }).catch(() => undefined));
}

onPrivateProfileSessionRetired(() => { void clearDevNativeVetKeyCache(); });

function readEntries(value: unknown, session: string, now: number): Entry[] {
  if (!value || typeof value !== 'object' || !('session' in value) || value.session !== session ||
      !('entries' in value) || !Array.isArray(value.entries) || value.entries.length > MAX_ROWS) return [];
  return value.entries.filter((entry): entry is Entry => entry && typeof entry.id === 'string' &&
    entry.id.length <= 256 && typeof entry.key === 'string' && /^[A-Za-z0-9+/]{64}$/.test(entry.key) &&
    Number.isSafeInteger(entry.expiresAt) && entry.expiresAt > now);
}

/** A prompt-free OS vault for a narrow subset of DEV keys. DMs require the
 * original delegation. PII can outlive routine renewal for the same principal,
 * with a fresh active delegation and the separate canister access checks. */
export function devNativeVetKeySlot(identity: Identity, target: Target, relay: string, purpose: Purpose): NativeVetKeySlot | undefined {
  if (!devNativeVetKeyCacheEnabled() || target.host !== DEV_HOST || target.canisterIds.identity_access !== DEV_IDENTITY ||
      !DEV_RELAYS.has(relay) || !(identity instanceof DelegationIdentity)) return undefined;
  const pii = purpose.kind !== 'dm-sign-in';
  if (!pii && relay !== BASE_RELAY) return undefined;
  if (pii && target.canisterIds.pii_access_control !== relay) return undefined;
  if (purpose.kind === 'club-name' && DEV_CLUB_AUTHORITIES.get(relay) !== purpose.authority) return undefined;
  if ((purpose.kind === 'club-name' || purpose.kind === 'club-photo') &&
      (!purpose.club || purpose.club.length > 64 || purpose.club.includes('/') || purpose.club.includes('\u001f'))) return undefined;

  const principal = identity.getPrincipal();
  const chain = identity.getDelegation();
  if (principal.isAnonymous() || !chain.delegations.length || !isDelegationValid(chain)) return undefined;
  const active = capturePrivateProfileSession();
  const id = JSON.stringify([relay, purpose]);
  const store = pii ? PII_STORE_KEY : STORE_KEY;

  async function assertActive(): Promise<void> {
    active();
    const { getCurrentInternetIdentity } = await import('./internetIdentityAuth');
    if (await getCurrentInternetIdentity() !== identity || !isDelegationValid(chain)) throw new Error('Encryption session retired');
    active();
  }

  function sessionId(write: boolean): Promise<string> | undefined {
    let reset: string | null = null;
    if (pii) {
      reset = localStorage.getItem(PII_RESET_MARKER);
      if (!reset && write) {
        reset = crypto.randomUUID();
        localStorage.setItem(PII_RESET_MARKER, reset);
      }
      if (!reset) return undefined;
    }
    return (async () => {
      const encoded = new TextEncoder().encode(JSON.stringify([DEV_HOST, DEV_IDENTITY, principal.toText(), pii ? reset : chain.toJSON()]));
      const hash = await crypto.subtle.digest('SHA-256', encoded);
      return btoa(String.fromCharCode(...new Uint8Array(hash)));
    })();
  }

  return {
    assertActive,
    read: () => withinBudget(serialize(async () => {
      await assertActive();
      const { SecureStorage } = await import('@aparajita/capacitor-secure-storage');
      await assertActive();
      const session = await sessionId(false);
      if (!session) return undefined;
      const entries = readEntries(await SecureStorage.get(store, false, false), session, Date.now());
      await assertActive();
      const row = entries.find(entry => entry.id === id);
      return row && row.expiresAt > Date.now() ? Uint8Array.from(atob(row.key), byte => byte.charCodeAt(0)) : undefined;
    }).catch(() => undefined)),
    save: key => serialize(async () => {
      await assertActive();
      const { SecureStorage, KeychainAccess } = await import('@aparajita/capacitor-secure-storage');
      await assertActive();
      const session = await sessionId(true);
      if (!session) return;
      const now = Date.now();
      const expiresAt = pii ? now + MAX_AGE_MS : Math.min(now + MAX_AGE_MS, ...chain.delegations.map(row => Number(row.delegation.expiration / 1_000_000n)));
      const existing = await SecureStorage.get(store, false, false).catch(() => null);
      const entries = readEntries(existing, session, now).filter(entry => entry.id !== id);
      await assertActive();
      if (expiresAt <= Date.now()) return;
      const bytes = Uint8Array.from(key.serialize());
      let record: SessionVault;
      try {
        if (bytes.length !== 48) return;
        record = { session, entries: [...entries.slice(-(MAX_ROWS - 1)), { id, key: btoa(String.fromCharCode(...bytes)), expiresAt }] };
      } finally { bytes.fill(0); }
      await SecureStorage.set(store, record, false, false, KeychainAccess.whenPasscodeSetThisDeviceOnly);
    }).catch(() => undefined),
  };
}


export async function readVerifiedNativeVetKey(
  slot: NativeVetKeySlot | undefined,
  verification: () => Promise<DerivedPublicKey>,
  input: Uint8Array,
): Promise<VetKey | undefined> {
  const bytes = await slot?.read();
  if (!bytes) return undefined;
  try {
    if (verifyBlsSignature(await verification(), input, bytes)) {
      await slot?.assertActive?.();
      return VetKey.deserialize(bytes);
    }
  } catch { /* A stale or invalid cache can be replaced by the normal relay. */ }
  finally { bytes.fill(0); }
  return undefined;
}
