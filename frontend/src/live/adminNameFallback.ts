import { withFeatureBackend, type FeatureBackendContext } from './featureRouter';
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
const FAILED_TTL_MS = 60 * 1000;
const failed = new Map<string, number>();
const directories = new Map<string, { rows: DirectoryRow[] | null; at: number }>();
const loading = new Map<string, Promise<DirectoryRow[] | null>>();
onPrivateProfileSessionRetired(() => { directories.clear(); loading.clear(); failed.clear(); });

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
  if (!ids.length || signal?.aborted) return new Map();
  // The admin name store lives on the shared deployment, never a club's group.
  return withFeatureBackend('membership', {
    supabase: async () => new Map<string, string>(),
    icp: shared => {
      if (shared.identity !== ctx.identity) throw new Error('Admin name reader identity changed.');
      return unlockShared(shared, ids, signal, onUnavailable);
    },
  }, { shared: 'person' });
}

async function unlockShared(
  ctx: FeatureBackendContext, ids: readonly string[], signal?: AbortSignal,
  onUnavailable?: (id: string, error: unknown) => void,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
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
    const failedAt = failed.get(`${caller}|${row.account_id}`);
    if (failedAt && Date.now() - failedAt < FAILED_TTL_MS) continue;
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
    if (!name && !signal?.aborted) failed.set(`${caller}|${account}`, Date.now());
    for (const id of requested) {
      if (name) out.set(id, name);
      else if (reasons.has(account)) onUnavailable?.(id, reasons.get(account));
    }
  }
  return out;
}

/** Test-only reset. */
export function __resetAdminNameFallback() { directories.clear(); loading.clear(); failed.clear(); }

/** Fill unnamed rows from a relationship read; rows keep their shape. */
export async function fillUnnamedRowsAsAppAdmin<T extends { account_id: string; display_name: string | null }>(
  ctx: FeatureBackendContext, rows: T[], signal?: AbortSignal,
): Promise<T[]> {
  const missing = rows.filter(row => !row.display_name || row.display_name.startsWith('pii-display-name:')).map(row => row.account_id);
  if (!missing.length || signal?.aborted) return rows;
  try {
    const names = await unlockNamesAsAppAdmin(ctx, missing, signal);
    if (!names.size) return rows;
    return rows.map(row => {
      const name = names.get(row.account_id);
      if (!name) return row;
      const { name_error: _dropped, ...rest } = row as T & { name_error?: string };
      return { ...rest, display_name: name } as T;
    });
  } catch (error) {
    if (!signal?.aborted) console.warn('App-admin name fallback unavailable', error);
    return rows;
  }
}
