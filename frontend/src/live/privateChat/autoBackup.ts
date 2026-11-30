import { openChatBackup, readSavedRecoveryKey, sealChatBackup, setRestoredThreads, readAllRestored, type BackupThreads } from './chatBackup';
import { listEncryptedThreads } from './encryptedPreviewMemory';
import type { RetainedMessage } from './historyRecovery';

/**
 * Automatic encrypted backup: whenever decrypted chats change, a debounced job
 * merges them with the account's existing backup, seals it with the member's
 * own recovery key and stores only that ciphertext on the messaging service.
 */
type Cloud = { put(bytes: Uint8Array): Promise<void>; read(): Promise<Uint8Array | undefined> };
const DEBOUNCE_MS = 20_000;
const MAX_PER_CHAT = 500;
let timer: ReturnType<typeof setTimeout> | undefined;
let loadedFor: string | undefined;
let loading: Promise<void> | undefined;
let status: { lastSavedMs?: number; error?: string } = {};
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) { try { l(); } catch { /* local */ } } };
export const readAutoBackupStatus = () => status;
export const subscribeAutoBackupStatus = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

let cloudOverride: Cloud | undefined;
export function setBackupCloudForTests(c: Cloud | undefined) { cloudOverride = c; }
async function cloud(): Promise<Cloud> {
  if (cloudOverride) return cloudOverride;
  const { withFeatureBackend } = await import('../featureRouter');
  const { connectLiveMessagingDomain } = await import('../domains');
  type MessagingActor = Awaited<ReturnType<typeof connectLiveMessagingDomain>>['actor'];
  const call = <T,>(run: (a: MessagingActor) => Promise<T>) => withFeatureBackend<T>('messaging', {
    supabase: async () => { throw new Error('Encrypted backup is only available with secure sign-in'); },
    icp: async scoped => run((await connectLiveMessagingDomain(scoped.target, scoped.identity)).actor),
  }, { shared: 'person' });
  return {
    put: bytes => call(async a => { const r = await a.put_private_chat_backup(bytes); if ('Err' in r) throw new Error(r.Err); }),
    read: () => call(async a => { const r = await a.read_private_chat_backup(); if ('Err' in r) throw new Error(r.Err); const v = r.Ok[0]; return v ? new Uint8Array(v.ciphertext) : undefined; }),
  };
}

export function mergeThreads(a: BackupThreads, b: BackupThreads): Record<string, RetainedMessage[]> {
  const out: Record<string, RetainedMessage[]> = {};
  for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const seen = new Map<string, RetainedMessage>();
    for (const m of [...(a[id] ?? []), ...(b[id] ?? [])]) seen.set(`${m.author}|${m.sentAtMs}|${m.body}`, { id: m.id, author: m.author, body: m.body, sentAtMs: m.sentAtMs });
    out[id] = [...seen.values()].sort((x, y) => x.sentAtMs - y.sentAtMs).slice(-MAX_PER_CHAT);
  }
  return out;
}

/** Loads the account's cloud backup into this device's restored history (once per sign-in). */
export function loadCloudBackup(account: string, key = readSavedRecoveryKey(account)): Promise<void> {
  if (!key) return Promise.resolve();
  if (loadedFor === account && loading) return loading;
  loadedFor = account;
  loading = (async () => {
    const bytes = await (await cloud()).read();
    if (bytes) setRestoredThreads(account, await openChatBackup(account, new TextDecoder().decode(bytes), key));
  })().catch(e => { loadedFor = undefined; loading = undefined; throw e; });
  return loading;
}

export async function backupNow(account: string): Promise<number> {
  const key = readSavedRecoveryKey(account);
  if (!key) return 0;
  await loadCloudBackup(account, key).catch(() => { throw new Error('Your existing backup could not be read, so it was not replaced.'); });
  const merged = mergeThreads(readAllRestored(account), listEncryptedThreads(account) as BackupThreads);
  const count = Object.values(merged).reduce((n, t) => n + t.length, 0);
  if (!count) return 0;
  const sealed = new TextEncoder().encode(await sealChatBackup(account, merged, key));
  await (await cloud()).put(sealed);
  setRestoredThreads(account, merged);
  status = { lastSavedMs: Date.now() }; emit();
  return count;
}

/** Called when a decrypted thread changes; backs up shortly after, only if the member turned backup on. */
export function noteThreadChanged(account: string): void {
  if (!readSavedRecoveryKey(account)) return;
  clearTimeout(timer);
  timer = setTimeout(() => { backupNow(account).catch(e => { console.warn('[chat-backup] automatic backup failed', e); status = { ...status, error: 'Last automatic backup failed; it will retry.' }; emit(); }); }, DEBOUNCE_MS);
}

export function resetAutoBackup(): void { clearTimeout(timer); timer = undefined; loadedFor = undefined; loading = undefined; status = {}; emit(); }
