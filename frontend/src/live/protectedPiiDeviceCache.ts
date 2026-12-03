import { opencloudEnvironment } from './opencloudEnvironment';
import { onPrivateProfileSessionRetired } from './privateProfileSession';

const devRelays = new Set(['ekzhk-jaaaa-aaac5-aadya-cai', 'fjvom-5yaaa-aaac5-aad6q-cai']);

export function usesProtectedPiiDeviceCache(canisterId: string): boolean {
  return opencloudEnvironment() === 'opencloud-dev' && devRelays.has(canisterId);
}

type Vault = { principal: string; account: string; generation: bigint; key: CryptoKey; authorize: () => Promise<boolean> };
type PendingVault = Vault & { pending?: Promise<boolean> };
let vault: PendingVault | undefined;
let legacyCleaned = false;

export function installProtectedPiiDeviceVault(next: Vault): void { vault = { ...next }; }
export function retireProtectedPiiDeviceVault(): void { vault = undefined; }
onPrivateProfileSessionRetired(retireProtectedPiiDeviceVault);

function currentVault(principal: string): PendingVault | undefined { return vault?.principal === principal ? vault : undefined; }

async function authorize(current: PendingVault): Promise<boolean> {
  if (!current.pending) {
    const pending = current.authorize().catch(() => false).then(allowed => {
      if (!allowed && vault === current) retireProtectedPiiDeviceVault();
      return allowed && vault === current;
    }).finally(() => { if (current.pending === pending) current.pending = undefined; });
    current.pending = pending;
  }
  return current.pending;
}

const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const decode = (value: string) => Uint8Array.from(atob(value), ch => ch.charCodeAt(0));
const aad = (current: Vault, slot: string, exp: number) => new TextEncoder().encode(JSON.stringify([
  'ignite-dev-protected-pii-v2', current.account, slot, current.generation.toString(), exp,
]));

export function removeUnprotectedDevDeviceKeys(): void {
  if (legacyCleaned || opencloudEnvironment() !== 'opencloud-dev') return;
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const slot = localStorage.key(i);
      if (!slot || ![...devRelays].some(relay => slot.startsWith(`ignite.clubkey.v1:${relay}:`))) continue;
      try { if (JSON.parse(localStorage.getItem(slot) ?? 'null')?.v === 2) continue; }
      catch { /* malformed legacy entry */ }
      localStorage.removeItem(slot);
    }
    legacyCleaned = true;
  } catch { /* session-only mode still works */ }
}

export async function readProtectedPiiDeviceKey(principal: string, slot: string): Promise<Uint8Array | null> {
  const current = currentVault(principal);
  if (!current) return null;
  try {
    const row = JSON.parse(localStorage.getItem(slot) ?? 'null');
    if (row?.v !== 2 || row.generation !== current.generation.toString() || typeof row.exp !== 'number' || row.exp < Date.now() ||
        typeof row.nonce !== 'string' || row.nonce.length !== 16 || typeof row.sealed !== 'string' || row.sealed.length !== 88) return null;
    if (!await authorize(current)) return null;
    const key = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(row.nonce), additionalData: aad(current, slot, row.exp) },
      current.key, decode(row.sealed)));
    if (vault === current) return key;
    key.fill(0);
  } catch { /* invalid cache: normal authorized retrieval can continue */ }
  return null;
}

export async function writeProtectedPiiDeviceKey(principal: string, slot: string, key: Uint8Array, exp: number): Promise<void> {
  const current = currentVault(principal);
  if (!current || key.length !== 48) return;
  const raw = Uint8Array.from(key);
  try {
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: aad(current, slot, exp) }, current.key, raw));
    if (vault !== current) return;
    localStorage.setItem(slot, JSON.stringify({ v: 2, generation: current.generation.toString(), exp, nonce: encode(nonce), sealed: encode(sealed) }));
  } catch { /* session-only mode still works */ }
  finally { raw.fill(0); }
}
