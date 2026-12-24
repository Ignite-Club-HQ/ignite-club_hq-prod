import type { InboxConversation } from "./inboxReadModel";
import { nativeInboxVaultScope, serializeChatVault, withinChatVaultBudget } from "@/live/nativeChatKeyVault";
import { capturePrivateProfileSession, onPrivateProfileSessionRetired } from "@/live/privateProfileSession";

export const sharedInboxTypes = ["club", "team", "group"] as const;
export type SharedInboxType = (typeof sharedInboxTypes)[number];
export type SavedInboxRow = {
  clubId: string;
  version: string | null;
  row: InboxConversation & { type: SharedInboxType };
};
export type SavedInboxRows = { rows: SavedInboxRow[]; completeTypes: SharedInboxType[]; completeRows?: InboxConversation[] };
export type SavedInbox = SavedInboxRows & { timestamp: number };

export function inboxSnapshotIsFresh(timestamp: number, now = Date.now()): boolean {
  const age = now - timestamp;
  return Number.isFinite(age) && age >= 0 && age <= 3 * 60_000;
}
const maxBytes = 192_000;
const maxEnvelopeLength = maxBytes * 2;
const maxSavedScopes = 6;
type StoredEnvelope = [slot: string, ciphertext: string];
type StoredInbox = { entries: StoredEnvelope[]; legacy?: string };

function readStoredInbox(value: string | null): StoredInbox {
  if (!value || value.length > (maxSavedScopes + 1) * (maxEnvelopeLength + 100)) return { entries: [] };
  // Previous versions stored just the ciphertext for the most recent filter.
  if (!value.startsWith("{")) return value.length <= maxEnvelopeLength ? { entries: [], legacy: value } : { entries: [] };
  const stored = JSON.parse(value) as Partial<StoredInbox>;
  if (!Array.isArray(stored.entries) || stored.entries.length > maxSavedScopes ||
      !stored.entries.every(entry => Array.isArray(entry) && entry.length === 2 &&
        typeof entry[0] === "string" && /^[a-f0-9]{64}$/.test(entry[0]) &&
        typeof entry[1] === "string" && entry[1].length <= maxEnvelopeLength)) return { entries: [] };
  const legacy = typeof stored.legacy === "string" && stored.legacy.length <= maxEnvelopeLength ? stored.legacy : undefined;
  return { entries: stored.entries, legacy };
}

async function snapshotSlot(owner: string, filter: string | null): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(JSON.stringify([owner, filter])));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}
const inboxTypes = new Set(["club", "team", "group", "league", "dm", "broadcast", "support", "admin_group"]);
let snapshotGeneration = 0;

export function discardNativeInbox() {
  snapshotGeneration++;
  recentRestore = undefined;
  const scope = nativeInboxVaultScope();
  try { if (scope) localStorage.removeItem(scope.storage); } catch { /* Device storage can be unavailable. */ }
}
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const base64 = (bytes: Uint8Array) => {
  let value = "";
  for (let index = 0; index < bytes.length; index += 8_192) {
    value += String.fromCharCode(...bytes.subarray(index, index + 8_192));
  }
  return btoa(value);
};
const unbase64 = (value: string) => Uint8Array.from(atob(value), ch => ch.charCodeAt(0));

async function deviceKey(vault: string, owner: string, create: boolean, active: () => void) {
  const { SecureStorage, KeychainAccess } = await import("@aparajita/capacitor-secure-storage");
  const saved = await SecureStorage.get(vault, false, false);
  active();
  const existing = saved && typeof saved === "object" && "owner" in saved && saved.owner === owner &&
    "key" in saved && typeof saved.key === "string" ? unbase64(saved.key) : undefined;
  if (!existing && !create) return;
  const raw = existing ?? crypto.getRandomValues(new Uint8Array(32));
  try {
    if (raw.length !== 32) return;
    if (!existing) {
      await SecureStorage.set(vault, { owner, key: base64(raw) }, false, false, KeychainAccess.whenPasscodeSetThisDeviceOnly);
    }
    active();
    return await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  } finally { raw.fill(0); }
}

export function isSharedInboxType(type: string): type is SharedInboxType {
  return type === "club" || type === "team" || type === "group";
}

// A warm-up can reuse the local device read for a short initial open. Only
// reuse the exact encrypted record for this account and filter. The caller
// still authorizes every restored row and compares its live message version.
let recentRestore: {
  owner: string; filter: string | null; storage: string; envelope: string;
  until: number; read: Promise<SavedInbox | undefined>;
} | undefined;
onPrivateProfileSessionRetired(() => { recentRestore = undefined; });

