import { DerivedPublicKey, VetKey, verifyBlsSignature } from '@icp-sdk/vetkeys';
import type { FeatureBackendContext } from './featureRouter';
import { isAutomaticDevTarget, isAutomaticProdTarget } from './chatAuthorities';
import { activeDelegationId } from './devNativeVetKeyCache';
import { capturePrivateProfileSession, onPrivateProfileSessionRetired } from './privateProfileSession';
import { nativeChatCacheGeneration, nativeChatVaultScope, serializeChatVault, withinChatVaultBudget } from './nativeChatKeyVault';

const encoder = new TextEncoder();
const capacity = 64;
const dayMs = 24 * 60 * 60 * 1000;
const defaultLifetimeMs = 30 * dayMs;
const devDmLifetimeMs = 60 * dayMs;
const keyBytes = 48;
const verifierBytes = 96;
const wrapBytes = 12 + keyBytes + 16;
const verifiedWrapBytes = wrapBytes + verifierBytes;
type Entry = { slot: string; expiresAt: number; wrap: string };
type Vault = { reset: string; owner: string; rows: Entry[] };
let rootWork: { owner: string; reset: string; open: Promise<CryptoKey | undefined> } | undefined;

onPrivateProfileSessionRetired(() => { rootWork = undefined; });

const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const decode = (value: string) => Uint8Array.from(atob(value), ch => ch.charCodeAt(0));

function readVault(store: string, owner: string): Vault | undefined {
  const value = localStorage.getItem(store);
  if (!value || value.length > 32_768) return;
  let row: Vault;
  try { row = JSON.parse(value); } catch { return; }
  if (!row || row.owner !== owner || typeof row.reset !== 'string' || !Array.isArray(row.rows) || row.rows.length > capacity) return;
  const now = Date.now();
  return { ...row, rows: row.rows.filter(item => item && typeof item.slot === 'string' &&
    typeof item.wrap === 'string' && (item.wrap.length === 104 || item.wrap.length === 232) && Number.isSafeInteger(item.expiresAt) && item.expiresAt > now) };
}

/** Persist encrypted copies only. The random AES key lives in the device's OS
 * vault, so neither recovery nor setup submits a vetKD derivation. A loaded
 * copy still requires current authorization for the exact key scope. */
