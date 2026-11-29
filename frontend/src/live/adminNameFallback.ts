import type { FeatureBackendContext } from './featureRouter';
import { capturePrivateProfileSession, onPrivateProfileSessionRetired } from './privateProfileSession';

/**
 * App admins may read every member's name (names only). When a member's
 * club-encrypted copy does not exist yet (they haven't opened the app since
 * joining), an app admin falls back to the same server-checked app_admin
 * name read User Management uses. identity_access/PII re-check app_admin on
 * every read; a refused directory read marks the caller as not an admin for
 * this session so ordinary members never retry it.
 */
type DirectoryRow = { account_id: string; principals: { toText(): string }[]; display_name: string | null };
const MAX_PAGES = 5;
const TTL_MS = 10 * 60 * 1000;
const directories = new Map<string, { rows: DirectoryRow[] | null; at: number }>();
const loading = new Map<string, Promise<DirectoryRow[] | null>>();
onPrivateProfileSessionRetired(() => { directories.clear(); loading.clear(); });

async function readDirectory(ctx: FeatureBackendContext, caller: string): Promise<DirectoryRow[] | null> {
  const hit = directories.get(caller);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.rows;
  let pending = loading.get(caller);
  if (!pending) {
    pending = (async () => {
      const { readAdminUserDirectory } = await import('./adminUserDirectory');
      const rows: DirectoryRow[] = [];
      let after: string | null = null;
      try {
        for (let page = 0; page < MAX_PAGES; page++) {
          const res = await readAdminUserDirectory(ctx, '', after);
          for (const item of res.items) {
            if (item.deleted?.length) continue;
            rows.push({ account_id: item.account_id, principals: item.principals, display_name: item.profile[0]?.display_name ?? null });
          }
          after = res.next[0] ?? null;
          if (!after) break;
        }
        return rows;
      } catch (error) {
        const raw = error instanceof Error ? error.message : String(error);
        // Only a definite refusal means "not an app admin"; transport loss retries later.
        if (/app admin required|forbidden|not authori[sz]ed/i.test(raw)) return null;
        throw error;
      }
    })();
    loading.set(caller, pending);
  }
  try {
    const rows = await pending;
    directories.set(caller, { rows, at: Date.now() });
    return rows;
  } finally {
    if (loading.get(caller) === pending) loading.delete(caller);
  }
}

const bare = (id: string) => (id.startsWith('principal:') ? id.slice('principal:'.length) : id);

export function matchDirectoryRow(rows: readonly DirectoryRow[], id: string): DirectoryRow | undefined {
  const text = bare(id);
  return rows.find(row => row.account_id === id || row.account_id === text || row.principals.some(p => p.toText() === text));
}

/** Returns names for the requested ids that an app admin may read; empty for everyone else. */
export async function unlockNamesAsAppAdmin(
  ctx: FeatureBackendContext, ids: readonly string[], signal?: AbortSignal,
  onUnavailable?: (id: string, error: unknown) => void,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!ids.length || signal?.aborted) return out;
  const session = capturePrivateProfileSession();
  const caller = JSON.stringify([ctx.identity.getPrincipal().toText(), ctx.target]);
  const rows = await readDirectory(ctx, caller);
  session();
  if (!rows || signal?.aborted) return out;
  const byRow = new Map<string, string[]>();
  for (const id of new Set(ids)) {
    const row = matchDirectoryRow(rows, id);
    if (!row) continue;
    if (row.display_name && !row.display_name.startsWith('pii-display-name:')) { out.set(id, row.display_name); continue; }
    byRow.set(row.account_id, [...(byRow.get(row.account_id) ?? []), id]);
  }
  if (!byRow.size) return out;
  const { unlockAdminUserNames } = await import('./adminUserNames');
  const reasons = new Map<string, string>();
  const wanted = rows.filter(row => byRow.has(row.account_id)).map(row => ({ ...row, principals: row.principals as never }));
  const names = await unlockAdminUserNames(ctx, wanted, reasons, { signal });
  session();
  for (const [account, requested] of byRow) {
    const name = names.get(account);
    for (const id of requested) {
      if (name) out.set(id, name);
      else if (reasons.has(account)) onUnavailable?.(id, reasons.get(account));
    }
  }
  return out;
}

/** Test-only reset. */
export function __resetAdminNameFallback() { directories.clear(); loading.clear(); }