export async function restoreNativeInbox(owner: string, filter: string | null): Promise<SavedInbox | undefined> {
  const scope = nativeInboxVaultScope();
  if (!scope) return;
  const active = capturePrivateProfileSession();
  try {
    const generation = snapshotGeneration;
    const slot = await snapshotSlot(owner, filter);
    active();
    if (generation !== snapshotGeneration) return;
    const stored = readStoredInbox(localStorage.getItem(scope.storage));
    const value = stored.entries.find(([key]) => key === slot)?.[1] ?? stored.legacy;
    if (!value) return;
    const hit = recentRestore;
    if (hit && hit.owner === owner && hit.filter === filter && hit.storage === scope.storage &&
        hit.envelope === value && hit.until > Date.now()) {
      const saved = await hit.read;
      active();
      return saved && inboxSnapshotIsFresh(saved.timestamp) ? saved : undefined;
    }
    const read = decryptNativeInbox(scope, owner, filter, value, active).then(saved =>
      generation === snapshotGeneration ? saved : undefined);
    recentRestore = { owner, filter, storage: scope.storage, envelope: value, until: Date.now() + 5_000, read };
    setTimeout(() => {
      if (recentRestore?.read === read) recentRestore = undefined;
    }, 5_000);
    const saved = await read;
    active();
    if (!saved && recentRestore?.read === read) recentRestore = undefined;
    return saved;
  } catch { return; }
}

async function decryptNativeInbox(
  scope: NonNullable<ReturnType<typeof nativeInboxVaultScope>>, owner: string, filter: string | null,
  value: string, active: () => void,
): Promise<SavedInbox | undefined> {
  try {
    const key = await withinChatVaultBudget(serializeChatVault(() => deviceKey(scope.vault, owner, false, active)));
    if (!key) return;
    const bytes = unbase64(value);
    const clear = new Uint8Array(await crypto.subtle.decrypt({
      name: "AES-GCM",
      iv: bytes.subarray(0, 12),
      additionalData: encoder.encode(JSON.stringify([scope.storage, owner, filter])),
    }, key, bytes.subarray(12)));
    try {
      active();
      const result: SavedInbox = JSON.parse(decoder.decode(clear));
      if (!inboxSnapshotIsFresh(result.timestamp)) return;
      if (Array.isArray(result.completeRows)) {
        if (result.completeRows.length > 300 || !result.completeRows.every(row =>
          inboxTypes.has(row?.type) && typeof row.key === "string" && typeof row.id === "string" &&
          typeof row.name === "string" && typeof row.link === "string" && row.link.startsWith("/") &&
          !row.link.startsWith("//"))) return;
        return { timestamp: result.timestamp, rows: [], completeTypes: [], completeRows: result.completeRows };
      }
      if (!Array.isArray(result.rows) ||
          !result.rows.length || result.rows.length > 100) return;
      if (!Array.isArray(result.completeTypes) || !result.completeTypes.every(isSharedInboxType)) return;
      if (!result.rows.every(({ row, clubId, version }) => isSharedInboxType(row?.type) && result.completeTypes.includes(row.type) && !!row.id &&
          typeof clubId === "string" && !!clubId && (version === null || typeof version === "string"))) return;
      return result;
    } finally { clear.fill(0); }
  } catch { return; }
}

export async function saveNativeInbox(owner: string, filter: string | null, data: SavedInboxRows): Promise<void> {
  const scope = nativeInboxVaultScope();
  if (!scope || (data.completeRows ? data.completeRows.length > 300 : !data.rows.length || data.rows.length > 100)) return;
  const generation = snapshotGeneration;
  const active = capturePrivateProfileSession();
  await serializeChatVault(async () => {
    active();
    const clear = encoder.encode(JSON.stringify({ timestamp: Date.now(), ...data }));
    try {
      if (clear.length > maxBytes) return;
      const key = await deviceKey(scope.vault, owner, true, active);
      if (!key) return;
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ciphertext = await crypto.subtle.encrypt({
        name: "AES-GCM", iv, additionalData: encoder.encode(JSON.stringify([scope.storage, owner, filter])),
      }, key, clear);
      active();
      const envelope = new Uint8Array(iv.length + ciphertext.byteLength);
      envelope.set(iv);
      envelope.set(new Uint8Array(ciphertext), iv.length);
      const slot = await snapshotSlot(owner, filter);
      active();
      if (generation !== snapshotGeneration) return;
      let stored: StoredInbox;
      try { stored = readStoredInbox(localStorage.getItem(scope.storage)); }
      catch { stored = { entries: [] }; }
      const entries: StoredEnvelope[] = [[slot, base64(envelope)], ...stored.entries.filter(([key]) => key !== slot)];
      localStorage.setItem(scope.storage, JSON.stringify({ entries: entries.slice(0, maxSavedScopes), legacy: stored.legacy }));
    } finally { clear.fill(0); }
  }).catch(() => undefined);
}