export function nativeChatKeyCache(ctx: FeatureBackendContext) {
  const store = nativeChatVaultScope();
  if (!store) return;
  if (store.environment === 'opencloud-dev') {
    if (!isAutomaticDevTarget(ctx.target) || import.meta.env.IGNITE_LIVE_DEV_CHAT_KEY_REUSE !== '1') return;
  } else if (!isAutomaticProdTarget(ctx.target) || import.meta.env.IGNITE_LIVE_PROD_CHAT_KEY_REUSE !== '1') return;
  const identity = ctx.identity;
  const delegation = activeDelegationId(identity);
  if (!delegation) return;
  const principal = identity.getPrincipal().toText();
  const owner = JSON.stringify([store.environment, ctx.target.host, ctx.target.canisterIds.identity_access, principal]);
  const authority = [ctx.target.canisterIds.messaging_domain, ctx.target.canisterIds.pii_access_control];
  const sessionActive = capturePrivateProfileSession();

  async function active(generation: number) {
    sessionActive();
    const { getCurrentInternetIdentity } = await import('./internetIdentityAuth');
    if (activeDelegationId(await getCurrentInternetIdentity()) !== delegation || generation !== nativeChatCacheGeneration()) {
      throw new Error('Chat encryption session retired');
    }
    sessionActive();
  }

  function root(reset: string, create: boolean, generation: number) {
    if (rootWork?.owner === owner && rootWork.reset === reset) return rootWork.open;
    const open = serializeChatVault(async () => {
      await active(generation);
      const { SecureStorage, KeychainAccess } = await import('@aparajita/capacitor-secure-storage');
      const saved = await SecureStorage.get(store.root, false, false);
      await active(generation);
      if (readVault(store.wraps, owner)?.reset !== reset) return;
      const storedKey = saved && typeof saved === 'object' && 'owner' in saved && saved.owner === owner &&
        'reset' in saved && saved.reset === reset && 'key' in saved && typeof saved.key === 'string' ? saved.key : undefined;
      if (!storedKey && !create) return;
      const raw = storedKey ? decode(storedKey) : crypto.getRandomValues(new Uint8Array(32));
      try {
        if (raw.length !== 32) return;
        if (!storedKey) {
          await SecureStorage.set(store.root, { owner, reset, key: encode(raw) }, false, false, KeychainAccess.whenPasscodeSetThisDeviceOnly);
        }
        await active(generation);
        if (readVault(store.wraps, owner)?.reset !== reset) return;
        return await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
      } finally { raw.fill(0); }
    }).catch(() => undefined);
    rootWork = { owner, reset, open };
    void open.then(key => { if (!key && rootWork?.open === open) rootWork = undefined; });
    return open;
  }

  async function binding(kind: 'thread' | 'dm', input: Uint8Array) {
    const aad = encoder.encode(JSON.stringify([store.root, owner, ...authority, kind, encode(input)]));
    const slot = encode(new Uint8Array(await crypto.subtle.digest('SHA-256', aad)));
    return { aad, slot };
  }

  const cache = {
    async restore(kind: 'thread' | 'dm', input: Uint8Array, verification: () => Promise<DerivedPublicKey>, authorize: () => Promise<void>) {
      const generation = nativeChatCacheGeneration();
      let candidate: { clear: Uint8Array; reset: string; expiresAt: number };
      try {
        const vault = readVault(store.wraps, owner);
        if (!vault?.rows.length) return;
        const { aad, slot } = await binding(kind, input);
        const row = vault.rows.find(entry => entry.slot === slot);
        if (!row) return;
        const rootKey = await withinChatVaultBudget(root(vault.reset, false, generation));
        if (!rootKey) return;
        const wrap = decode(row.wrap);
        if (wrap.length !== wrapBytes && wrap.length !== verifiedWrapBytes) return;
        const clear = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: wrap.subarray(0, 12), additionalData: aad }, rootKey, wrap.subarray(12)));
        candidate = { clear, reset: vault.reset, expiresAt: row.expiresAt };
      } catch { return; /* An unavailable vault uses the normal relay. */ }
      try {
        const hasVerifier = candidate.clear.length === keyBytes + verifierBytes;
        if (!hasVerifier && candidate.clear.length !== keyBytes) return;
        await active(generation);
        // The vault authenticates the previously fetched verifier under the
        // same relay, account, conversation, and epoch binding as the key.
        // Every restore still requires live authorization and BLS verification.
        const [publicKey] = await Promise.all([
          hasVerifier
            ? Promise.resolve().then(() => DerivedPublicKey.deserialize(candidate.clear.subarray(keyBytes))).catch(() => undefined)
            : Promise.resolve().then(verification).catch(() => undefined),
          authorize(),
        ]);
        await active(generation);
        if (!publicKey || readVault(store.wraps, owner)?.reset !== candidate.reset) return;
        try {
          const signature = candidate.clear.subarray(0, keyBytes);
          if (verifyBlsSignature(publicKey, input, signature)) {
            const key = VetKey.deserialize(signature);
            if (!hasVerifier) void cache.save(kind, input, key, publicKey, kind === 'dm' ? candidate.expiresAt : undefined);
            return key;
          }
        } catch { /* An invalid copy uses the normal relay. */ }
      } finally { candidate.clear.fill(0); }
    },
    async save(kind: 'thread' | 'dm', input: Uint8Array, verified: VetKey, verifier?: DerivedPublicKey, expiresBy = Infinity) {
      const generation = nativeChatCacheGeneration();
      try {
        await active(generation);
        let vault = readVault(store.wraps, owner);
        if (!vault) {
          vault = { owner, reset: crypto.randomUUID(), rows: [] };
          localStorage.setItem(store.wraps, JSON.stringify(vault));
        }
        const rootKey = await root(vault.reset, true, generation);
        if (!rootKey) return;
        const { aad, slot } = await binding(kind, input);
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const publicBytes = verifier?.publicKeyBytes();
        const clear = new Uint8Array(publicBytes?.length === verifierBytes ? keyBytes + verifierBytes : keyBytes);
        clear.set(verified.serialize());
        if (clear.length > keyBytes && publicBytes) clear.set(publicBytes, keyBytes);
        let ciphertext: ArrayBuffer;
        try { ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, rootKey, clear); }
        finally { clear.fill(0); }
        await active(generation);
        const current = readVault(store.wraps, owner);
        if (current?.reset !== vault.reset) return;
        const wrap = new Uint8Array(iv.length + ciphertext.byteLength);
        wrap.set(iv);
        wrap.set(new Uint8Array(ciphertext), iv.length);
        current.rows = current.rows.filter(row => row.slot !== slot).slice(-(capacity - 1));
        const lifetimeMs = kind === 'dm' && store.environment === 'opencloud-dev' ? devDmLifetimeMs : defaultLifetimeMs;
        const expiresAt = Math.min(Date.now() + lifetimeMs, expiresBy);
        if (expiresAt <= Date.now()) return;
        current.rows.push({ slot, wrap: encode(wrap), expiresAt });
        localStorage.setItem(store.wraps, JSON.stringify(current));
      } catch { /* The live key is already available to the current session. */ }
    },
  };
  return cache;
}
