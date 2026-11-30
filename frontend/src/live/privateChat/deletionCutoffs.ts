const PREFIX = 'ignite_dm_deletion_cutoffs_';
const key = (account: string) => `${PREFIX}${encodeURIComponent(account)}`;

function readAll(account: string): Record<string, number> {
  try {
    const value = JSON.parse(localStorage.getItem(key(account)) ?? '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter(([id, at]) => id.length <= 128 && Number.isSafeInteger(at) && (at as number) >= 0)) as Record<string, number>;
  } catch { return {}; }
}

export function readDmDeletionCutoff(account: string, conversationId: string): number | undefined {
  return readAll(account)[conversationId];
}

export function markDmDeletionCutoff(account: string, conversationId: string, deletedAtMs: number): void {
  if (!Number.isSafeInteger(deletedAtMs) || deletedAtMs < 0) return;
  const all = readAll(account);
  all[conversationId] = Math.max(all[conversationId] ?? 0, deletedAtMs);
  const entries = Object.entries(all).sort((a, b) => b[1] - a[1]).slice(0, 256);
  try { localStorage.setItem(key(account), JSON.stringify(Object.fromEntries(entries))); } catch { /* server cutoff remains authoritative */ }
}

export function clearDmDeletionCutoff(account: string, conversationId: string): void {
  const all = readAll(account);
  delete all[conversationId];
  try { localStorage.setItem(key(account), JSON.stringify(all)); } catch { /* best effort */ }
}
